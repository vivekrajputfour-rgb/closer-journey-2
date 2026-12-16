"""Turn the rows of `training_items` (edited in Dashboard -> Train) into the rubric dict the analyser uses.

Anything not set in Train falls back to rubric.default.json (outcomes, stages, scoring defaults), so a brand-new
database with no training rows still works. The rubric version is "t<hash>" where the hash is computed by the
database (`training_hash()`), so the dashboard can tell which calls were judged with an older version.
"""
from __future__ import annotations

import copy
import json

from .config import load_rubric_file

# Funnel buckets a Zoho status can be mapped to (kept in sync with save_training_item in schema.sql and BUCKETS in core.js)
BUCKETS = ["new", "not_reached", "contacted", "qualified", "meeting_set", "meeting_successful", "meeting_failed",
           "negotiation", "token_received", "won", "parked", "dead", "ignore"]


def _opts(row: dict) -> dict:
    o = row.get("options") or {}
    return json.loads(o) if isinstance(o, str) else o


def compile_rubric(items: list[dict], version: str, base: dict | None = None) -> dict:
    """items: active training_items rows, any order."""
    r = copy.deepcopy(base or load_rubric_file())
    active = sorted((i for i in items if i.get("active", True)), key=lambda i: (i.get("sort") or 100, i.get("title") or ""))
    by = lambda kind: [i for i in active if i["kind"] == kind]          # noqa: E731

    for s in by("setting"):
        if s.get("key") == "call_goal" and s.get("body"):
            r["call_goal"] = s["body"]
        elif s.get("key") == "scoring":
            r["scoring"] = {**r["scoring"], **{k: v for k, v in _opts(s).items() if v is not None}}
    rules = by("rule")
    if rules:
        r["checks"] = [{"id": i["key"], "name": i["title"], "weight": int(i["weight"] or 10),
                        "allow_na": bool(_opts(i).get("allow_na")), "description": i.get("body") or i["title"],
                        "scoring_guide": _opts(i).get("scoring_guide") or {}} for i in rules]
    guards = by("guardrail")
    if guards:
        r["guardrails"] = [{"id": i["key"], "name": i["title"], "severity": i["severity"], "description": i.get("body") or i["title"],
                            "examples": _opts(i).get("examples") or []} for i in guards]
    quals = by("qualification")
    if quals:
        r["qualification_fields"] = [{"id": i["key"], "name": i["title"], "required": bool(_opts(i).get("required"))} for i in quals]
    r["approved_facts"] = [i["body"] or i["title"] for i in by("fact")]
    gl = [i["title"] for i in by("glossary")]
    if gl:
        r["glossary"] = gl
    r["extra_instructions"] = "\n".join(f"- {i['body'] or i['title']}" for i in by("instruction"))

    topics = by("concern_topic")
    r["concern_topics"] = [{"id": i["key"], "name": i["title"], "description": i.get("body") or "",
                            "crm_drop_reasons": _opts(i).get("crm_drop_reasons") or []} for i in topics]
    known = {t["id"] for t in r["concern_topics"]}
    r["approved_answers"] = [{"topic": _opts(i).get("topic"), "concern": i["title"], "answer": i.get("body") or ""}
                             for i in by("answer") if _opts(i).get("topic") in known and i.get("body")]
    r["crm_map"] = [{"field": _opts(i).get("zoho_field"), "value": i["title"], "bucket": _opts(i).get("bucket")} for i in by("crm_map")]
    r["persona_rules"] = [{"title": i["title"], "body": i.get("body") or i["title"],
                           "direction": _opts(i).get("direction") or "hot", "weight": int(i.get("weight") or 10)}
                          for i in by("persona_rule")]
    r["version"] = version
    r["name"] = f"Trained rubric {version}"
    return r


def items_from_rubric(rubric: dict) -> list[dict]:
    """The reverse, used by `rubric push FILE` to load an existing JSON rubric into Train."""
    out = []
    if rubric.get("call_goal"):
        out.append({"kind": "setting", "key": "call_goal", "title": "Call goal", "body": rubric["call_goal"]})
    if rubric.get("scoring"):
        out.append({"kind": "setting", "key": "scoring", "title": "Scoring settings", "options": rubric["scoring"]})
    for c in rubric.get("checks", []):
        out.append({"kind": "rule", "key": c["id"], "title": c["name"], "body": c.get("description"), "weight": c["weight"],
                    "options": {"allow_na": bool(c.get("allow_na")), "scoring_guide": c.get("scoring_guide") or {}}})
    for g in rubric.get("guardrails", []):
        out.append({"kind": "guardrail", "key": g["id"], "title": g["name"], "body": g.get("description"),
                    "severity": g["severity"], "options": {"examples": g.get("examples") or []}})
    for q in rubric.get("qualification_fields", []):
        out.append({"kind": "qualification", "key": q["id"], "title": q["name"], "options": {"required": bool(q.get("required"))}})
    for f in rubric.get("approved_facts") or []:
        out.append({"kind": "fact", "title": f[:80], "body": f})
    for t in rubric.get("glossary") or []:
        out.append({"kind": "glossary", "title": t})
    return out
