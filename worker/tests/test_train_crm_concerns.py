"""Train page rules -> rubric, concern extraction + roll-up, Zoho stage sync + remap, concern playbooks."""
import json
from types import SimpleNamespace

import pytest

psycopg = pytest.importorskip("psycopg")
from closerqa import pipeline
from closerqa.analyze import Analyzer
from closerqa.crm import Zoho, sync_crm
from closerqa.insights import build_insights, needs_refresh
from closerqa.journey import JourneyBuilder, rollup_concerns
from test_pipeline import FILES, FakeClaude, FakeDrive, FakeTranscriber, run_sync, store  # noqa: F401  (store = fixture)


def act_as(store, email, role):
    c = store.b.conn
    c.execute("insert into app_members (email, role) values (%s, %s) on conflict (email) do update set role = excluded.role", (email, role))
    c.execute("select set_config('request.jwt.claims', %s, false)", (json.dumps({"email": email}),))


def save(store, **item):
    return store.b.conn.execute("select public.save_training_item(%s::jsonb) as id", (json.dumps(item),)).fetchone()["id"]


# ------------------------------------------------------------------ Train -> rubric
def test_starter_training_compiles_to_a_rubric(store):
    rows = store.b.select("training_items")
    assert len(rows) == 108                                                   # 101 + 7 persona signals
    r = store.compiled_rubric()
    assert len(r["persona_rules"]) == 7 and any(x["direction"] == "cold" for x in r["persona_rules"])
    assert r["version"] == store.training_version() and r["version"].startswith("t")
    assert len(r["checks"]) == 6 and len(r["guardrails"]) == 7 and len(r["concern_topics"]) == 17
    assert {t["id"] for t in r["concern_topics"]} >= {"setup_cost_high", "royalty_fee_high", "family_approval"}
    assert any(m["value"] == "Token Amount Received" and m["bucket"] == "token_received" for m in r["crm_map"])
    assert r["scoring"]["pass_mark"] == 65 and r["call_goal"]
    assert store.compiled_rubric()["version"] == r["version"]                # stable until something changes


def test_only_admins_edit_training_and_every_edit_changes_the_version(store):
    v0 = store.training_version()
    act_as(store, "viewer@x.com", "viewer")
    with pytest.raises(psycopg.errors.RaiseException, match="admin only"):
        save(store, kind="fact", title="Fee", body="Franchise fee is Rs 5 lakh")
    act_as(store, "vivek@x.com", "admin")
    fid = save(store, kind="fact", title="Franchise fee", body="Franchise fee is INR 5 lakh plus GST")
    gid = save(store, kind="guardrail", title="Never quote a discount in writing", body="No discounts in WhatsApp", severity="major")
    v1 = store.training_version()
    assert v1 != v0
    r = store.compiled_rubric()
    assert "Franchise fee is INR 5 lakh plus GST" in r["approved_facts"]
    g = next(g for g in r["guardrails"] if g["name"].startswith("Never quote"))
    assert g["id"] == "never_quote_a_discount_in_writing" and g["severity"] == "major"
    # turning it off removes it from the rubric
    save(store, id=str(gid), title="Never quote a discount in writing", active=False)
    assert all(not g["name"].startswith("Never quote") for g in store.compiled_rubric()["guardrails"])
    # validation
    with pytest.raises(psycopg.errors.RaiseException, match="severity"):
        save(store, kind="guardrail", title="No severity")
    with pytest.raises(psycopg.errors.RaiseException, match="topic"):
        save(store, kind="answer", title="Cost too high", body="Explain")
    with pytest.raises(psycopg.errors.RaiseException, match="bucket"):
        save(store, kind="crm_map", title="Some status", options={"zoho_field": "Lead_Status", "bucket": "nonsense"})
    # an answer attached to a topic reaches the prompt
    save(store, kind="answer", title="Setup cost looks too high", body="Break the cost into land, fit-out and fee.", options={"topic": "setup_cost_high"})
    r = store.compiled_rubric()
    assert r["approved_answers"][0]["topic"] == "setup_cost_high"
    from closerqa.analyze import system_prompt
    assert "Break the cost into land" in system_prompt(r) and "INR 5 lakh plus GST" in system_prompt(r)
    events = store.b.select("training_events")
    assert {e["action"] for e in events} >= {"create", "update"}
    store.b.conn.execute("select public.delete_training_item(%s)", (fid,))
    assert "Franchise fee is INR 5 lakh plus GST" not in store.compiled_rubric()["approved_facts"]


def test_changing_the_crm_map_does_not_change_the_analysis_version(store):
    act_as(store, "vivek@x.com", "admin")
    v = store.training_version()
    save(store, kind="crm_map", title="Brand New Status", options={"zoho_field": "Lead_Status", "bucket": "negotiation"})
    assert store.training_version() == v


