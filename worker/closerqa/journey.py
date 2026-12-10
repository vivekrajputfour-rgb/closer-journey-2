"""Lead journey: roll every analysed call of one lead into a stage, momentum and next action."""
from __future__ import annotations

import json
from datetime import datetime, timezone

from .config import settings

MOMENTUM = ["rising", "steady", "stalling", "lost", "won"]


def _dt(v):
    if isinstance(v, datetime):
        return v
    try:
        return datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    except Exception:
        return None


def deterministic_facts(calls: list[dict]) -> dict:
    """Numbers that never need an LLM: gaps, durations, score trend, days since last call."""
    calls = sorted(calls, key=lambda c: str(c.get("called_at")))
    times = [_dt(c.get("called_at")) for c in calls]
    gaps = [round((b - a).total_seconds() / 86400, 1) for a, b in zip(times, times[1:]) if a and b]
    scores = [c["score"] for c in calls if c.get("score") is not None]
    last = times[-1] if times and times[-1] else None
    return {
        "calls": len(calls),
        "talk_minutes": round(sum(float(c.get("duration_sec") or 0) for c in calls) / 60, 1),
        "gaps_days": gaps, "avg_gap_days": round(sum(gaps) / len(gaps), 1) if gaps else None,
        "days_since_last_call": round((datetime.now(timezone.utc) - last).total_seconds() / 86400, 1) if last else None,
        "first_call_at": times[0].isoformat() if times and times[0] else None,
        "last_call_at": last.isoformat() if last else None,
        "score_first": scores[0] if scores else None, "score_last": scores[-1] if scores else None,
        "score_trend": round(scores[-1] - scores[0], 1) if len(scores) > 1 else None,
        "scores": scores,
    }


def _merge_qualification(calls: list[dict]) -> list[dict]:
    merged: dict[str, dict] = {}
    for c in sorted(calls, key=lambda c: str(c.get("called_at"))):
        for fid, q in ((c.get("analysis") or {}).get("qualification") or {}).items():
            if q.get("captured") and q.get("value"):
                merged[fid] = {"id": fid, "field": q.get("name", fid), "value": q["value"], "from_call": c.get("called_at")}
    return list(merged.values())


def rollup_concerns(calls: list[dict]) -> list[dict]:
    """One row per topic across all calls: where it stands now, how often it came back, how it was last handled.
    Deterministic — no LLM. A topic is `resolved` only if its latest mention was resolved; `recurring` if it was
    resolved once and then came up again."""
    by: dict[str, dict] = {}
    for idx, c in enumerate(sorted(calls, key=lambda c: str(c.get("called_at"))), 1):
        for k in (c.get("analysis") or {}).get("concerns") or []:
            row = by.setdefault(k["topic"], {"topic": k["topic"], "label": k.get("topic_label") or k["topic"], "times_raised": 0,
                                             "first_call_index": idx, "history": []})
            row["times_raised"] += 1
            row["history"].append({"call_index": idx, "status": k["status"]})
            row.update(last_call_index=idx, concern=k["concern"], last_status=k["status"], intensity=k.get("intensity"),
                       how_handled=k.get("closer_response") or "", better_response=k.get("better_response"), quote=k.get("quote"))
    out = []
    for row in by.values():
        hist = [h["status"] for h in row["history"]]
        last = row["last_status"]
        resolved_before = "resolved" in hist[:-1]
        status = "resolved" if last == "resolved" else ("recurring" if resolved_before else ("partial" if last == "partial" else "open"))
        out.append({**row, "status": status})
    order = {"open": 0, "recurring": 1, "partial": 2, "resolved": 3}
    return sorted(out, key=lambda r: (order[r["status"]], -r["times_raised"]))


def outcome_stage(rubric: dict, outcome: str | None) -> str | None:
    for o in rubric.get("outcomes", []):
        if o["id"] == outcome:
            return o.get("stage")
    return None


def single_call_journey(call: dict, rubric: dict, facts: dict) -> dict:
    a = call.get("analysis") or {}
    stage = outcome_stage(rubric, a.get("outcome")) or "new"
    momentum = {"lost": "lost", "won": "won", "token_paid": "won"}.get(stage, "steady")
    return {"stage": stage, "momentum": momentum, "win_probability": None,
            "summary": a.get("summary") or "", "model": "rules",
            "journey": {"facts": facts, "timeline": [{"call_index": 1, "date": str(call.get("called_at")),
                        "headline": a.get("summary", "")[:140], "stage_after": stage}],
                        "concerns": rollup_concerns([call]),
                        "commitments": [{**c, "status": "pending"} for c in a.get("commitments", [])],
                        "qualification": _merge_qualification([call]),
                        "buyer_signals": a.get("buyer_signals") or {}, "risks": [],
                        "next_best_action": a.get("next_step") or "", "single_call": True}}


