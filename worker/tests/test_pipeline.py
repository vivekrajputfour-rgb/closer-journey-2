"""End-to-end pipeline test against a real Postgres (schema.sql applied) with fake Drive / Whisper / Claude."""
import os
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

psycopg = pytest.importorskip("psycopg")
from closerqa import pipeline
from closerqa.analyze import Analyzer, compute_score
from closerqa.config import load_rubric_file
from closerqa.journey import JourneyBuilder
from closerqa.store import PgBackend, Store

ROOT = Path(__file__).resolve().parents[2]
DSN = os.environ.get("TEST_PG_DSN", "host=/tmp port=5544 user=pgtest dbname=postgres")
STUB = """
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema if not exists auth;
create or replace function auth.jwt() returns jsonb language sql stable as $f$ select coalesce(nullif(current_setting('request.jwt.claims', true),''),'{}')::jsonb $f$;
"""


@pytest.fixture()
def store():
    admin = psycopg.connect(DSN, autocommit=True)
    admin.execute("select pg_terminate_backend(pid) from pg_stat_activity where datname = 'cj_test' and pid <> pg_backend_pid()")
    admin.execute("drop database if exists cj_test")
    admin.execute("create database cj_test")
    dsn = DSN.replace("dbname=postgres", "dbname=cj_test")
    c = psycopg.connect(dsn, autocommit=True)
    c.execute(STUB)
    c.execute((ROOT / "supabase" / "schema.sql").read_text())
    c.close()
    st = Store(PgBackend(dsn))
    yield st
    try:
        st.b.conn.close()
    except Exception:
        pass
    admin.close()


# ------------------------------------------------------------------ fakes
def f(id_, name, owner, size=500_000, mime="video/3gpp"):
    return {"id": id_, "name": name, "mimeType": mime, "size": str(size), "createdTime": "2026-12-09T10:00:00Z",
            "webViewLink": f"https://drive.google.com/file/d/{id_}/view",
            "owners": [{"displayName": owner[0], "emailAddress": owner[1]}]}


RISH = ("Rishabh Singh", "rishabh.singh@burgersinghonline.com")
DEEP = ("Deepak Grover", "deepak.grover@burgersinghonline.com")
FILES = [
    f("a1", "Call 9876543210_261201_101010.m4a", RISH),
    f("a2", "Call +919876543210_261205_101010.m4a", RISH),
    f("a3", "Call Sun Optics Shivam  Lalit_261204_101010.m4a", RISH),
    f("a4", "Call Sun Optics Shivam Lalit_261206_101010.m4a", RISH),       # same contact, same closer
    f("b1", "Call Sun Optics Shivam Lalit_261207_101010.m4a", DEEP),       # same name, other closer -> different lead
    f("c1", "Call Unknown_261208_101010.m4a", RISH),
    f("c2", "Call Unknown_261208_111111.m4a", RISH),                       # two unknowns must stay separate
    f("d1", "Call 9123456789_261209_101010.m4a", DEEP, size=2000),         # too small -> skipped
    f("e1", "notes.pdf", RISH, mime="application/pdf"),                    # not audio
]


class FakeDrive:
    def __init__(self, files):
        self.files = files
        self.downloads = []

    def list_folder(self, folder_id):
        yield from self.files

    def download(self, file_id, dest):
        self.downloads.append(file_id)
        dest.write_bytes(b"x")
        return dest


class FakeTranscriber:
    fail_ids: set = set()

    def transcribe(self, path):
        fid = self.current
        if fid in self.fail_ids:
            raise RuntimeError("boom")
        segs = [{"id": i, "start": i * 4.0, "end": i * 4.0 + 3, "text": t, "speaker": None} for i, t in enumerate(
            ["Hello sir, main Burger Singh se bol raha hoon", "Haan boliye", "Aapka budget kitna hai franchise ke liye?",
             "Around forty lakh, location Pune", "Theek hai, main agreement bhej deta hoon kal tak",
             "Okay, send it, I will discuss with my family"] * 2)]
        return {"engine": "fake", "model": "fake", "language": "hi", "audio_seconds": 52.0, "segments": segs, "text": " ".join(s["text"] for s in segs)}