# ------------------------------------------------------------------ concerns
class ConcernClaude(FakeClaude):
    """Analyses return two concerns; the second call of a lead resolves the family concern."""
    def create(self, **kw):
        resp = super().create(**kw)
        if kw["tools"][0]["name"] == "submit_call_evaluation":
            n = sum(1 for c in self.calls if c == "submit_call_evaluation")
            resp.content[0].input["concerns"] = [
                {"topic": "setup_cost_high", "concern": "Total setup cost looks too high", "quote": "kharcha zyada hai", "segment_id": 3,
                 "intensity": "hesitation", "status": "resolved", "closer_response": "Broke the cost down line by line",
                 "response_quality": "strong", "matches_approved_answer": True},
                {"topic": "family_approval", "concern": "Needs to ask his father", "quote": "papa se poochna padega", "segment_id": 5,
                 "intensity": "hesitation", "status": "unresolved" if n % 2 else "resolved", "closer_response": "Offered a joint call",
                 "response_quality": "ok", "better_response": "Fix a date for the family call", "matches_approved_answer": None},
                {"topic": "not_a_real_topic", "topic_label": "Parking", "concern": "Where will customers park?", "status": "not_addressed",
                 "intensity": "question", "response_quality": "none"},
            ]
        return resp


def test_concerns_are_stored_per_call_and_rolled_up_per_lead(store):
    run_sync(store)
    drive, tr = FakeDrive(FILES), FakeTranscriber()
    real_dl = drive.download
    def dl(fid, dest):
        tr.current = fid
        return real_dl(fid, dest)
    drive.download = dl
    pipeline.transcribe(store, drive, batch=3, transcriber=tr)
    rubric = store.compiled_rubric()
    claude = ConcernClaude()
    claude.rubric = rubric
    pipeline.analyze(store, analyzer=Analyzer(rubric, client=claude), batch=4)

    rows = store.b.select("call_concerns")
    assert len(rows) == 7 * 3
    other = [r for r in rows if r["topic"] == "other"]
    assert len(other) == 7 and other[0]["status"] == "not_addressed" and other[0]["response_quality"] == "none"
    cost = next(r for r in rows if r["topic"] == "setup_cost_high")
    assert cost["status"] == "resolved" and cost["better_response"] is None and cost["matches_answer"] is True
    a = store.b.select("call_analyses", limit=1)[0]["analysis"]
    assert a["metrics"]["concerns_raised"] == 3 and a["metrics"]["concerns_resolved"] <= 3
    assert a["objections"] and a["rubric_version"] if "rubric_version" in a else True

    # re-analysis replaces the rows instead of duplicating them
    store.b.conn.execute("update calls set reanalyse = true where status = 'done'")
    pipeline.analyze(store, analyzer=Analyzer(rubric, client=claude), batch=4)
    assert len(store.b.select("call_concerns")) == 7 * 3

    lead = next(l for l in store.b.select("leads") if l["phone"] == "9876543210")
    calls = store.lead_calls(lead["id"])
    roll = {r["topic"]: r for r in rollup_concerns(calls)}
    assert roll["setup_cost_high"]["status"] == "resolved" and roll["setup_cost_high"]["times_raised"] == 2
    assert roll["family_approval"]["times_raised"] == 2
    j = pipeline.journeys(store, builder=JourneyBuilder(rubric, client=claude))
    assert j["errors"] == 0
    jr = store.b.select("lead_journeys", {"lead_id": lead["id"]})[0]["journey"]
    assert {c["topic"] for c in jr["concerns"]} == {"setup_cost_high", "family_approval", "other"}


def test_rollup_flags_a_concern_that_came_back(store):
    def call(day, status):
        return {"called_at": f"2026-12-0{day}T10:00:00Z", "analysis": {"concerns": [
            {"topic": "roi_payback", "topic_label": "ROI", "concern": "Doubts payback", "status": status, "closer_response": "x"}]}}
    roll = rollup_concerns([call(1, "resolved"), call(3, "unresolved")])
    assert roll[0]["status"] == "recurring" and roll[0]["times_raised"] == 2
    assert rollup_concerns([call(1, "unresolved"), call(3, "resolved")])[0]["status"] == "resolved"
    assert rollup_concerns([call(1, "partial")])[0]["status"] == "partial"


# ------------------------------------------------------------------ Zoho
class FakeZohoClient(Zoho):
    def __init__(self):
        self.ok = True
        self.seen = []

    def lookup_phone(self, phone):
        self.seen.append(phone)
        if phone == "9876543210":
            return {"found": True, "id": "Z1", "status": "Initial Closer Meeting Successful", "stage": "Prospect",
                    "drop_reason": None, "fee_received": "No", "token_amount": None, "status_at": "2026-12-08T10:00:00+05:30",
                    "owner": "Nouf Ansari", "closer": "Rishabh Singh", "matches": 1, "source": "Meta Lead Form",
                    "profile": {"occupation": "Businessman", "budget": "26 to 60 Lacs", "city": "Pune", "age": "34"}}
        return {"found": False}

    def lead_notes(self, zoho_id, limit=20):
        self.notes_seen = getattr(self, "notes_seen", 0) + 1
        return [{"content": "Discussed BS Franchise, will follow up next week.", "by": "Rishabh Singh",
                 "by_email": "rishabh@x.com", "at": "2026-12-09T12:00:00+05:30", "title": None}]


