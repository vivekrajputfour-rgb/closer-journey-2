"""Claude Haiku judges each closer call against the active rubric; scoring is computed in code.

Haiku returns structured evidence through a forced tool call (per-check score + quote, guardrail
breaches with verbatim evidence, qualification values, objections, commitments, outcome). The final
score, verdict and penalties are applied deterministically by `compute_score`, so a given judgement
always yields the same number and a rubric change can be re-applied consistently.
"""
from __future__ import annotations

import json

from .config import settings


def _fmt_ts(sec: float) -> str:
    sec = int(sec or 0)
    return f"{sec // 60:02d}:{sec % 60:02d}"


def render_transcript(segments: list[dict]) -> str:
    out = []
    for s in segments:
        who = {"closer": "CLOSER", "agent": "CLOSER", "customer": "PROSPECT", "prospect": "PROSPECT"}.get(s.get("speaker") or "", "SPEAKER?")
        out.append(f"[S{s['id']} {_fmt_ts(s['start'])}] {who}: {s['text']}")
    return "\n".join(out)


def outcome_ids(rubric: dict) -> list[str]:
    return [o["id"] for o in rubric.get("outcomes", [])] or ["other"]


# ------------------------------------------------------------------ prompts / schema
def system_prompt(rubric: dict) -> str:
    checks = "\n".join(
        f"- `{c['id']}` — {c['name']} (weight {c['weight']}{', N/A allowed' if c.get('allow_na') else ''})\n"
        f"  {c['description'].strip()}\n"
        + "".join(f"  · score {k}: {v}\n" for k, v in (c.get("scoring_guide") or {}).items())
        for c in rubric["checks"])
    guards = "\n".join(
        f"- `{g['id']}` [{g['severity'].upper()}] {g['name']}: {g['description'].strip()}"
        + (f" Examples: {'; '.join(g['examples'])}" if g.get("examples") else "")
        for g in rubric["guardrails"])
    quals = "\n".join(f"- `{q['id']}` {q['name']}{' (required)' if q.get('required') else ''}"
                      for q in rubric.get("qualification_fields", []))
    outcomes = "\n".join(f"- `{o['id']}` — {o['label']}" for o in rubric.get("outcomes", []))
    facts = "\n".join(f"- {f}" for f in rubric.get("approved_facts") or []) or "(none supplied — do not flag fee/term accuracy)"
    extra = (rubric.get("extra_instructions") or "").strip()
    if extra:
        extra = "EXTRA INSTRUCTIONS FROM THE SALES HEAD (follow them)\n" + extra + "\n"
    topics = "\n".join(f"- `{t['id']}` — {t['name']}" + (f": {t['description']}" if t.get("description") else "")
                       for t in rubric.get("concern_topics") or []) or "- (no topics defined — use `other`)"
    answers = "\n".join(f"- [{a['topic']}] when the prospect says \"{a['concern']}\": {a['answer']}"
                        for a in rubric.get("approved_answers") or []) or "(none on file — set `matches_approved_answer` to null)"
    return f"""You are the senior sales-quality auditor for a franchise sales team.
Program: {rubric.get('program', '')}

CALL GOAL
{rubric.get('call_goal', '').strip()}

You receive one recorded phone call between a CLOSER (the company's salesperson) and a PROSPECT
(a franchise lead). The transcript comes from speech recognition of a single-channel phone recording
(Hindi, English or Hinglish) so speakers are usually unlabelled (SPEAKER?) and some words are wrong.
Judge intent; do not penalise the closer for obvious recognition mistakes. Each line is
`[S<segment id> mm:ss] SPEAKER: text`. Work out who the closer is from context (represents the brand,
explains the model, asks the qualifying questions) and list the closer's segment ids in `closer_segment_ids`.

CHECKS — score each from 0 to {rubric['scoring']['scale_max']}
{checks}
GUARDRAILS — report a breach ONLY with a direct quote from the transcript as evidence
{guards}

QUALIFICATION FIELDS — record what the prospect actually said (null if not captured)
{quals}

CALL OUTCOMES — choose exactly one
{outcomes}

APPROVED FACTS — the only facts the closer may state
{facts}
Only flag a fee/term/figure as wrong when it contradicts an approved fact. Softer unverifiable claims go to `unverified_claims`.

CONCERNS RAISED BY THE PROSPECT — list EVERY concern, worry, objection or doubt the prospect voiced about taking the
franchise (cost, returns, location, trust, family, timing, terms ...). One entry per distinct concern. For each:
- `topic`: pick the closest id below; use `other` (and fill `topic_label`) only if none fits.
{topics}
- `concern`: what they actually said, in plain English, one sentence.
- `quote`: the prospect's own words, verbatim (original language), with `segment_id`.
- `intensity`: `question` = just wants information, `hesitation` = real doubt, `deal_breaker` = says they may drop out over it.
- `status` at the END of this call: `resolved` = the closer answered and the prospect accepted it or clearly moved on satisfied;
  `partial` = answered but the prospect is still unsure or wants proof; `unresolved` = the prospect is still unconvinced;
  `not_addressed` = the closer ignored it, changed the subject, or the call ended before it was answered.
- `closer_response`: how the closer answered, in one or two sentences (empty if not addressed).
- `resolution_quote`: the prospect's words that show it was settled or still open (verbatim, may be empty).
- `response_quality`: `strong` (specific, factual, tailored), `ok`, `weak` (vague, evasive, argumentative) or `none`.
- `better_response`: for any concern that is not `resolved`, one or two sentences on what a stronger answer would have said.
  Use only approved facts; never invent numbers.
- `matches_approved_answer`: true / false when an approved answer for the topic exists (judge the substance, not the words), else null.

APPROVED ANSWERS (what the company wants closers to say for common concerns)
{answers}

ALSO CAPTURE (used to build the lead's journey across calls)
- `commitments`: promises either side made (documents to send, callbacks, visits, payments) with due date if stated.
- `buyer_signals`: short positive or negative signals of intent.
- `next_step`: the agreed next step in one line, or null.

{extra}
RULES
1. Be evidence-based and calibrated: an ordinary solid call is about 7/10 per check; reserve 9-10 for excellent execution and 0-3 for clear failures.
2. Every check needs a short reasoning and, where possible, one verbatim evidence quote with its segment id.
3. Never invent a guardrail breach. If unsure, do not flag it — mention it under `weaknesses`.
4. Strengths, weaknesses and coaching tips must be specific to THIS call, in English, and actionable.
5. A concern is something the PROSPECT raised. Do not list the closer's own objections. If the prospect raised nothing, return an empty `concerns` list and score objection handling N/A.
6. Quotes may stay in the call's original language; everything else must be in English.
7. If the transcript has no real conversation (voicemail, not picked up, a few words), use outcome `no_conversation`, score nothing meaningful, and say so in the summary.
8. Call `submit_call_evaluation` exactly once."""