class FakeClaude:
    def __init__(self):
        self.calls = []
        self.messages = self

    def create(self, **kw):
        tool = kw["tools"][0]["name"]
        self.calls.append(tool)
        if tool == "submit_call_evaluation":
            inp = {"summary": "Closer qualified the prospect and promised an agreement.", "outcome": "agreement_sent",
                   "outcome_detail": "agreement by tomorrow", "closer_segment_ids": [0, 2, 4],
                   "checks": [{"id": c["id"], "score": 8, "reasoning": "ok"} for c in self.rubric["checks"]],
                   "guardrail_breaches": [{"id": "income_guarantee", "evidence": {"quote": "paisa wapas guaranteed", "segment_id": 4}, "reasoning": "promised returns"}] if self.breach else [],
                   "qualification": [{"id": "budget", "captured": True, "value": "40 lakh"}, {"id": "city", "captured": True, "value": "Pune"}],
                   "objections": [{"objection": "Needs family approval", "handled": False}],
                   "commitments": [{"owner": "closer", "what": "send agreement", "due": "tomorrow"}],
                   "buyer_signals": {"positive": ["has budget"], "negative": []}, "next_step": "send agreement",
                   "strengths": ["Clear discovery"], "weaknesses": ["No dated next step"], "coaching_tips": ["Fix a date"],
                   "sentiment": {"prospect_start": "neutral", "prospect_end": "positive", "closer_tone": "warm"}}
        else:
            inp = {"summary": "Prospect moved from discovery to agreement stage.", "stage": "proposal_sent", "momentum": "rising",
                   "win_probability": 55, "timeline": [{"call_index": 1, "headline": "Discovery", "stage_after": "discovery"}],
                   "objections": [{"objection": "Needs family approval", "status": "open"}],
                   "commitments": [{"owner": "closer", "what": "send agreement", "status": "pending"}],
                   "next_best_action": "Follow up on the agreement"}
        return SimpleNamespace(content=[SimpleNamespace(type="tool_use", input=inp)], usage=SimpleNamespace(input_tokens=1000, output_tokens=300))
    rubric = load_rubric_file()
    breach = False


def run_sync(store, files=FILES):
    return pipeline.sync(store, FakeDrive(files))


# ------------------------------------------------------------------ tests
def test_sync_groups_leads_and_is_idempotent(store):
    r = run_sync(store)
    assert r["seen"] == 8 and r["new"] == 8 and r["skipped"] == 1          # pdf ignored; tiny file skipped
    assert run_sync(store)["new"] == 0                                      # second run adds nothing
    closers = {c["email"]: c["name"] for c in store.b.select("closers")}
    assert closers["rishabh.singh@burgersinghonline.com"] == "Rishabh Singh" and len(closers) == 2
    leads = store.b.select("leads")
    by_phone = [l for l in leads if l["phone"] == "9876543210"]
    assert len(by_phone) == 1 and by_phone[0]["call_count"] == 2           # number with and without +91 -> one lead
    named = [l for l in leads if l["phone"] is None and "Sun Optics" in (l["display_name"] or "")]
    assert len(named) == 2                                                  # same contact name, two closers = two leads
    assert sorted(l["call_count"] for l in named) == [1, 2]
    unknown = [l for l in leads if (l["display_name"] or "").startswith("Unknown caller")]
    assert len(unknown) == 2                                                # never merged
    skipped = store.b.select("calls", {"status": "skipped"})
    assert len(skipped) == 1


def test_sync_only_registers_recordings_inside_the_backfill_window(store, monkeypatch):
    from datetime import datetime, timezone
    now = datetime(2026, 12, 10, 6, 0, tzinfo=timezone.utc)
    monkeypatch.setenv("BACKFILL_DAYS", "7")                                # cutoff = 3 Dec; the call on 1 Dec is too old
    r = pipeline.sync(store, FakeDrive(FILES), now=now)
    assert r["new"] == 7 and r["too_old"] == 1
    assert [l["call_count"] for l in store.b.select("leads") if l["phone"] == "9876543210"] == [1]
    assert pipeline.sync(store, FakeDrive(FILES), now=now)["new"] == 0       # idempotent
    monkeypatch.setenv("BACKFILL_DAYS", "30")                               # widening the window picks the old one up later
    assert pipeline.sync(store, FakeDrive(FILES), now=now)["new"] == 1