def test_zoho_stage_is_copied_mapped_and_remapped(store):
    run_sync(store)
    z = FakeZohoClient()
    r = sync_crm(store, zoho=z)
    assert r["in_crm"] == 1 and r["not_in_crm"] >= 1 and r["errors"] == 0
    lead = next(l for l in store.b.select("leads") if l["phone"] == "9876543210")
    assert lead["zoho_id"] == "Z1" and lead["crm_status"] == "Initial Closer Meeting Successful"
    assert lead["crm_bucket"] == "meeting_successful" and lead["crm_owner"] == "Nouf Ansari" and lead["crm_matches"] == 1
    assert lead["lead_source"] == "Meta Lead Form"
    assert (lead["crm_profile"] or {}).get("occupation") == "Businessman" and lead["crm_profile"]["city"] == "Pune"
    assert lead["crm_notes"] and lead["crm_notes"][0]["by"] == "Rishabh Singh" and lead["crm_last_note_at"] is not None
    assert r["notes"] == 1
    gone = next(l for l in store.b.select("leads") if l["phone"] == "9123456789")
    assert gone["crm_bucket"] == "not_in_crm"
    n = len(z.seen)
    assert sync_crm(store, zoho=z)["in_crm"] == 0 and len(z.seen) == n          # fresh -> nothing re-fetched

    act_as(store, "vivek@x.com", "admin")                                        # remap from the dashboard
    save(store, kind="crm_map", title="Initial Closer Meeting Successful", options={"zoho_field": "Lead_Status", "bucket": "negotiation"})
    assert store.lead(lead["id"])["crm_bucket"] == "negotiation"
    # open leads are re-checked after CRM_REFRESH_HOURS
    store.b.conn.execute("update leads set crm_synced_at = now() - interval '7 hours' where id = %s", (lead["id"],))
    assert [x["id"] for x in store.leads_for_crm(10)] == [lead["id"]]


def test_unmapped_status_is_flagged_unknown_and_stage_is_the_fallback(store):
    assert store.b.rpc("crm_bucket_of", {"p_status": "Something New", "p_stage": None}) == "unknown"
    assert store.b.rpc("crm_bucket_of", {"p_status": "-None-", "p_stage": "Dead-Leads"}) == "dead"
    assert store.b.rpc("crm_bucket_of", {"p_status": "token amount received", "p_stage": None}) == "token_received"


# ------------------------------------------------------------------ playbooks
class PlaybookClaude:
    def __init__(self):
        self.messages = self
        self.n = 0

    def create(self, **kw):
        self.n += 1
        inp = {"what_prospects_mean": "They fear a long payback.", "why_it_loses_deals": "Unresolved cases ended dead.",
               "recommended_answer": "Walk through the P&L on [FIGURE NEEDED].", "key_points": ["Use the P&L"], "avoid": ["Promising returns"],
               "proof_needed": ["Franchisee P&L"]}
        return SimpleNamespace(content=[SimpleNamespace(type="tool_use", input=inp)], usage=SimpleNamespace(input_tokens=5, output_tokens=5))


def test_playbook_is_written_once_enough_cases_exist_and_refreshed_when_they_double(store):
    run_sync(store, FILES[:1])
    call = store.b.select("calls")[0]

    def add(n, status):
        for _ in range(n):
            store.b.insert("call_concerns", {"call_id": call["id"], "lead_id": call["lead_id"], "closer_id": call["closer_id"],
                                             "topic": "roi_payback", "concern": "Doubts payback", "status": status,
                                             "closer_response": "talked about margins", "response_quality": "weak"})
    rubric = store.compiled_rubric()
    cl = PlaybookClaude()
    add(3, "unresolved")
    assert build_insights(store, rubric, client=cl)["playbooks"] == 0           # below the minimum
    add(3, "resolved")
    assert build_insights(store, rubric, client=cl)["playbooks"] == 1 and cl.n == 1
    row = store.b.select("concern_insights")[0]
    assert row["topic"] == "roi_payback" and row["based_on"] == 6 and "payback" in row["data"]["what_prospects_mean"]
    assert build_insights(store, rubric, client=cl)["playbooks"] == 0           # nothing new
    add(6, "unresolved")
    assert build_insights(store, rubric, client=cl)["playbooks"] == 1           # 12 cases >= 6 + 5
    assert needs_refresh(4, None, 5) is False and needs_refresh(5, None, 5) is True
