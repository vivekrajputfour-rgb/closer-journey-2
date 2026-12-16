"""Storage layer. One `Store` with all pipeline operations, over two interchangeable backends:

  RestBackend  Supabase PostgREST with the service-role key (production).
  PgBackend    direct Postgres connection (SUPABASE_DB_URL) — used by the tests and handy for local runs.
Both expose the same five primitives: select / insert / update / delete / rpc.
"""
from __future__ import annotations

import json
import time
from typing import Any

import requests

from .config import load_rubric_file, settings

Filter = dict[str, Any]   # col -> value (eq) | ("in", [..]) | ("lt"/"gte"/"gt"/"lte"/"neq", v) | ("is", None)


# ====================================================================== REST (Supabase)
class RestBackend:
    OPS = {"eq", "neq", "lt", "lte", "gt", "gte", "in", "is"}

    def __init__(self, url: str | None = None, key: str | None = None):
        cfg = settings()
        self.url = (url or cfg["supabase_url"]).rstrip("/")
        key = key or cfg["supabase_key"]
        if not self.url or not key:
            raise RuntimeError("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required")
        self.http = requests.Session()
        self.http.headers.update({"apikey": key, "Content-Type": "application/json"})
        if not key.startswith("sb_"):               # legacy JWT keys also go in Authorization; new sb_secret_ keys must not
            self.http.headers["Authorization"] = f"Bearer {key}"

    @staticmethod
    def _filters(f: Filter | None) -> dict:
        params = {}
        for col, cond in (f or {}).items():
            if isinstance(cond, tuple):
                op, v = cond
                if op == "in":
                    params[col] = "in.(" + ",".join(f'"{x}"' for x in v) + ")"
                elif op == "is":
                    params[col] = "is.null" if v is None else f"is.{str(v).lower()}"
                else:
                    params[col] = f"{op}.{v}"
            elif cond is None:
                params[col] = "is.null"
            else:
                params[col] = f"eq.{str(cond).lower() if isinstance(cond, bool) else cond}"
        return params

    def _req(self, method: str, path: str, **kw):
        for attempt in range(5):
            r = self.http.request(method, f"{self.url}/rest/v1/{path}", timeout=60, **kw)
            if r.status_code in (429, 502, 503, 504):
                time.sleep(2 ** attempt)
                continue
            if r.status_code >= 400:
                raise RuntimeError(f"supabase {method} {path} -> {r.status_code}: {r.text[:300]}")
            return r
        raise RuntimeError(f"supabase {method} {path} kept failing")

    def select(self, table, where=None, columns="*", order=None, limit=None) -> list[dict]:
        out, offset, page = [], 0, 1000
        while True:
            params = {"select": columns, **self._filters(where)}
            if order:
                params["order"] = order
            lim = min(page, limit - len(out)) if limit else page
            r = self._req("GET", table, params=params, headers={"Range-Unit": "items", "Range": f"{offset}-{offset + lim - 1}"})
            rows = r.json()
            out += rows
            if len(rows) < lim or (limit and len(out) >= limit):
                return out
            offset += lim

    def insert(self, table, rows, on_conflict=None, ignore_duplicates=False, merge=False) -> list[dict]:
        rows = rows if isinstance(rows, list) else [rows]
        if not rows:
            return []
        prefer = ["return=representation"]
        params = {}
        if on_conflict:
            params["on_conflict"] = on_conflict
            prefer.append("resolution=ignore-duplicates" if ignore_duplicates else "resolution=merge-duplicates")
        return self._req("POST", table, params=params, data=json.dumps(rows, default=str), headers={"Prefer": ",".join(prefer)}).json()

    def update(self, table, where, patch) -> list[dict]:
        return self._req("PATCH", table, params=self._filters(where), data=json.dumps(patch, default=str),
                         headers={"Prefer": "return=representation"}).json()

    def delete(self, table, where) -> None:
        self._req("DELETE", table, params=self._filters(where))

    def rpc(self, fn, args=None) -> Any:
        r = self._req("POST", f"rpc/{fn}", data=json.dumps(args or {}, default=str))
        return r.json() if r.text else None


