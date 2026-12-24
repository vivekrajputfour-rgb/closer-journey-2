"""The four stages. Each is idempotent and resumable — a crashed or timed-out run just leaves rows
for the next run (stale locks are released by claim_calls after 45 minutes)."""
from __future__ import annotations

import os
import socket
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .analyze import Analyzer
from .config import settings
from .drive import Drive
from .filenames import IST, closer_name_from_owner, is_audio_name, norm_name, parse_filename
from .journey import JourneyBuilder
from .transcribe import RateLimited, Transcriber

HOST = socket.gethostname()
MAX_ATTEMPTS = {"transcribe": 3, "analyze": 3}


def rubric_for(store) -> dict:
    """The rubric built from Dashboard -> Train (falls back to the built-in default when Train is empty)."""
    return store.compiled_rubric()


# ---------------------------------------------------------------------- 1. sync (CPU, seconds)
def sync_cutoff(cfg: dict, now: datetime | None = None) -> datetime | None:
    """Recordings of calls made before this moment are ignored. SYNC_FROM (a date) wins, else the last BACKFILL_DAYS days."""
    if cfg.get("sync_from"):
        d = datetime.fromisoformat(str(cfg["sync_from"]).strip())
        return d if d.tzinfo else d.replace(tzinfo=IST)
    days = cfg.get("backfill_days") or 0
    return (now or datetime.now(timezone.utc)) - timedelta(days=days) if days > 0 else None


def _parse_ts(v: str | None) -> datetime | None:
    try:
        return datetime.fromisoformat(v.replace("Z", "+00:00")) if v else None
    except ValueError:
        return None


def sync(store, drive: Drive | None = None, now: datetime | None = None) -> dict:
    cfg = settings()
    cutoff = sync_cutoff(cfg, now)
    drive = drive or Drive()
    run = store.run_start("sync", HOST)
    known = store.known_file_ids()
    seen = added = skipped = too_old = 0
    try:
        for folder in cfg["drive_folder_ids"]:
            for f in drive.list_folder(folder):
                if not (is_audio_name(f["name"]) or f.get("mimeType", "").startswith(("audio/", "video/"))):
                    continue
                seen += 1
                if f["id"] in known:
                    continue
                p = parse_filename(f["name"])
                when = p.called_at or _parse_ts(f.get("createdTime"))     # the call's own time; upload time if the name has none
                if cutoff and when and when < cutoff:                     # outside the backfill window: never registered, never paid for
                    too_old += 1
                    continue
                owner = (f.get("owners") or [{}])[0]
                email = owner.get("emailAddress") or "unknown@unknown"
                closer_id = store.ensure_closer(email, closer_name_from_owner(owner.get("displayName"), email))
                name = p.contact_name
                if p.generic:                                    # "Unknown"/"Private number" can't be grouped
                    name = f"Unknown caller {f['name'].rsplit('.', 1)[0][-13:]}"
                lead_id = store.resolve_lead(closer_id, p.phone, name)
                size = int(f.get("size") or 0)
                too_small = size < cfg["min_file_bytes"]
                created = f.get("createdTime")
                store.insert_call({
                    "drive_file_id": f["id"], "file_name": f["name"], "drive_url": f.get("webViewLink"),
                    "closer_id": closer_id, "lead_id": lead_id, "raw_contact": p.raw_contact,
                    "called_at": (p.called_at.isoformat() if p.called_at else created), "size_bytes": size,
                    "status": "skipped" if too_small else "queued", "error": "file too small" if too_small else None})
                known.add(f["id"])
                added += 1
                skipped += too_small
        store.run_end(run, added, 0, f"seen {seen}, new {added}, skipped {skipped}" + (f", older than window {too_old}" if too_old else ""))
    except Exception as e:                                                         # noqa: BLE001
        store.run_end(run, added, 1, f"sync failed: {e}")
        raise
    return {"seen": seen, "new": added, "skipped": skipped, "too_old": too_old}


