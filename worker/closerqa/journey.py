"""Lead journey: roll every analysed call of one lead into a stage, momentum and next action."""
from __future__ import annotations

import json
from datetime import datetime, timezone

from .config import settings
from .filenames import IST

MOMENTUM = ["rising", "steady", "stalling", "lost", "won"]
MAX_JOURNEY_CALLS = 20          # cap the calls sent to the journey model so very long histories don't overflow the output


def _as_list(v):
    if isinstance(v, str):
        try: return json.loads(v)
        except Exception: return []
    return v or []


def notes_block(lead: dict) -> str:
    notes = _as_list(lead.get("crm_notes"))
    if not notes:
        return ""
    lines = [f"- [{n.get('at', '')[:16]}] {n.get('by') or 'unknown'}: {n.get('content', '')[:400]}" for n in notes[:8]]
    return "CRM NOTES written by the team (newest first):\n" + "\n".join(lines) + "\n\n"


def profile_block(lead: dict) -> str:
    prof = lead.get("crm_profile")
    if isinstance(prof, str):
        try: prof = json.loads(prof)
        except Exception: prof = {}
    prof = {k: v for k, v in (prof or {}).items() if v}
    if not prof:
        return ""
    return "CRM PROFILE: " + ", ".join(f"{k}={v}" for k, v in prof.items()) + "\n\n"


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


CLOSED_STAGES = {"won", "lost", "token_paid"}


def _heuristic_temperature(a: dict, stage: str) -> tuple[str, list[str]]:
    """Single-call temperature without an LLM, from the one call's own analysis."""
    if stage in ("won", "token_paid"):
        return "hot", ["Already at the token/won stage."]
    if stage == "lost":
        return "cold", ["Call ended as a lost outcome."]
    sent = (a.get("sentiment") or {})
    pos = (a.get("buyer_signals") or {}).get("positive") or []
    neg = (a.get("buyer_signals") or {}).get("negative") or []
    deal_breakers = [k for k in (a.get("concerns") or []) if k.get("intensity") == "deal_breaker" and k.get("status") != "resolved"]
    reasons = []
    score = 0
    if sent.get("prospect_end") == "positive": score += 2; reasons.append("Prospect sounded positive by the end of the call.")
    if sent.get("prospect_end") == "negative": score -= 2; reasons.append("Prospect sounded negative by the end of the call.")
    if a.get("next_step"): score += 1; reasons.append(f"A next step was agreed: {a['next_step']}.")
    if pos: score += 1; reasons.append("Positive buying signal: " + pos[0] + ".")
    if deal_breakers: score -= 2; reasons.append("Open deal-breaker concern: " + deal_breakers[0]["concern"] + ".")
    elif neg: score -= 1; reasons.append("Negative signal: " + neg[0] + ".")
    temp = "hot" if score >= 3 else "cold" if score <= -2 else "warm"
    return temp, reasons[:4] or ["Based on this single call; not enough signal yet to call it hot or cold."]


def _heuristic_persona(call: dict, lead: dict | None) -> dict:
    a = call.get("analysis") or {}
    prof = (lead or {}).get("crm_profile") or {}
    if isinstance(prof, str):
        try: prof = json.loads(prof)
        except Exception: prof = {}
    occ = (prof.get("occupation") or prof.get("occupation2") or "").lower()
    employment = ("business_owner" if "business" in occ or "entrepreneur" in occ or "self" in occ
                  else "salaried" if "salar" in occ or "job" in occ
                  else "professional" if "profession" in occ
                  else "other" if occ else None)
    q = {v.get("name"): v.get("value") for v in (a.get("qualification") or {}).values() if v.get("captured") and v.get("value")}
    return {"profession": prof.get("occupation_desc") or prof.get("occupation2") or prof.get("occupation"),
            "employment": employment, "work_type": None,
            "interests": [], "investment_capacity": prof.get("budget") or q.get("Investment budget"),
            "buying_intent": None, "decision_role": q.get("Other decision makers (family / partner)"),
            "from_crm": {k: v for k, v in prof.items() if v}}