# ====================================================================== direct Postgres
class PgBackend:
    def __init__(self, dsn: str):
        import psycopg
        from psycopg.rows import dict_row
        self.conn = psycopg.connect(dsn, autocommit=True, row_factory=dict_row)

    @staticmethod
    def _where(f: Filter | None):
        sql, args = [], []
        for col, cond in (f or {}).items():
            if isinstance(cond, tuple):
                op, v = cond
                if op == "in":
                    sql.append(f'"{col}" = any(%s)'); args.append(list(v))
                elif op == "is":
                    sql.append(f'"{col}" is null' if v is None else f'"{col}" is {bool(v)}')
                else:
                    sql.append(f'"{col}" {dict(neq="<>", lt="<", lte="<=", gt=">", gte=">=", eq="=")[op]} %s'); args.append(v)
            elif cond is None:
                sql.append(f'"{col}" is null')
            else:
                sql.append(f'"{col}" = %s'); args.append(cond)
        return (" where " + " and ".join(sql)) if sql else "", args

    def _adapt(self, v):
        from psycopg.types.json import Jsonb
        return Jsonb(v, dumps=lambda o: json.dumps(o, default=str)) if isinstance(v, (dict, list)) else v

    @staticmethod
    def _num(rows):
        """numeric -> float, to match what PostgREST/JSON returns."""
        from decimal import Decimal
        return [{k: (float(v) if isinstance(v, Decimal) else v) for k, v in r.items()} for r in rows]

    def select(self, table, where=None, columns="*", order=None, limit=None):
        w, a = self._where(where)
        cols = "*" if columns == "*" else columns
        q = f"select {cols} from {table}{w}"
        if order:
            col, _, d = order.partition(".")
            q += f' order by "{col}" {"desc" if d == "desc" else "asc"}'
        if limit:
            q += f" limit {int(limit)}"
        return self._num(self.conn.execute(q, a).fetchall())

    def insert(self, table, rows, on_conflict=None, ignore_duplicates=False, merge=False):
        rows = rows if isinstance(rows, list) else [rows]
        out = []
        for r in rows:
            cols = list(r)
            q = f'insert into {table} ({",".join(f"{c}" for c in cols)}) values ({",".join(["%s"] * len(cols))})'
            if on_conflict:
                if ignore_duplicates:
                    q += f" on conflict ({on_conflict}) do nothing"
                else:
                    sets = ",".join(f"{c}=excluded.{c}" for c in cols if c not in on_conflict.split(","))
                    q += f" on conflict ({on_conflict}) do update set {sets}"
            q += " returning *"
            out += self._num(self.conn.execute(q, [self._adapt(r[c]) for c in cols]).fetchall())
        return out

    def update(self, table, where, patch):
        w, a = self._where(where)
        sets = ",".join(f'"{c}"=%s' for c in patch)
        return self._num(self.conn.execute(f"update {table} set {sets}{w} returning *", [self._adapt(v) for v in patch.values()] + a).fetchall())

    def delete(self, table, where):
        w, a = self._where(where)
        self.conn.execute(f"delete from {table}{w}", a)

    def rpc(self, fn, args=None):
        args = args or {}
        names = ",".join(f"{k} => %s" for k in args)
        rows = self.conn.execute(f"select * from {fn}({names})", [self._adapt(v) for v in args.values()]).fetchall()
        if not rows:
            return None
        rows = self._num(rows)
        if len(rows[0]) == 1 and fn not in ("claim_calls", "leads_needing_journey"):
            return list(rows[0].values())[0]
        return rows