# ---------------------------------------------------------------------- 2. transcribe (GPU)
def transcribe(store, drive: Drive | None = None, budget_min: float = 480, batch: int = 4, limit: int | None = None,
               transcriber: Transcriber | None = None, log: bool = True) -> dict:
    drive = drive or Drive()
    rubric = rubric_for(store)
    tr = transcriber or Transcriber(rubric.get("glossary"))
    run = store.run_start("transcribe", HOST) if log else None
    t0, done, errors, capped = time.time(), 0, 0, False
    try:
        while time.time() - t0 < budget_min * 60 and (limit is None or done + errors < limit):
            calls = store.claim("transcribe", batch, HOST)
            if not calls:
                break
            for c in calls:
                if time.time() - t0 > budget_min * 60:
                    store.set_call(c["id"], status="queued", locked_at=None, locked_by=None, attempts=max(0, c["attempts"] - 1))
                    continue
                with tempfile.TemporaryDirectory() as tmp:
                    try:
                        path = drive.download(c["drive_file_id"], Path(tmp) / "audio")
                        res = tr.transcribe(path)
                        store.save_transcript(c["id"], res)
                        done += 1
                        print(f"[transcribe] {c['file_name']}: {len(res['segments'])} segments, {res['audio_seconds']:.0f}s audio", flush=True)
                    except RateLimited as e:                                       # cap hit: requeue free, stop the run
                        store.set_call(c["id"], status="queued", locked_at=None, locked_by=None, attempts=max(0, c["attempts"] - 1))
                        print(f"[transcribe] {e} — requeued {c['file_name']}, stopping this run (resumes next cycle)", flush=True)
                        capped = True
                        break
                    except Exception as e:                                         # noqa: BLE001
                        errors += 1
                        store.fail(c["id"], "transcribe", f"{type(e).__name__}: {e}", c["attempts"], MAX_ATTEMPTS["transcribe"], "queued")
                        print(f"[transcribe] FAILED {c['file_name']}: {e}", flush=True)
            if capped:
                break
        if log:
            store.run_end(run, done, errors, f"{(time.time() - t0) / 60:.1f} min")
    except Exception as e:                                                         # noqa: BLE001
        if log:
            store.run_end(run, done, errors + 1, f"crashed: {e}")
        raise
    return {"transcribed": done, "errors": errors}


def transcribe_and_analyze(store, budget_min: float = 280, drive: Drive | None = None,
                           transcriber: Transcriber | None = None, analyzer: Analyzer | None = None) -> dict:
    """Transcribe and analyse interleaved in one process, so analysis trails transcription closely
    instead of waiting for the whole backlog to transcribe first. Logs one 'transcribe' and one
    'analyze' worker-run row for the whole pass. Skips transcription when Groq has no key (analysis still runs)."""
    rubric = rubric_for(store)
    tr = transcriber or Transcriber(rubric.get("glossary"))
    az = analyzer or Analyzer(rubric)
    do_tr = not (getattr(tr, "engine", None) == "groq" and not os.environ.get("GROQ_API_KEY"))
    if do_tr:
        drive = drive or Drive()
    run_t = store.run_start("transcribe", HOST)
    run_a = store.run_start("analyze", HOST)
    t0, td, te, ad, ae = time.time(), 0, 0, 0, 0
    try:
        while time.time() - t0 < budget_min * 60:
            remaining = budget_min - (time.time() - t0) / 60
            r = (transcribe(store, drive=drive, transcriber=tr, budget_min=remaining, limit=6, log=False)
                 if do_tr else {"transcribed": 0, "errors": 0})
            a = analyze(store, analyzer=az, budget_min=remaining, limit=18, log=False)
            td += r["transcribed"]; te += r["errors"]; ad += a["analysed"]; ae += a["errors"]
            if r["transcribed"] + r["errors"] + a["analysed"] + a["errors"] == 0:
                break                                                  # both queues empty for now
        mins = f"{(time.time() - t0) / 60:.1f} min"
        store.run_end(run_t, td, te, mins if do_tr else "skipped (no GROQ_API_KEY)")
        store.run_end(run_a, ad, ae, f"{mins}, rubric {rubric['version']}")
    except Exception as e:                                             # noqa: BLE001
        store.run_end(run_t, td, te + 1, f"crashed: {e}")
        store.run_end(run_a, ad, ae, "")
        raise
    return {"transcribed": td, "transcribe_errors": te, "analysed": ad, "analyse_errors": ae}