def single_call_journey(call: dict, rubric: dict, facts: dict, lead: dict | None = None) -> dict:
    a = call.get("analysis") or {}
    stage = outcome_stage(rubric, a.get("outcome")) or "new"
    momentum = {"lost": "lost", "won": "won", "token_paid": "won"}.get(stage, "steady")
    temp, reasons = _heuristic_temperature(a, stage)
    win = {"hot": 60, "warm": 32, "cold": 12}[temp] if stage not in CLOSED_STAGES else (90 if stage != "lost" else 2)
    persona = _heuristic_persona(call, lead)
    persona.update(temperature_score=win, reasons=reasons)
    follow = {"needed": stage not in CLOSED_STAGES, "due_date": None, "due_time": None,
              "due_text": (a.get("commitments") or [{}])[0].get("due") if a.get("commitments") else None,
              "reason": (a.get("summary") or "")[:200], "action": a.get("next_step") or "Follow up on the last conversation.",
              "confidence": "low"}
    return {"stage": stage, "momentum": momentum, "win_probability": win, "temperature": temp, "persona": persona, "follow_up": follow,
            "summary": a.get("summary") or "", "model": "rules",
            "journey": {"facts": facts, "timeline": [{"call_index": 1, "date": str(call.get("called_at")),
                        "headline": a.get("summary", "")[:140], "stage_after": stage}],
                        "concerns": rollup_concerns([call]),
                        "commitments": [{**c, "status": "pending"} for c in a.get("commitments", [])],
                        "qualification": _merge_qualification([call]),
                        "buyer_signals": a.get("buyer_signals") or {}, "risks": [],
                        "temperature_reasons": reasons,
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
                "temperature": {"type": "string", "enum": ["hot", "warm", "cold"],
                                "description": "hot = ready to move, a low-hanging fruit; warm = interested but not ready; cold = unlikely or stalled. Use the HOT/COLD SIGNALS."},
                "temperature_reasons": {"type": "array", "items": {"type": "string"}, "maxItems": 5,
                                        "description": "specific evidence for the temperature — why this lead is (or is not) a low-hanging fruit. Quote or paraphrase what was said."},
                "persona": {"type": "object", "description": "a factual profile of this prospect, for lookalike targeting. Null a field if unknown.", "properties": {
                    "profession": {"type": ["string", "null"], "description": "their job or business in a few words, e.g. 'runs a garment shop', 'IT salaried employee'"},
                    "employment": {"type": ["string", "null"], "enum": ["business_owner", "salaried", "self_employed", "professional", "investor", "unemployed", "other", None]},
                    "work_type": {"type": ["string", "null"], "description": "sector/industry if known, e.g. retail, real estate, software"},
                    "interests": {"type": "array", "items": {"type": "string"}, "maxItems": 5, "description": "motivations/interests the prospect showed, e.g. 'wants a side business', 'passionate about food', 'expanding family business'"},
                    "investment_capacity": {"type": ["string", "null"], "description": "what they can invest, in their words"},
                    "buying_intent": {"type": ["string", "null"], "enum": ["ready", "exploring", "comparing", "not_now", None]},
                    "decision_role": {"type": ["string", "null"], "description": "sole decision maker, needs family/partner approval, etc."}}},
                "follow_up": {"type": "object", "description": "the next follow-up this lead needs.", "properties": {
                    "needed": {"type": "boolean", "description": "false only if the lead is clearly closed or asked for no contact"},
                    "due_date": {"type": ["string", "null"], "description": "the agreed next-contact date as YYYY-MM-DD if one was stated or can be worked out from the calls/notes and TODAY; null if none was given"},
                    "due_time": {"type": ["string", "null"], "description": "HH:MM (24h, IST) if a time was stated, else null"},
                    "due_text": {"type": ["string", "null"], "description": "exactly what was said about timing, e.g. 'call after Diwali', 'Thursday evening'"},
                    "reason": {"type": "string", "description": "one line: why a follow-up is due now (what happened on the last call or in the notes)"},
                    "action": {"type": "string", "description": "one line: what the closer should do or talk about on the next contact"},
                    "confidence": {"type": "string", "enum": ["high", "medium", "low"]}}},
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
            }, "required": ["summary", "stage", "momentum", "timeline", "commitments", "next_best_action",
                            "temperature", "temperature_reasons", "persona", "follow_up"]}}


def _persona_rules_text(rubric: dict) -> str:
    rules = rubric.get("persona_rules") or []
    if not rules:
        return ("No custom signals set, so judge temperature from intent and readiness: hot = money/location ready and wants to move soon; "
                "cold = budget far short, only wants a company-run outlet, or just casually enquiring.")
    hot = [r for r in rules if r.get("direction") != "cold"]
    cold = [r for r in rules if r.get("direction") == "cold"]
    out = []
    if hot:
        out.append("Signals that make a lead HOTTER (higher weight = stronger):\n" + "\n".join(f"- [{r['weight']}] {r['title']}: {r['body']}" for r in hot))
    if cold:
        out.append("Signals that make a lead COLDER:\n" + "\n".join(f"- [{r['weight']}] {r['title']}: {r['body']}" for r in cold))
    return "\n".join(out)


