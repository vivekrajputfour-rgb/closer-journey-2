"""Follow-up extraction + status refresh, lead persona/temperature, and the daily e-mail composition."""
import json
from datetime import datetime, timedelta, timezone

import pytest

psycopg = pytest.importorskip("psycopg")
from closerqa import emailer, followups, pipeline
from closerqa.analyze import Analyzer
from closerqa.config import load_rubric_file
from closerqa.journey import JourneyBuilder
from test_pipeline import FILES, FakeClaude, FakeDrive, FakeTranscriber, run_sync, store  # noqa: F401


class TruncatedJourneyClaude(FakeClaude):
    """Simulates the model running out of output tokens on a long history (tool call missing 'stage')."""
    def create(self, **kw):
        resp = super().create(**kw)
        if kw["tools"][0]["name"] == "submit_lead_journey":
            resp.content[0].input.pop("stage", None)       # truncated output
            resp.stop_reason = "max_tokens"
        return resp


class JourneyClaude(FakeClaude):
    """A multi-call journey that also returns temperature, persona and a dated follow-up."""
    def create(self, **kw):
        resp = super().create(**kw)
        if kw["tools"][0]["name"] == "submit_lead_journey":
            resp.content[0].input.update(
                temperature="hot",
                temperature_reasons=["Funds ready in hand", "Asked about the token amount"],
                persona={"profession": "runs a garment shop", "employment": "business_owner", "work_type": "retail",
                         "interests": ["wants a second business"], "investment_capacity": "40 lakh",
                         "buying_intent": "ready", "decision_role": "sole decision maker"},
                follow_up={"needed": True, "due_date": "2026-12-20", "due_time": "16:00",
                           "due_text": "call Saturday evening", "reason": "Agreement sent, awaiting sign-off",
                           "action": "Confirm the agreement and fix the token payment date", "confidence": "high"})
        return resp


def test_journey_falls_back_when_model_output_is_truncated(store):
    claude = TruncatedJourneyClaude()
    rubric = _prep(store, claude)
    res = pipeline.journeys(store, builder=JourneyBuilder(rubric, client=claude))
    assert res["errors"] == 0                                     # no lead should error out
    lead = next(l for l in store.b.select("leads") if l["phone"] == "9876543210")
    j = store.b.select("lead_journeys", {"lead_id": lead["id"]})[0]
    assert j["stage"] and j["temperature"] in ("hot", "warm", "cold")   # still gets a journey + temperature
    assert store.b.select("follow_ups", {"lead_id": lead["id"]})        # and a follow-up


def _prep(store, claude):
    run_sync(store)
    drive, tr = FakeDrive(FILES), FakeTranscriber()
    real_dl = drive.download
    drive.download = lambda fid, dest: (setattr(tr, "current", fid), real_dl(fid, dest))[1]
    pipeline.transcribe(store, drive, batch=3, transcriber=tr)
    rubric = load_rubric_file()
    pipeline.analyze(store, analyzer=Analyzer(rubric, client=claude), batch=4)
    return rubric


# ------------------------------------------------------------------ resolve_due
def test_resolve_due_uses_a_stated_date_else_defaults():
    facts = {"last_call_at": "2026-12-10T10:00:00+00:00"}
    now = datetime(2026, 12, 12, tzinfo=timezone.utc)
    stated = followups.resolve_due({"due_date": "2026-12-20", "due_time": "16:00", "due_text": "Saturday"}, facts, 2, now)
    assert stated["date_assumed"] is False and stated["due_at"].startswith("2026-12-20")
    default = followups.resolve_due({"due_date": None, "due_text": None}, facts, 2, now)
    assert default["date_assumed"] is True and default["source"] == "default"
    # a default that would land in the past is pushed to tomorrow
    old = followups.resolve_due({}, {"last_call_at": "2026-11-01T10:00:00+00:00"}, 2, now)
    assert old["due_at"] > now.isoformat()


# ------------------------------------------------------------------ persona + follow-up written by the journey stage
def test_journey_writes_temperature_persona_and_followup(store):
    claude = JourneyClaude()
    rubric = _prep(store, claude)
    pipeline.journeys(store, builder=JourneyBuilder(rubric, client=claude))
    lead = next(l for l in store.b.select("leads") if l["phone"] == "9876543210")   # 2 calls -> AI journey
    j = store.b.select("lead_journeys", {"lead_id": lead["id"]})[0]
    assert j["temperature"] == "hot"
    persona = j["persona"] if isinstance(j["persona"], dict) else json.loads(j["persona"])
    assert persona["employment"] == "business_owner" and persona["reasons"]
    fu = store.b.select("follow_ups", {"lead_id": lead["id"]})[0]
    assert fu["due_at"].startswith("2026-12-20") if isinstance(fu["due_at"], str) else fu["due_at"].year == 2026
    assert fu["status"] == "pending" and "token" in fu["action"].lower() and fu["source_call_id"]

    # single-call leads still get a heuristic temperature + a (defaulted) follow-up
    single = next(l for l in store.b.select("leads") if (l["display_name"] or "").startswith("Sun Optics") and l["call_count"] == 1)
    js = store.b.select("lead_journeys", {"lead_id": single["id"]})[0]
    assert js["temperature"] in ("hot", "warm", "cold") and js["model"] == "rules"
    assert store.b.select("follow_ups", {"lead_id": single["id"]})