# ====================================================================== pipeline operations
class Store:
    def __init__(self, backend):
        self.b = backend

    # ---- rubric
    def active_rubric(self) -> dict | None:
        rows = self.b.select("rubrics", {"active": True}, limit=1)
        if not rows:
            return None
        cfg = rows[0]["config"]
        return json.loads(cfg) if isinstance(cfg, str) else cfg

    def push_rubric(self, config: dict, name: str | None = None) -> None:
        self.b.update("rubrics", {"active": True}, {"active": False})
        self.b.insert("rubrics", {"version": config["version"], "name": name or config.get("name"),
                                   "config": config, "active": True, "created_by": "cli"})

    # ---- training -> rubric
    def training_items(self) -> list[dict]:
        return self.b.select("training_items", {"active": True})

    def training_version(self) -> str:
        return "t" + str(self.b.rpc("training_hash"))

    def compiled_rubric(self) -> dict:
        """Rubric built from Dashboard -> Train. Empty Train table = the built-in default rubric."""
        from .training import compile_rubric
        items = self.training_items()
        if not items:
            return self.active_rubric() or load_rubric_file()
        rubric = compile_rubric(items, self.training_version())
        have = self.b.select("rubrics", {"version": rubric["version"]}, columns="id", limit=1)
        if not have:                                                    # keep every version so old calls can show theirs
            self.b.update("rubrics", {"active": True}, {"active": False})
            self.b.insert("rubrics", {"version": rubric["version"], "name": rubric["name"], "config": rubric,
                                       "active": True, "created_by": "train"})
        return rubric

    def import_items(self, items: list[dict]) -> int:
        n = 0
        for it in items:
            self._upsert_item(it)
            n += 1
        return n

    def _upsert_item(self, it: dict) -> None:
        row = {"kind": it["kind"], "key": it.get("key"), "title": it["title"], "body": it.get("body"),
               "severity": it.get("severity"), "weight": it.get("weight"), "options": it.get("options") or {},
               "active": True, "sort": it.get("sort") or 100, "created_by": "import", "updated_by": "import"}
        if row["key"]:
            self.b.insert("training_items", row, on_conflict="kind,key")
        else:
            self.b.insert("training_items", row)

    def answer_items(self) -> list[dict]:
        return self.b.select("training_items", {"kind": "answer", "active": True})

    # ---- sync
    def known_file_ids(self) -> set[str]:
        return {r["drive_file_id"] for r in self.b.select("calls", columns="drive_file_id")}

    def ensure_closer(self, email: str, name: str) -> str:
        rows = self.b.select("closers", {"email": email.lower()}, limit=1)
        return rows[0]["id"] if rows else self._insert_closer(email, name)

    def _insert_closer(self, email, name) -> str:
        res = self.b.insert("closers", {"email": email.lower(), "name": name}, on_conflict="email", ignore_duplicates=True)
        if res:
            return res[0]["id"]
        return self.b.select("closers", {"email": email.lower()}, limit=1)[0]["id"]

    def resolve_lead(self, closer_id, phone, name) -> str:
        return self.b.rpc("resolve_lead", {"p_closer": closer_id, "p_phone": phone, "p_name": name})

    def insert_call(self, row: dict) -> str | None:
        res = self.b.insert("calls", row, on_conflict="drive_file_id", ignore_duplicates=True)
        return res[0]["id"] if res else None

    # ---- queue
    def claim(self, stage: str, limit: int, worker: str) -> list[dict]:
        return self.b.rpc("claim_calls", {"p_stage": stage, "p_limit": limit, "p_worker": worker}) or []

    def set_call(self, call_id: str, **fields) -> None:
        self.b.update("calls", {"id": call_id}, fields)

    def fail(self, call_id: str, stage: str, err: str, attempts: int, max_attempts: int, back_to: str) -> None:
        status = "error" if attempts >= max_attempts else back_to
        self.set_call(call_id, status=status, error=err[:500], error_stage=stage, locked_at=None, locked_by=None)

    # ---- transcripts / analyses
    def save_transcript(self, call_id: str, tr: dict) -> None:
        self.b.insert("call_transcripts", {"call_id": call_id, "segments": tr["segments"], "text": tr["text"],
                                            "engine": tr["engine"], "model": tr["model"], "language": tr.get("language")},
                      on_conflict="call_id")
        self.set_call(call_id, status="transcribed", duration_sec=tr["audio_seconds"], language=tr.get("language"),
                      locked_at=None, locked_by=None)

    def get_transcript(self, call_id: str) -> list[dict]:
        rows = self.b.select("call_transcripts", {"call_id": call_id}, limit=1)
        if not rows:
            return []
        seg = rows[0]["segments"]
        return json.loads(seg) if isinstance(seg, str) else seg

    def save_analysis(self, call: dict, analysis: dict, lead_id: str | None) -> None:
        cid = call["id"]
        self.b.insert("call_analyses", {"call_id": cid, "analysis": analysis, "rubric_version": analysis["rubric_version"],
                                         "model": analysis["model"], "usage": analysis["usage"]}, on_conflict="call_id")
        self.b.delete("flags", {"call_id": cid, "status": "open"})
        flags = [{"call_id": cid, "lead_id": lead_id or call.get("lead_id"), "closer_id": call.get("closer_id"),
                  "guardrail_id": g["id"], "name": g["name"], "severity": g["severity"],
                  "quote": (g.get("evidence") or {}).get("quote"), "reasoning": g.get("reasoning")}
                 for g in analysis["guardrails"]]
        if flags:
            self.b.insert("flags", flags, on_conflict="call_id,guardrail_id", ignore_duplicates=True)
        self.b.delete("call_concerns", {"call_id": cid})
        concerns = [{"call_id": cid, "lead_id": lead_id or call.get("lead_id"), "closer_id": call.get("closer_id"),
                     "called_at": call.get("called_at"), "topic": k["topic"], "topic_label": k.get("topic_label"),
                     "concern": k["concern"], "quote": k.get("quote"), "segment_id": k.get("segment_id"),
                     "intensity": k.get("intensity"), "status": k["status"], "closer_response": k.get("closer_response"),
                     "resolution_quote": k.get("resolution_quote"), "response_quality": k.get("response_quality"),
                     "better_response": k.get("better_response"), "matches_answer": k.get("matches_answer")}
                    for k in analysis.get("concerns") or []]
        if concerns:
            self.b.insert("call_concerns", concerns)
        n_flags = len(self.b.select("flags", {"call_id": cid}, columns="id"))
        from datetime import datetime, timezone
        self.set_call(cid, status="done", reanalyse=False, summary=analysis["summary"], score=analysis["score"],
                      verdict=analysis["verdict"], outcome=analysis["outcome"], flag_count=n_flags,
                      rubric_version=analysis["rubric_version"], check_scores={c["id"]: c["score"] for c in analysis["checks"]}, analysed_at=datetime.now(timezone.utc).isoformat(),
                      locked_at=None, locked_by=None)

    # ---- journeys
    def leads_needing_journey(self, limit=50) -> list[dict]:
        return self.b.rpc("leads_needing_journey", {"p_limit": limit}) or []

    def lead(self, lead_id: str) -> dict:
        return self.b.select("leads", {"id": lead_id}, limit=1)[0]

    def lead_calls(self, lead_id: str) -> list[dict]:
        calls = self.b.select("calls", {"lead_id": lead_id, "status": "done"}, order="called_at.asc")
        if not calls:
            return []
        closers = {c["id"]: c["name"] for c in self.b.select("closers")}
        ans = {a["call_id"]: a["analysis"] for a in self.b.select("call_analyses", {"call_id": ("in", [c["id"] for c in calls])})}
        for c in calls:
            a = ans.get(c["id"])
            c["analysis"] = json.loads(a) if isinstance(a, str) else a
            c["closer_name"] = closers.get(c["closer_id"])
        return calls

    def save_journey(self, lead_id: str, signature: str, calls: int, j: dict) -> None:
        from datetime import datetime, timezone
        self.b.insert("lead_journeys", {"lead_id": lead_id, "signature": signature, "call_count": calls, "stage": j["stage"],
                                         "momentum": j["momentum"], "win_probability": j.get("win_probability"),
                                         "temperature": j.get("temperature"), "persona": j.get("persona"),
                                         "summary": j["summary"], "journey": j["journey"], "model": j["model"],
                                         "updated_at": datetime.now(timezone.utc).isoformat()}, on_conflict="lead_id")

    # ---- misc
    def counts(self) -> dict:
        out: dict[str, int] = {}
        for r in self.b.select("calls", columns="status"):
            out[r["status"]] = out.get(r["status"], 0) + 1
        return out

    def run_start(self, stage: str, host: str) -> str:
        return self.b.insert("worker_runs", {"stage": stage, "host": host})[0]["id"]

    def run_end(self, run_id: str, processed: int, errors: int, note: str = "") -> None:
        from datetime import datetime, timezone
        self.b.update("worker_runs", {"id": run_id}, {"finished_at": datetime.now(timezone.utc).isoformat(),
                                                       "processed": processed, "errors": errors, "note": note[:300]})

    # ---- Zoho CRM
    def leads_for_crm(self, limit: int) -> list[dict]:
        """Leads with a phone whose CRM data is missing or stale (open leads refresh more often than closed ones)."""
        from datetime import datetime, timedelta, timezone
        cfg = settings()
        now = datetime.now(timezone.utc)
        open_cut = now - timedelta(hours=cfg["crm_refresh_hours"])
        closed_cut = now - timedelta(hours=cfg["crm_closed_refresh_hours"])
        closed = {"won", "dead", "not_in_crm"}
        rows = self.b.select("leads", columns="id,phone,display_name,crm_bucket,crm_synced_at,crm_error")
        todo = []
        for r in rows:
            if not r.get("phone"):
                continue
            t = r.get("crm_synced_at")
            t = datetime.fromisoformat(str(t).replace("Z", "+00:00")) if t and not isinstance(t, datetime) else t
            if t is None:
                todo.append((0, r))
            elif t < (closed_cut if r.get("crm_bucket") in closed else open_cut):
                todo.append((1, r))
        todo.sort(key=lambda x: x[0])
        return [r for _, r in todo[:limit]]

    def apply_crm(self, lead_id: str, result: dict) -> None:
        self.b.rpc("apply_crm_result", {"p_lead": lead_id, "p": result})

    def save_crm_profile(self, lead_id: str, profile: dict, notes: list[dict] | None) -> None:
        patch: dict = {"crm_profile": profile or None}
        if notes is not None:                                        # None = notes not fetched this run (keep what we had)
            latest = notes[0] if notes else None
            patch["crm_notes"] = notes or None
            patch["crm_last_note_at"] = latest["at"] if latest else None
            patch["crm_last_note_by"] = latest["by"] if latest else None
        self.b.update("leads", {"id": lead_id}, patch)

    # ---- app config (manager emails, follow-up defaults, email on/off ...)
    def config(self, key: str, default: dict | None = None) -> dict:
        rows = self.b.select("app_config", {"key": key}, limit=1)
        if not rows:
            return {} if default is None else default
        v = rows[0]["value"]
        return json.loads(v) if isinstance(v, str) else v

    # ---- follow-ups
    def save_follow_up(self, row: dict) -> None:
        from datetime import datetime, timezone
        ex = (self.b.select("follow_ups", {"lead_id": row["lead_id"]}, limit=1) or [None])[0]
        if ex and ex.get("source_sig") == row.get("source_sig"):     # same underlying calls: keep the human decision
            row = {**row, "status": ex.get("status", "pending"),
                   "confirmed_by": ex.get("confirmed_by"), "confirmed_at": ex.get("confirmed_at"),
                   "auto_status": ex.get("auto_status"), "auto_done_reason": ex.get("auto_done_reason")}
        else:                                                        # new call(s) since last time: a fresh follow-up
            row = {**row, "status": "pending", "confirmed_by": None, "confirmed_at": None,
                   "auto_status": "open", "auto_done_reason": None}
        row["updated_at"] = datetime.now(timezone.utc).isoformat()
        self.b.insert("follow_ups", row, on_conflict="lead_id")

    def delete_follow_up(self, lead_id: str) -> None:
        self.b.delete("follow_ups", {"lead_id": lead_id})

    def follow_ups(self) -> list[dict]:
        return self.b.select("follow_ups")

    def set_follow_up_auto(self, lead_id: str, auto_status: str, reason: str | None = None) -> None:
        from datetime import datetime, timezone
        self.b.update("follow_ups", {"lead_id": lead_id},
                      {"auto_status": auto_status, "auto_done_reason": reason, "updated_at": datetime.now(timezone.utc).isoformat()})

    # ---- concern playbooks
    def concern_cases(self) -> list[dict]:
        return self.b.select("call_concerns", order="called_at.desc")

    def lead_buckets(self) -> dict[str, str | None]:
        return {r["id"]: r.get("crm_bucket") for r in self.b.select("leads", columns="id,crm_bucket")}

    def insights(self) -> dict[str, dict]:
        return {r["topic"]: r for r in self.b.select("concern_insights")}

    def save_insight(self, topic: str, data: dict, based_on: int, model: str) -> None:
        from datetime import datetime, timezone
        self.b.insert("concern_insights", {"topic": topic, "data": data, "based_on": based_on, "model": model,
                                           "generated_at": datetime.now(timezone.utc).isoformat()}, on_conflict="topic")

    def link_lead_phone(self, lead_id: str, phone: str, source: str) -> str:
        return self.b.rpc("_link_lead_phone", {"p_lead": lead_id, "p_phone": phone, "p_source": source})

    def unresolved_leads(self) -> list[dict]:
        return self.b.select("leads", {"phone": None}, columns="id,display_name,closer_ids")


def open_store() -> Store:
    import os
    dsn = os.environ.get("SUPABASE_DB_URL")
    return Store(PgBackend(dsn) if dsn else RestBackend())