def tool_schema(rubric: dict) -> dict:
    check_ids = [c["id"] for c in rubric["checks"]]
    guard_ids = [g["id"] for g in rubric["guardrails"]]
    qual_ids = [q["id"] for q in rubric.get("qualification_fields", [])] or ["none"]
    smax = rubric["scoring"]["scale_max"]
    topic_ids = [t["id"] for t in rubric.get("concern_topics") or []] + ["other"]
    evidence = {"type": "object", "properties": {
        "quote": {"type": "string", "description": "verbatim, max ~25 words"},
        "segment_id": {"type": "integer"}}, "required": ["quote"]}
    return {
        "name": "submit_call_evaluation",
        "description": "Submit the structured evaluation of the call.",
        "input_schema": {
            "type": "object",
            "properties": {
                "summary": {"type": "string", "description": "2-3 sentence factual summary of the call in English"},
                "outcome": {"type": "string", "enum": outcome_ids(rubric)},
                "outcome_detail": {"type": "string", "description": "e.g. visit date agreed, callback time, amount discussed"},
                "call_language": {"type": "string"},
                "closer_segment_ids": {"type": "array", "items": {"type": "integer"}},
                "checks": {"type": "array", "items": {"type": "object", "properties": {
                    "id": {"type": "string", "enum": check_ids},
                    "score": {"type": ["number", "null"], "minimum": 0, "maximum": smax},
                    "reasoning": {"type": "string"},
                    "evidence": evidence}, "required": ["id", "score", "reasoning"]}},
                "guardrail_breaches": {"type": "array", "items": {"type": "object", "properties": {
                    "id": {"type": "string", "enum": guard_ids},
                    "evidence": evidence, "reasoning": {"type": "string"}},
                    "required": ["id", "evidence", "reasoning"]}},
                "qualification": {"type": "array", "items": {"type": "object", "properties": {
                    "id": {"type": "string", "enum": qual_ids},
                    "captured": {"type": "boolean"}, "value": {"type": ["string", "null"]}},
                    "required": ["id", "captured"]}},
                "concerns": {"type": "array", "items": {"type": "object", "properties": {
                    "topic": {"type": "string", "enum": topic_ids},
                    "topic_label": {"type": ["string", "null"]},
                    "concern": {"type": "string"},
                    "quote": {"type": "string"}, "segment_id": {"type": ["integer", "null"]},
                    "intensity": {"type": "string", "enum": ["question", "hesitation", "deal_breaker"]},
                    "status": {"type": "string", "enum": ["resolved", "partial", "unresolved", "not_addressed"]},
                    "closer_response": {"type": "string"},
                    "resolution_quote": {"type": ["string", "null"]},
                    "response_quality": {"type": "string", "enum": ["strong", "ok", "weak", "none"]},
                    "better_response": {"type": ["string", "null"]},
                    "matches_approved_answer": {"type": ["boolean", "null"]}},
                    "required": ["topic", "concern", "status", "intensity", "response_quality"]}},
                "commitments": {"type": "array", "items": {"type": "object", "properties": {
                    "owner": {"type": "string", "enum": ["closer", "prospect"]},
                    "what": {"type": "string"}, "due": {"type": ["string", "null"]}},
                    "required": ["owner", "what"]}},
                "buyer_signals": {"type": "object", "properties": {
                    "positive": {"type": "array", "items": {"type": "string"}, "maxItems": 4},
                    "negative": {"type": "array", "items": {"type": "string"}, "maxItems": 4}}},
                "next_step": {"type": ["string", "null"]},
                "unverified_claims": {"type": "array", "items": {"type": "string"}},
                "strengths": {"type": "array", "items": {"type": "string"}, "maxItems": 4},
                "weaknesses": {"type": "array", "items": {"type": "string"}, "maxItems": 4},
                "coaching_tips": {"type": "array", "items": {"type": "string"}, "maxItems": 3},
                "sentiment": {"type": "object", "properties": {
                    "prospect_start": {"type": "string", "enum": ["positive", "neutral", "negative"]},
                    "prospect_end": {"type": "string", "enum": ["positive", "neutral", "negative"]},
                    "closer_tone": {"type": "string", "enum": ["warm", "neutral", "rushed", "pushy", "rude"]}}},
            },
            "required": ["summary", "outcome", "checks", "guardrail_breaches", "qualification", "concerns",
                         "strengths", "weaknesses", "coaching_tips", "sentiment"],
        },
    }