def test_sync_from_date_wins_over_the_rolling_window(store, monkeypatch):
    from datetime import datetime, timezone
    monkeypatch.setenv("BACKFILL_DAYS", "30")
    monkeypatch.setenv("SYNC_FROM", "2026-12-07")                            # 1, 4, 5, 6 Dec are older
    r = pipeline.sync(store, FakeDrive(FILES), now=datetime(2026, 12, 10, tzinfo=timezone.utc))
    assert r["new"] == 4 and r["too_old"] == 4


def test_full_flow_and_journey(store):
    run_sync(store)
    drive, tr = FakeDrive(FILES), FakeTranscriber()
    orig = tr.transcribe
    def tracked(path):
        return orig(path)
    # tell the fake which file is being processed
    real_dl = drive.download
    def dl(fid, dest):
        tr.current = fid
        return real_dl(fid, dest)
    drive.download = dl
    res = pipeline.transcribe(store, drive, batch=3, transcriber=tr)
    assert res == {"transcribed": 7, "errors": 0}
    assert store.counts() == {"transcribed": 7, "skipped": 1}

    claude = FakeClaude()
    rubric = load_rubric_file()
    out = pipeline.analyze(store, analyzer=Analyzer(rubric, client=claude), batch=4)
    assert out["analysed"] == 7 and store.counts() == {"done": 7, "skipped": 1}
    done = store.b.select("calls", {"status": "done"})
    assert all(c["score"] == 80.0 and c["verdict"] == "PASS" and c["outcome"] == "agreement_sent" for c in done)

    j = pipeline.journeys(store, builder=JourneyBuilder(rubric, client=claude))
    assert j["journeys"] == 5                                              # 5 leads have analysed calls
    two_calls = store.b.select("lead_journeys", {"call_count": 2})
    assert len(two_calls) == 2 and all(r["momentum"] == "rising" and r["stage"] == "proposal_sent" for r in two_calls)
    assert "submit_lead_journey" in claude.calls
    single = [r for r in store.b.select("lead_journeys") if r["call_count"] == 1]
    assert single and all(r["model"] == "rules" for r in single)           # one-call leads cost no LLM call
    assert pipeline.journeys(store, builder=JourneyBuilder(rubric, client=claude)) == {"journeys": 0, "errors": 0}  # nothing stale


def test_transcribe_requeues_on_rate_limit(store):
    from closerqa.transcribe import RateLimited
    run_sync(store)
    class Limited(FakeTranscriber):
        def transcribe(self, path):
            raise RateLimited("cap")
    drive, tr = FakeDrive(FILES), Limited()
    real = drive.download
    def dl(fid, dest):
        tr.current = fid
        return real(fid, dest)
    drive.download = dl
    res = pipeline.transcribe(store, drive=drive, transcriber=tr)
    assert res["transcribed"] == 0 and res["errors"] == 0          # a rate limit is not an error
    assert not store.b.select("calls", {"status": "error"})        # nothing permanently failed; all still queued


def test_drain_interleaves_transcribe_and_analyze(store):
    run_sync(store)
    drive, tr = FakeDrive(FILES), FakeTranscriber()
    real_dl = drive.download
    def dl(fid, dest):
        tr.current = fid
        return real_dl(fid, dest)
    drive.download = dl
    claude = FakeClaude()
    rubric = load_rubric_file()
    res = pipeline.transcribe_and_analyze(store, drive=drive, transcriber=tr,
                                          analyzer=Analyzer(rubric, client=claude))
    assert res["transcribed"] == 7 and res["analysed"] == 7      # both ran in one pass
    assert store.counts() == {"done": 7, "skipped": 1}           # every call transcribed AND analysed
    runs = store.b.select("worker_runs", {"stage": "analyze"})
    assert runs and all(r["errors"] == 0 for r in runs)          # one analyze run row, interleaved batches not logged separately