# ---------------------------------------------------------------------- 3. analyze (CPU + Claude Haiku)
def analyze(store, budget_min: float = 40, batch: int = 8, limit: int | None = None, analyzer: Analyzer | None = None,
            log: bool = True) -> dict:
    rubric = rubric_for(store)
    az = analyzer or Analyzer(rubric)
    run = store.run_start("analyze", HOST) if log else None
    closers = {c["id"]: c["name"] for c in store.b.select("closers")}
    t0, done, errors = time.time(), 0, 0
    try:
        while time.time() - t0 < budget_min * 60 and (limit is None or done + errors < limit):
            calls = store.claim("analyze", batch, HOST)
            if not calls:
                break
            for c in calls:
                try:
                    segs = store.get_transcript(c["id"])
                    lead = store.lead(c["lead_id"]) if c.get("lead_id") else {}
                    siblings = store.b.select("calls", {"lead_id": c["lead_id"]}, columns="id,called_at", order="called_at.asc") if c.get("lead_id") else []
                    ids = [s["id"] for s in siblings]
                    ctx = {**c, "closer_name": closers.get(c.get("closer_id")), "lead_name": lead.get("display_name") or lead.get("phone"),
                           "call_index": ids.index(c["id"]) + 1 if c["id"] in ids else None, "call_total": len(ids)}
                    analysis = az.analyze(ctx, segs)
                    store.save_analysis(c, analysis, c.get("lead_id"))
                    done += 1
                    print(f"[analyze] {c['file_name']}: score={analysis['score']} outcome={analysis['outcome']}", flush=True)
                except Exception as e:                                             # noqa: BLE001
                    errors += 1
                    back = "transcribed" if c["status"] != "done" and not c.get("reanalyse") else "done"
                    store.fail(c["id"], "analyze", f"{type(e).__name__}: {e}", c["attempts"], MAX_ATTEMPTS["analyze"], back)
                    print(f"[analyze] FAILED {c['file_name']}: {e}", flush=True)
        if log:
            store.run_end(run, done, errors, f"{(time.time() - t0) / 60:.1f} min, rubric {rubric['version']}")
    except Exception as e:                                                         # noqa: BLE001
        if log:
            store.run_end(run, done, errors + 1, f"crashed: {e}")
        raise
    return {"analysed": done, "errors": errors}


# ---------------------------------------------------------------------- 4. journeys
def journeys(store, limit: int = 100, builder: JourneyBuilder | None = None) -> dict:
    from . import followups as fu
    rubric = rubric_for(store)
    jb = builder or JourneyBuilder(rubric)
    default_days = float(store.config("followups").get("default_days", 2))
    run = store.run_start("journeys", HOST)
    done = errors = 0
    for row in store.leads_needing_journey(limit):
        try:
            lead, calls = store.lead(row["lead_id"]), store.lead_calls(row["lead_id"])
            calls = [c for c in calls if c.get("analysis")]
            if not calls:
                continue
            j = jb.build(lead, calls)
            store.save_journey(row["lead_id"], row["signature"], len(calls), j)
            try:
                fu.apply(store, lead, calls, j, row["signature"], default_days)
            except Exception as e:                                                 # noqa: BLE001 — a follow-up hiccup must not lose the journey
                print(f"[journeys] follow-up for lead {row['lead_id']} failed: {e}", flush=True)
            done += 1
        except Exception as e:                                                     # noqa: BLE001
            errors += 1
            print(f"[journeys] FAILED lead {row['lead_id']}: {e}", flush=True)
    store.run_end(run, done, errors, "")
    return {"journeys": done, "errors": errors}


# ---------------------------------------------------------------------- 6. follow-up status refresh (CPU, no LLM)
def followups(store) -> dict:
    from . import followups as fu
    return fu.refresh(store)


# ---------------------------------------------------------------------- 5. concern playbooks
def insights(store, client=None) -> dict:
    from .insights import build_insights
    run = store.run_start("insights", HOST)
    try:
        res = build_insights(store, rubric_for(store), client=client)
        store.run_end(run, res.get("playbooks", 0), 0, "")
    except Exception as e:                                                         # noqa: BLE001
        store.run_end(run, 0, 1, f"insights failed: {e}")
        raise
    return res