# ------------------------------------------------------------------ scoring (deterministic)
def band_for(score: float, rubric: dict) -> str:
    for b in rubric["scoring"]["bands"]:
        if score >= b["min"]:
            return b["label"]
    return rubric["scoring"]["bands"][-1]["label"]


def compute_score(result: dict, rubric: dict) -> dict:
    sc = rubric["scoring"]
    weights = {c["id"]: c["weight"] for c in rubric["checks"]}
    allow_na = {c["id"]: c.get("allow_na", False) for c in rubric["checks"]}
    scores: dict[str, float | None] = {}
    for c in result.get("checks", []):
        if not isinstance(c, dict) or c.get("id") not in weights:
            continue
        s = c.get("score")
        if s is None and not allow_na[c["id"]]:
            s = 0
        scores[c["id"]] = s
    for cid in weights:
        scores.setdefault(cid, None if allow_na[cid] else 0)
    applicable = {k: v for k, v in scores.items() if v is not None}
    wsum = sum(weights[k] for k in applicable) or 1
    base = sum(weights[k] * (min(v, sc["scale_max"]) / sc["scale_max"]) for k, v in applicable.items()) / wsum * 100
    sev = {g["id"]: g["severity"] for g in rubric["guardrails"]}
    breached = {b["id"] for b in result.get("guardrail_breaches", []) if isinstance(b, dict) and b.get("id") in sev}
    n_major = sum(1 for b in breached if sev[b] == "major")
    n_minor = sum(1 for b in breached if sev[b] == "minor")
    critical = any(sev[b] == "critical" for b in breached)
    score = base - n_major * sc["major_penalty"] - n_minor * sc["minor_penalty"]
    if critical:
        score = min(score, sc["critical_cap"])
    score = round(max(0.0, min(100.0, score)), 1)
    return {"score": score, "base_score": round(base, 1), "band": band_for(score, rubric),
            "verdict": "PASS" if score >= sc["pass_mark"] and not critical else "FAIL",
            "check_scores": scores, "critical": critical}