def test_link_contact_name_merges_and_rebuilds_journey(store):
    run_sync(store)
    leads = store.b.select("leads")
    named = next(l for l in leads if (l["display_name"] or "").startswith("Sun Optics") and l["call_count"] == 2)
    target = next(l for l in leads if l["phone"] == "9876543210")
    merged = store.link_lead_phone(named["id"], "+91 98765 43210", "manual")
    assert merged == target["id"]
    assert store.lead(merged)["call_count"] == 4
    assert store.b.select("leads", {"id": named["id"]}) == []
    # the alias makes the next recording with that saved name land on the merged lead
    run_sync(store, FILES + [f("z9", "Call Sun Optics Shivam Lalit_261210_090909.m4a", RISH)])
    assert store.lead(merged)["call_count"] == 5


def test_guardrail_flag_and_reanalysis(store):
    run_sync(store, FILES[:1])
    drive, tr = FakeDrive(FILES[:1]), FakeTranscriber()
    tr.current = "a1"
    pipeline.transcribe(store, drive, transcriber=tr)
    claude, rubric = FakeClaude(), load_rubric_file()
    claude.breach = True
    pipeline.analyze(store, analyzer=Analyzer(rubric, client=claude))
    call = store.b.select("calls")[0]
    assert call["score"] == 40.0 and call["verdict"] == "FAIL" and call["flag_count"] == 1       # critical cap
    flag = store.b.select("flags")[0]
    assert flag["severity"] == "critical" and flag["quote"] == "paisa wapas guaranteed"
    # reviewer confirms; a later re-analysis must not wipe the review
    store.b.update("flags", {"id": flag["id"]}, {"status": "confirmed"})
    claude.breach = False
    store.b.update("calls", {"id": call["id"]}, {"reanalyse": True})
    assert pipeline.analyze(store, analyzer=Analyzer(rubric, client=claude))["analysed"] == 1
    call = store.b.select("calls")[0]
    assert call["score"] == 80.0 and call["reanalyse"] is False
    assert store.b.select("flags")[0]["status"] == "confirmed"


def test_transcribe_failures_retry_then_error(store):
    run_sync(store, FILES[:1])
    drive, tr = FakeDrive(FILES[:1]), FakeTranscriber()
    tr.current = "a1"
    FakeTranscriber.fail_ids = {"a1"}
    try:
        for _ in range(4):
            pipeline.transcribe(store, drive, transcriber=tr)
    finally:
        FakeTranscriber.fail_ids = set()
    c = store.b.select("calls")[0]
    assert c["status"] == "error" and c["attempts"] == 3 and "boom" in c["error"] and c["error_stage"] == "transcribe"


def test_short_transcript_skips_llm(store):
    run_sync(store, FILES[:1])
    store.b.update("calls", {"drive_file_id": "a1"}, {"status": "transcribed"})
    cid = store.b.select("calls")[0]["id"]
    store.b.insert("call_transcripts", {"call_id": cid, "segments": [{"id": 0, "start": 0, "end": 2, "text": "Hello hello", "speaker": None}], "text": "Hello hello", "engine": "x", "model": "x"})
    claude = FakeClaude()
    pipeline.analyze(store, analyzer=Analyzer(load_rubric_file(), client=claude))
    c = store.b.select("calls")[0]
    assert c["outcome"] == "no_conversation" and c["score"] is None and claude.calls == []


def test_score_math():
    r = load_rubric_file()
    res = {"checks": [{"id": c["id"], "score": 10 if c["id"] != "objection_handling" else None} for c in r["checks"]]}
    s = compute_score(res, r)
    assert s["score"] == 100.0 and s["verdict"] == "PASS"                   # N/A check is excluded, not zeroed
    res["guardrail_breaches"] = [{"id": "unauthorised_discount"}, {"id": "no_next_step"}]
    assert compute_score(res, r)["score"] == 86.0                           # 100 - 10 major - 4 minor
    res["guardrail_breaches"] = [{"id": "rude_language"}]
    s = compute_score(res, r)
    assert s["score"] == 40.0 and s["verdict"] == "FAIL"
