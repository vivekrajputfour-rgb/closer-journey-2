"""Follow-ups: turn the journey's follow-up hint into a dated row, and keep each row's status fresh.

One active follow-up per lead, rebuilt whenever the lead gets a new analysed call (the journey signature changes).
Between calls, `refresh` marks each follow-up overdue/open, flips it to done when a new CRM note shows the team
made contact, and removes it once the lead is closed (token received, won or dead). No LLM is used here.
"""
from __future__ import annotations

from datetime import datetime, time, timedelta, timezone

from .filenames import IST

CLOSED_BUCKETS = {"token_received", "won", "dead", "ignore"}
CLOSED_STAGES = {"won", "lost", "token_paid"}
DEFAULT_HOUR = 10          # time of day for an assumed follow-up (10:00 IST)


def _dt(v) -> datetime | None:
    if v is None or v == "":
        return None
    if isinstance(v, datetime):
        return v if v.tzinfo else v.replace(tzinfo=timezone.utc)
    try:
        return datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    except ValueError:
        return None


def resolve_due(raw: dict, facts: dict, default_days: float, now: datetime | None = None) -> dict:
    """Return {due_at, due_text, date_assumed, source} for a follow-up, defaulting the date when none was given."""
    now = now or datetime.now(timezone.utc)
    due_date = (raw.get("due_date") or "").strip() if isinstance(raw.get("due_date"), str) else None
    if due_date:
        try:
            d = datetime.strptime(due_date, "%Y-%m-%d").date()
            t = time(DEFAULT_HOUR, 0)
            tm = (raw.get("due_time") or "").strip()
            if tm:
                try:
                    hh, mm = tm.split(":")[:2]; t = time(int(hh), int(mm))
                except Exception:  # noqa: BLE001
                    pass
            due = datetime.combine(d, t, tzinfo=IST)
            return {"due_at": due.astimezone(timezone.utc).isoformat(), "due_text": raw.get("due_text"),
                    "date_assumed": False, "source": "call"}
        except ValueError:
            pass
    base = _dt(facts.get("last_call_at")) or now                       # no date given: default N days after the last call
    due = base + timedelta(days=default_days or 2)
    if due < now:                                                      # never default into the past
        due = now + timedelta(days=1)
    due = datetime.combine(due.astimezone(IST).date(), time(DEFAULT_HOUR, 0), tzinfo=IST)
    return {"due_at": due.astimezone(timezone.utc).isoformat(), "due_text": raw.get("due_text"),
            "date_assumed": True, "source": "default"}


def is_active(lead: dict, journey: dict) -> bool:
    if (lead.get("crm_bucket") in CLOSED_BUCKETS) or (journey.get("stage") in CLOSED_STAGES):
        return False
    return True


def apply(store, lead: dict, calls: list[dict], journey: dict, signature: str, default_days: float) -> str:
    """Create/replace or delete the lead's follow-up from a freshly built journey. Returns an action word."""
    raw = journey.get("follow_up") or {}
    if not is_active(lead, journey) or raw.get("needed") is False:
        store.delete_follow_up(lead["id"])
        return "closed"
    done = [c for c in calls if c.get("analysis")]
    last = max(done, key=lambda c: str(c.get("called_at")), default=None)
    due = resolve_due(raw, journey.get("journey", {}).get("facts", {}), default_days)
    row = {
        "lead_id": lead["id"],
        "closer_id": (last or {}).get("closer_id") or (lead.get("closer_ids") or [None])[-1],
        "due_at": due["due_at"], "due_text": due["due_text"], "date_assumed": due["date_assumed"],
        "reason": (raw.get("reason") or journey.get("summary") or "")[:400],
        "action": (raw.get("action") or journey.get("journey", {}).get("next_best_action") or "")[:400],
        "source": due["source"], "source_call_id": (last or {}).get("id"), "source_sig": signature,
        "confidence": raw.get("confidence") or "low", "baseline_note_at": lead.get("crm_last_note_at"),
    }
    store.save_follow_up(row)
    return "saved"


def refresh(store) -> dict:
    """Mark every pending follow-up open/overdue/done_auto and drop follow-ups whose lead has closed. No LLM."""
    from .pipeline import HOST
    run = store.run_start("followups", HOST)
    now = datetime.now(timezone.utc)
    leads = {l["id"]: l for l in store.b.select("leads", columns="id,crm_bucket,crm_last_note_at")}
    journeys = {j["lead_id"]: j for j in store.b.select("lead_journeys", columns="lead_id,stage")}
    overdue = open_n = done_auto = removed = 0
    try:
        for fu in store.follow_ups():
            lead = leads.get(fu["lead_id"])
            if not lead:
                continue
            j = journeys.get(fu["lead_id"], {})
            if (lead.get("crm_bucket") in CLOSED_BUCKETS) or (j.get("stage") in CLOSED_STAGES):
                store.delete_follow_up(fu["lead_id"]); removed += 1; continue
            if fu.get("status") in ("done", "dismissed"):
                continue
            baseline = _dt(fu.get("baseline_note_at")) or _dt(fu.get("created_at"))
            last_note = _dt(lead.get("crm_last_note_at"))
            want_status, want_reason = None, None
            if last_note and baseline and last_note > baseline + timedelta(minutes=1):
                want_status = "done_auto"; want_reason = f"A new CRM note was added on {last_note.astimezone(IST).strftime('%d %b')}, so contact was likely made."
            elif _dt(fu.get("due_at")) and _dt(fu["due_at"]) < now:
                want_status = "overdue"
            else:
                want_status = "open"
            if fu.get("auto_status") != want_status or (want_status == "done_auto" and fu.get("auto_done_reason") != want_reason):
                store.set_follow_up_auto(fu["lead_id"], want_status, want_reason)
            overdue += want_status == "overdue"; open_n += want_status == "open"; done_auto += want_status == "done_auto"
        store.run_end(run, overdue + open_n + done_auto, 0, f"open {open_n}, overdue {overdue}, auto-done {done_auto}, removed {removed}")
    except Exception as e:  # noqa: BLE001
        store.run_end(run, 0, 1, f"followups failed: {e}")
        raise
    return {"open": open_n, "overdue": overdue, "done_auto": done_auto, "removed": removed}