def conversation_metrics(segments: list[dict], closer_ids: set[int] | None) -> dict:
    if not segments:
        return {}
    def is_closer(s):
        if s.get("speaker") in ("closer", "agent"):
            return True
        if s.get("speaker") in ("customer", "prospect"):
            return False
        return s["id"] in (closer_ids or set())
    ct = sum(s["end"] - s["start"] for s in segments if is_closer(s))
    pt = sum(s["end"] - s["start"] for s in segments if not is_closer(s))
    gaps = [max(0.0, b["start"] - a["end"]) for a, b in zip(segments, segments[1:])]
    total = (ct + pt) or 1
    return {"closer_talk_ratio": round(ct / total, 2), "closer_talk_sec": round(ct), "prospect_talk_sec": round(pt),
            "dead_air_sec": round(sum(g for g in gaps if g > 4)),
            "longest_silence_sec": round(max(gaps) if gaps else 0, 1),
            "closer_questions": sum(1 for s in segments if is_closer(s) and "?" in s["text"]),
            "turns": len(segments), "speakers_labelled": bool(closer_ids)}


def normalise_concerns(raw: list[dict] | None, rubric: dict) -> list[dict]:
    topics = {t["id"]: t["name"] for t in rubric.get("concern_topics") or []}
    out = []
    for c in raw or []:
        if not isinstance(c, dict):          # model occasionally returns a bare string instead of an object
            continue
        text = (c.get("concern") or "").strip()
        if not text:
            continue
        topic = c.get("topic") if c.get("topic") in topics else "other"
        status = c.get("status") if c.get("status") in ("resolved", "partial", "unresolved", "not_addressed") else "unresolved"
        quality = c.get("response_quality") if c.get("response_quality") in ("strong", "ok", "weak", "none") else ("none" if status == "not_addressed" else "ok")
        out.append({"topic": topic, "topic_label": topics.get(topic) or (c.get("topic_label") or "Other"),
                    "concern": text, "quote": c.get("quote") or None, "segment_id": c.get("segment_id"),
                    "intensity": c.get("intensity") if c.get("intensity") in ("question", "hesitation", "deal_breaker") else "hesitation",
                    "status": status, "closer_response": c.get("closer_response") or "",
                    "resolution_quote": c.get("resolution_quote") or None, "response_quality": quality,
                    "better_response": None if status == "resolved" else (c.get("better_response") or None),
                    "matches_answer": c.get("matches_approved_answer") if isinstance(c.get("matches_approved_answer"), bool) else None})
    return out