def tool_schema(rubric: dict) -> dict:
    stages = rubric.get("stages") or ["new", "discovery", "negotiation", "won", "lost"]
    return {"name": "submit_lead_journey", "description": "Submit the journey analysis for this lead.",
            "input_schema": {"type": "object", "properties": {
                "summary": {"type": "string", "description": "3-5 sentence story of the lead across all calls, English"},
                "stage": {"type": "string", "enum": stages},
                "momentum": {"type": "string", "enum": MOMENTUM},
                "win_probability": {"type": "integer", "minimum": 0, "maximum": 100,
                                    "description": "your calibrated estimate that this lead signs, from the evidence only"},
                "timeline": {"type": "array", "items": {"type": "object", "properties": {
                    "call_index": {"type": "integer"}, "headline": {"type": "string"}, "stage_after": {"type": "string", "enum": stages}},
                    "required": ["call_index", "headline", "stage_after"]}},
                "commitments": {"type": "array", "items": {"type": "object", "properties": {
                    "owner": {"type": "string", "enum": ["closer", "prospect"]}, "what": {"type": "string"},
                    "due": {"type": ["string", "null"]},
                    "status": {"type": "string", "enum": ["done", "pending", "missed", "unknown"]}},
                    "required": ["owner", "what", "status"]}},
                "buyer_signals": {"type": "object", "properties": {
                    "positive": {"type": "array", "items": {"type": "string"}, "maxItems": 5},
                    "negative": {"type": "array", "items": {"type": "string"}, "maxItems": 5}}},
                "risks": {"type": "array", "items": {"type": "string"}, "maxItems": 4},
                "next_best_action": {"type": "string", "description": "the single most useful next move for the closer"},
                "closer_coaching": {"type": "array", "items": {"type": "string"}, "maxItems": 3,
                                    "description": "journey-level coaching: what to do differently with this lead"},
            }, "required": ["summary", "stage", "momentum", "timeline", "commitments", "next_best_action"]}}


def system_prompt(rubric: dict) -> str:
    stages = ", ".join(rubric.get("stages") or [])
    return f"""You analyse the complete call history between one franchise prospect and the sales closer(s) handling them.
Program: {rubric.get('program', '')}. Goal: {rubric.get('call_goal', '')}
You receive, in order, a structured digest of each call (summary, outcome, concerns, commitments, qualification, score).
Produce the lead's JOURNEY: where they are now, how the relationship has moved between calls, which of the prospect's concerns are still open (the digests list them with their status),
which promises were kept or missed, and the single best next action. Stages (in order): {stages}.
Rules: use only evidence in the digests; do not invent facts or numbers; call_index is 1-based in the order given;
mark a commitment `missed` only if a later call shows it was not done; momentum `stalling` when the gap between calls is
growing or the prospect's replies are getting vaguer; win_probability is an estimate, keep it conservative. English only.
Call `submit_lead_journey` exactly once."""


def digest(calls: list[dict]) -> str:
    out = []
    for i, c in enumerate(sorted(calls, key=lambda c: str(c.get("called_at"))), 1):
        a = c.get("analysis") or {}
        q = {v["name"]: v["value"] for v in (a.get("qualification") or {}).values() if v.get("captured") and v.get("value")}
        out.append(json.dumps({
            "call_index": i, "date": str(c.get("called_at")), "closer": c.get("closer_name"),
            "minutes": round(float(c.get("duration_sec") or 0) / 60, 1), "score": a.get("score"),
            "outcome": a.get("outcome"), "outcome_detail": a.get("outcome_detail"), "summary": a.get("summary"),
            "concerns": [{"topic": k["topic"], "concern": k["concern"], "status": k["status"], "how": k["closer_response"]} for k in a.get("concerns") or []],
            "commitments": a.get("commitments"), "qualification": q,
            "buyer_signals": a.get("buyer_signals"), "next_step": a.get("next_step"),
            "guardrail_breaches": [g["name"] for g in a.get("guardrails", [])],
            "sentiment": a.get("sentiment")}, ensure_ascii=False))
    return "\n".join(out)


class JourneyBuilder:
    def __init__(self, rubric: dict, client=None):
        self.rubric = rubric
        self.cfg = settings()["analysis"]
        self.tool = tool_schema(rubric)
        self.system = system_prompt(rubric)
        if client is None:
            import anthropic
            client = anthropic.Anthropic(max_retries=6)
        self.client = client

    def build(self, lead: dict, calls: list[dict]) -> dict:
        calls = [c for c in calls if c.get("analysis")]
        facts = deterministic_facts(calls)
        scored = [c for c in calls if (c["analysis"].get("outcome") != "no_conversation")]
        if len(scored) <= 1:
            only = scored[0] if scored else calls[-1]
            j = single_call_journey(only, self.rubric, facts)
            j["journey"]["facts"] = facts
            return j
        user = (f"LEAD: {lead.get('display_name') or lead.get('phone')}\n"
                f"CALLS ({len(scored)}), oldest first:\n{digest(scored)}\n\n"
                f"FACTS: days between calls {facts['gaps_days']}, days since last call {facts['days_since_last_call']}.")
        resp = self.client.messages.create(
            model=self.cfg["model"], max_tokens=3000,
            system=[{"type": "text", "text": self.system, "cache_control": {"type": "ephemeral"}}],
            tools=[self.tool], tool_choice={"type": "tool", "name": self.tool["name"]},
            messages=[{"role": "user", "content": user}])
        block = next(b for b in resp.content if b.type == "tool_use")
        r = block.input if isinstance(block.input, dict) else json.loads(block.input)
        stale = settings()["journey_stale_days"]
        risks = list(r.get("risks") or [])
        if facts["days_since_last_call"] is not None and facts["days_since_last_call"] > stale and r.get("stage") not in ("won", "lost", "token_paid"):
            risks.append(f"No contact for {int(facts['days_since_last_call'])} days — lead is going cold.")
        return {"stage": r["stage"], "momentum": r["momentum"], "win_probability": r.get("win_probability"),
                "summary": r["summary"], "model": self.cfg["model"],
                "journey": {"facts": facts, "timeline": r.get("timeline", []), "concerns": rollup_concerns(scored),
                            "commitments": r.get("commitments", []), "qualification": _merge_qualification(scored),
                            "buyer_signals": r.get("buyer_signals") or {}, "risks": risks,
                            "next_best_action": r.get("next_best_action", ""), "closer_coaching": r.get("closer_coaching", []),
                            "single_call": False,
                            "usage": {"input_tokens": resp.usage.input_tokens, "output_tokens": resp.usage.output_tokens}}}