# ------------------------------------------------------------------ status refresh (overdue / auto-done / closed)
def test_followup_refresh_marks_overdue_autodone_and_removes_closed(store):
    claude = JourneyClaude()
    rubric = _prep(store, claude)
    pipeline.journeys(store, builder=JourneyBuilder(rubric, client=claude))
    lead = next(l for l in store.b.select("leads") if l["phone"] == "9876543210")

    # due date is in the past -> overdue
    store.b.update("follow_ups", {"lead_id": lead["id"]}, {"due_at": "2026-01-01T00:00:00+00:00", "baseline_note_at": "2026-12-01T00:00:00+00:00"})
    followups.refresh(store)
    assert store.b.select("follow_ups", {"lead_id": lead["id"]})[0]["auto_status"] == "overdue"

    # a newer CRM note than the baseline -> auto-done
    store.b.update("leads", {"id": lead["id"]}, {"crm_last_note_at": "2026-12-15T00:00:00+00:00"})
    followups.refresh(store)
    fu = store.b.select("follow_ups", {"lead_id": lead["id"]})[0]
    assert fu["auto_status"] == "done_auto" and "note" in (fu["auto_done_reason"] or "").lower()

    # lead becomes closed (token received) -> follow-up removed
    store.b.update("leads", {"id": lead["id"]}, {"crm_bucket": "token_received"})
    followups.refresh(store)
    assert store.b.select("follow_ups", {"lead_id": lead["id"]}) == []


# ------------------------------------------------------------------ member confirm RPC
def test_set_follow_up_rpc(store):
    claude = JourneyClaude()
    rubric = _prep(store, claude)
    pipeline.journeys(store, builder=JourneyBuilder(rubric, client=claude))
    lead = next(l for l in store.b.select("leads") if l["phone"] == "9876543210")
    store.b.conn.execute("insert into app_members (email, role) values ('v@x.com','admin') on conflict (email) do nothing")
    store.b.conn.execute("select set_config('request.jwt.claims', %s, false)", (json.dumps({"email": "v@x.com"}),))
    store.b.conn.execute("select set_follow_up(%s, 'done', null, null)", (lead["id"],))
    fu = store.b.select("follow_ups", {"lead_id": lead["id"]})[0]
    assert fu["status"] == "done" and fu["confirmed_by"] == "v@x.com"


# ------------------------------------------------------------------ the daily e-mail
class FakeSMTP:
    sent = []
    def __init__(self, *a, **k): pass
    def __enter__(self): return self
    def __exit__(self, *a): return False
    def starttls(self, **k): pass
    def login(self, u, p): pass
    def sendmail(self, frm, to, msg): FakeSMTP.sent.append((to[0], msg))


def test_daily_email_builds_and_sends(store, monkeypatch):
    claude = JourneyClaude()
    rubric = _prep(store, claude)
    pipeline.journeys(store, builder=JourneyBuilder(rubric, client=claude))
    monkeypatch.setenv("GMAIL_USER", "followups@burgersinghonline.com")
    monkeypatch.setenv("GMAIL_APP_PASSWORD", "app-pass-xxxx")
    monkeypatch.setenv("DASHBOARD_URL", "https://dash.example")
    store.b.insert("app_config", {"key": "email", "value": {"enabled": True, "test_mode": True, "test_to": "vivek@x.com",
                                  "managers": ["m1@x.com"], "sender_name": "Burger Singh"}}, on_conflict="key")
    FakeSMTP.sent = []
    monkeypatch.setattr(emailer.smtplib, "SMTP", FakeSMTP)
    # pin the hot lead's follow-up to tomorrow so its row (with the action + temperature) renders in the window
    hot_lead = next(l for l in store.b.select("leads") if l["phone"] == "9876543210")
    tomorrow = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()
    store.b.update("follow_ups", {"lead_id": hot_lead["id"]}, {"due_at": tomorrow})

    res = emailer.run_daily(store, force=True)
    assert res["sent"] >= 2 and res["test_mode"] is True                      # at least one closer + the manager summary
    assert all(to == "vivek@x.com" for to, _ in FakeSMTP.sent)                # test mode -> everything to the test address
    # check the composed HTML directly (the MIME body above is base64-encoded)
    data = emailer.gather(store)
    rish = next(c for c in data["closers"].values() if "Rishabh" in c["name"])
    groups = emailer.bucketise([f for f in data["follow_ups"] if f["closer_id"] == rish["id"]], datetime.now(timezone.utc))
    chtml = emailer.closer_email_html(rish, groups, emailer.hot_leads_for(rish["id"], data), data, "https://dash.example")
    assert "token" in chtml.lower() and "HOT" in chtml
    assert "Rishabh" in emailer.manager_email_html(data, "https://dash.example")