def finalise(result: dict, segments: list[dict], rubric: dict, model: str, usage=(0, 0)) -> dict:
    scored = compute_score(result, rubric)
    by_id = {c["id"]: c for c in result.get("checks", []) if isinstance(c, dict) and c.get("id")}
    checks = [{"id": c["id"], "name": c["name"], "weight": c["weight"], "score": scored["check_scores"][c["id"]],
               "reasoning": by_id.get(c["id"], {}).get("reasoning", "Not assessed"),
               "evidence": by_id.get(c["id"], {}).get("evidence")} for c in rubric["checks"]]
    gmeta = {g["id"]: g for g in rubric["guardrails"]}
    breaches = [{"id": b["id"], "name": gmeta[b["id"]]["name"], "severity": gmeta[b["id"]]["severity"],
                 "evidence": b.get("evidence"), "reasoning": b.get("reasoning", "")}
                for b in result.get("guardrail_breaches", []) if isinstance(b, dict) and b.get("id") in gmeta]
    seen, uniq = set(), []
    for b in breaches:                       # one flag per guardrail per call
        if b["id"] not in seen:
            seen.add(b["id"]); uniq.append(b)
    qual = {q["id"]: {"name": q["name"], "required": q.get("required", False), "captured": False, "value": None}
            for q in rubric.get("qualification_fields", [])}
    for q in result.get("qualification", []):
        if q.get("id") in qual:
            qual[q["id"]].update(captured=bool(q.get("captured")), value=q.get("value"))
    metrics = conversation_metrics(segments, set(result.get("closer_segment_ids") or []))
    metrics["qualification_completeness"] = round(sum(q["captured"] for q in qual.values()) / max(1, len(qual)), 2)
    metrics["required_fields_captured"] = all(q["captured"] for q in qual.values() if q["required"])
    metrics["call_language"] = result.get("call_language")
    concerns = normalise_concerns(result.get("concerns"), rubric)
    metrics["concerns_raised"] = len(concerns)
    metrics["concerns_resolved"] = sum(c["status"] == "resolved" for c in concerns)
    return {
        "rubric_version": rubric["version"], "model": model,
        "score": scored["score"], "base_score": scored["base_score"], "band": scored["band"],
        "verdict": scored["verdict"], "outcome": result.get("outcome", "other"),
        "outcome_detail": result.get("outcome_detail"), "summary": result.get("summary", ""),
        "checks": checks, "guardrails": uniq, "qualification": qual,
        "concerns": concerns,
        "objections": [{"objection": c["concern"], "handled": c["status"] == "resolved", "how_handled": c["closer_response"]}
                       for c in concerns],                       # kept for older dashboard code
        "commitments": result.get("commitments") or [],
        "buyer_signals": result.get("buyer_signals") or {}, "next_step": result.get("next_step"),
        "unverified_claims": result.get("unverified_claims") or [],
        "strengths": result.get("strengths", []), "weaknesses": result.get("weaknesses", []),
        "coaching": result.get("coaching_tips", []), "metrics": metrics, "sentiment": result.get("sentiment", {}),
        "closer_segment_ids": result.get("closer_segment_ids") or [],
        "usage": {"input_tokens": usage[0], "output_tokens": usage[1]},
    }


def no_conversation(rubric: dict, segments: list[dict], reason: str) -> dict:
    """Very short / empty transcripts skip the LLM entirely (saves cost, avoids invented scores)."""
    text = " ".join(s["text"] for s in segments).strip()
    return {"rubric_version": rubric["version"], "model": "none", "score": None, "base_score": None, "band": None,
            "verdict": None, "outcome": "no_conversation", "outcome_detail": reason,
            "summary": f"No real conversation ({reason})." + (f" Heard: “{text[:160]}”" if text else ""),
            "checks": [], "guardrails": [], "qualification": {}, "concerns": [], "objections": [], "commitments": [],
            "buyer_signals": {}, "next_step": None, "unverified_claims": [], "strengths": [], "weaknesses": [],
            "coaching": [], "metrics": conversation_metrics(segments, set()), "sentiment": {},
            "closer_segment_ids": [], "usage": {"input_tokens": 0, "output_tokens": 0}}


# ------------------------------------------------------------------ Claude call
class Analyzer:
    def __init__(self, rubric: dict, client=None):
        self.cfg = settings()["analysis"]
        self.rubric = rubric
        self.system = system_prompt(rubric)
        self.tool = tool_schema(rubric)
        if client is None:
            import anthropic
            client = anthropic.Anthropic(max_retries=6)
        self.client = client

    def analyze(self, call: dict, segments: list[dict]) -> dict:
        words = sum(len(s["text"].split()) for s in segments)
        if words < self.cfg["min_words"]:
            return no_conversation(self.rubric, segments, f"only {words} words transcribed")
        meta = (f"Closer: {call.get('closer_name')}\nProspect: {call.get('lead_name') or call.get('raw_contact')}\n"
                f"Call time: {call.get('called_at')}\nDuration: {call.get('duration_sec')}s\n"
                f"Call number in this lead's history: {call.get('call_index', '?')} of {call.get('call_total', '?')}")
        user = f"CALL METADATA\n{meta}\n\nTRANSCRIPT\n{render_transcript(segments)}"
        resp = self.client.messages.create(
            model=self.cfg["model"], max_tokens=self.cfg["max_tokens"],
            system=[{"type": "text", "text": self.system, "cache_control": {"type": "ephemeral"}}],  # same rubric every call -> cached
            tools=[self.tool], tool_choice={"type": "tool", "name": self.tool["name"]},
            messages=[{"role": "user", "content": user}])
        block = next(b for b in resp.content if b.type == "tool_use")
        result = block.input if isinstance(block.input, dict) else json.loads(block.input)
        return finalise(result, segments, self.rubric, self.cfg["model"],
                        (resp.usage.input_tokens, resp.usage.output_tokens))
