"""Concern playbooks: for every concern topic with enough real cases, Haiku reads how closers actually handled it
(what worked, what did not, how the lead ended up in Zoho) and drafts a recommended answer for the sales pitch.

Drafts are suggestions shown in Dashboard -> Concerns. Nothing reaches the AI judge until an admin copies a draft into
Train -> Answers, and drafts may only use approved facts.
"""
from __future__ import annotations

import json

from .config import settings

TOOL = {
    "name": "submit_concern_playbook",
    "description": "Submit the playbook for one concern topic.",
    "input_schema": {"type": "object", "properties": {
        "what_prospects_mean": {"type": "string", "description": "what is really behind this concern, 2-3 sentences"},
        "why_it_loses_deals": {"type": "string", "description": "when and why it turns a lead negative, using the evidence"},
        "recommended_answer": {"type": "string", "description": "a short script (max ~120 words) the closer can say; plain English; only approved facts, use [FIGURE NEEDED] where a number is missing"},
        "key_points": {"type": "array", "items": {"type": "string"}, "maxItems": 5},
        "avoid": {"type": "array", "items": {"type": "string"}, "maxItems": 4, "description": "things closers said that made it worse"},
        "proof_needed": {"type": "array", "items": {"type": "string"}, "maxItems": 4,
                         "description": "facts, documents or references the company should prepare to answer this well"},
        "best_example": {"type": "string", "description": "one sentence on the handling that worked best in the sample, or empty"},
    }, "required": ["what_prospects_mean", "why_it_loses_deals", "recommended_answer", "key_points", "avoid", "proof_needed"]},
}


def system_prompt(rubric: dict) -> str:
    facts = "\n".join(f"- {f}" for f in rubric.get("approved_facts") or []) or "(none supplied)"
    return f"""You help a franchise sales head turn real call evidence into a better sales pitch.
Program: {rubric.get('program', '')}.
You get ONE concern topic raised by franchise prospects and a sample of real cases: what the prospect said, how the closer
answered, whether it ended resolved, and the lead's current CRM stage (dead / won / in progress).
Write a practical playbook. Rules: English only; use ONLY the approved facts below for any number, fee, term or promise — if a
figure is needed and is not approved, write [FIGURE NEEDED]; never promise returns or profit; base 'why it loses deals' on the
cases (for example, unresolved cases that ended dead); stay specific, not generic.
APPROVED FACTS
{facts}
Call `submit_concern_playbook` exactly once."""


def _case_line(c: dict, bucket: str | None) -> dict:
    return {"prospect_said": c.get("concern"), "closer_answer": c.get("closer_response"), "status": c.get("status"),
            "answer_quality": c.get("response_quality"), "intensity": c.get("intensity"), "lead_crm_stage": bucket or "unknown"}


def pick_samples(cases: list[dict], buckets: dict, limit: int = 24) -> list[dict]:
    bad = [c for c in cases if c["status"] in ("unresolved", "not_addressed", "partial")]
    good = sorted((c for c in cases if c["status"] == "resolved"),
                  key=lambda c: {"strong": 0, "ok": 1, "weak": 2, "none": 3}.get(c.get("response_quality"), 2))
    pick = bad[: limit * 6 // 10] + good[: limit - min(len(bad), limit * 6 // 10)]
    return [_case_line(c, buckets.get(c.get("lead_id"))) for c in pick[:limit]]


def needs_refresh(n_cases: int, existing: dict | None, min_cases: int) -> bool:
    if n_cases < min_cases:
        return False
    if not existing:
        return True
    prev = existing.get("based_on") or 0
    return n_cases >= max(prev * 1.25, prev + 5)


def build_insights(store, rubric: dict, client=None, min_cases: int | None = None) -> dict:
    cfg = settings()
    min_cases = min_cases or cfg["insight_min_cases"]
    cases = store.concern_cases()
    if not cases:
        return {"playbooks": 0}
    if client is None:
        import anthropic
        client = anthropic.Anthropic(max_retries=6)
    buckets, existing = store.lead_buckets(), store.insights()
    topics = {t["id"]: t for t in rubric.get("concern_topics") or []}
    approved = {a["topic"]: a["answer"] for a in rubric.get("approved_answers") or []}
    by: dict[str, list[dict]] = {}
    for c in cases:
        by.setdefault(c["topic"], []).append(c)
    done = 0
    system = system_prompt(rubric)
    for topic, rows in by.items():
        if topic == "other" or not needs_refresh(len(rows), existing.get(topic), min_cases):
            continue
        t = topics.get(topic, {"name": topic, "description": ""})
        counts = {s: sum(1 for r in rows if r["status"] == s) for s in ("resolved", "partial", "unresolved", "not_addressed")}
        user = (f"TOPIC: {t['name']} — {t.get('description', '')}\n"
                f"CASES: {len(rows)} in total; status counts {json.dumps(counts)}\n"
                f"CURRENT APPROVED ANSWER: {approved.get(topic) or '(none yet)'}\n\n"
                f"SAMPLE CASES (JSON lines):\n" + "\n".join(json.dumps(x, ensure_ascii=False) for x in pick_samples(rows, buckets)))
        resp = client.messages.create(
            model=cfg["analysis"]["model"], max_tokens=1800,
            system=[{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}],
            tools=[TOOL], tool_choice={"type": "tool", "name": TOOL["name"]},
            messages=[{"role": "user", "content": user}])
        block = next(b for b in resp.content if b.type == "tool_use")
        data = block.input if isinstance(block.input, dict) else json.loads(block.input)
        store.save_insight(topic, data, len(rows), cfg["analysis"]["model"])
        done += 1
        print(f"[insights] playbook written for {topic} ({len(rows)} cases)", flush=True)
    return {"playbooks": done}