def system_prompt(rubric: dict) -> str:
    stages = ", ".join(rubric.get("stages") or [])
    return f"""You analyse the complete call history between one franchise prospect and the sales closer(s) handling them.
Program: {rubric.get('program', '')}. Goal: {rubric.get('call_goal', '')}
You receive, in order, a structured digest of each call (summary, outcome, concerns, commitments, qualification, score, sentiment),
then any notes the closer wrote in the CRM, then a few facts from the CRM profile, then TODAY'S DATE.
Produce the lead's JOURNEY: where they are now, how the relationship has moved between calls, which of the prospect's concerns are still open (the digests list them with their status),
which promises were kept or missed, and the single best next action. Stages (in order): {stages}.

TEMPERATURE (hot / warm / cold) — this decides the closer's low-hanging fruit, so judge it carefully.
{_persona_rules_text(rubric)}
Give `temperature_reasons`: the specific evidence (what the prospect said or did) behind your call. For a HOT lead, make clear why it is a low-hanging fruit worth chasing first.

PERSONA — build a factual profile for look-alike audience targeting: what the prospect does for a living, business or salaried, their sector, their motivations/interests, how much they can invest, and how ready they are to buy. Use the CRM profile and what they said on calls. Never guess beyond the evidence; leave a field null if unknown.

FOLLOW-UP — work out the next follow-up:
- If a next contact date/time was agreed on a call or written in a note, return it as `due_date` (YYYY-MM-DD) using TODAY'S DATE to resolve relative dates ("next Tuesday", "after 2 weeks", "after Diwali" → the real date). Put the original wording in `due_text`.
- If no date was given but the lead is still open, leave `due_date` null (the system will default it) but still give a `reason` and `action`.
- `reason` = why a follow-up is due now; `action` = what to do or say next, grounded in the last call's open concerns and commitments.
- Set `needed` false only when the lead is clearly closed (won or dead) or asked not to be contacted.

Rules: use only evidence in the digests and notes; do not invent facts, numbers or dates; call_index is 1-based in the order given;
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
            j = single_call_journey(only, self.rubric, facts, lead)
            j["journey"]["facts"] = facts
            return j
        today = datetime.now(IST).strftime("%Y-%m-%d (%A)")
        shown = scored[-MAX_JOURNEY_CALLS:]                    # a journey needs recent history, not every call
        more = (f"(only the most recent {MAX_JOURNEY_CALLS} of {len(scored)} calls are shown below; earlier ones are summarised by the facts)\n"
                if len(scored) > MAX_JOURNEY_CALLS else "")
        user = (f"LEAD: {lead.get('display_name') or lead.get('phone')}\n"
                f"CALLS ({len(scored)}), oldest first:\n{more}{digest(shown)}\n\n"
                f"{notes_block(lead)}{profile_block(lead)}"
                f"FACTS: days between calls {facts['gaps_days']}, days since last call {facts['days_since_last_call']}.\n"
                f"TODAY'S DATE: {today} (Asia/Kolkata). Resolve every relative date against this.")
        try:
            resp = self.client.messages.create(
                model=self.cfg["model"], max_tokens=4096,
                system=[{"type": "text", "text": self.system, "cache_control": {"type": "ephemeral"}}],
                tools=[self.tool], tool_choice={"type": "tool", "name": self.tool["name"]},
                messages=[{"role": "user", "content": user}])
            block = next((b for b in resp.content if b.type == "tool_use"), None)
            r = (block.input if isinstance(block.input, dict) else json.loads(block.input)) if block else {}
            if not r.get("stage") or not r.get("momentum"):          # truncated / invalid tool call
                raise ValueError(f"incomplete journey output (stop_reason={resp.stop_reason})")
        except Exception as e:                                       # noqa: BLE001 — never let one lead stall the stage
            print(f"[journeys] model output unusable for lead {lead.get('id')} ({len(scored)} calls), using the latest call instead: {e}", flush=True)
            j = single_call_journey(scored[-1], self.rubric, facts, lead)
            j["journey"]["facts"] = facts
            return j
        stale = settings()["journey_stale_days"]
        risks = list(r.get("risks") or [])
        if facts["days_since_last_call"] is not None and facts["days_since_last_call"] > stale and r.get("stage") not in ("won", "lost", "token_paid"):
            risks.append(f"No contact for {int(facts['days_since_last_call'])} days — lead is going cold.")
        persona = dict(r.get("persona") or {})
        persona.update(temperature_score=r.get("win_probability"), reasons=r.get("temperature_reasons") or [],
                       from_crm={k: v for k, v in ((lead.get("crm_profile") if isinstance(lead.get("crm_profile"), dict) else {}) or {}).items() if v})
        return {"stage": r["stage"], "momentum": r["momentum"], "win_probability": r.get("win_probability"),
                "temperature": r.get("temperature"), "persona": persona, "follow_up": r.get("follow_up") or {},
                "summary": r["summary"], "model": self.cfg["model"],
                "journey": {"facts": facts, "timeline": r.get("timeline", []), "concerns": rollup_concerns(scored),
                            "commitments": r.get("commitments", []), "qualification": _merge_qualification(scored),
                            "buyer_signals": r.get("buyer_signals") or {}, "risks": risks,
                            "temperature_reasons": r.get("temperature_reasons") or [],
                            "next_best_action": r.get("next_best_action", ""), "closer_coaching": r.get("closer_coaching", []),
                            "single_call": False,
                            "usage": {"input_tokens": resp.usage.input_tokens, "output_tokens": resp.usage.output_tokens}}}
