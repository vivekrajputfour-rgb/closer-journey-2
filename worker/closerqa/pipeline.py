"""The four stages. Each is idempotent and resumable — a crashed or timed-out run just leaves rows
for the next run (stale locks are released by claim_calls after 45 minutes)."""
from __future__ import annotations

import socket
import tempfile
import time
from pathlib import Path

from .analyze import Analyzer
from .config import settings
from .drive import Drive
from .filenames import closer_name_from_owner, is_audio_name, norm_name, parse_filename
from .journey import JourneyBuilder
from .transcribe import Transcriber

HOST = socket.gethostname()
MAX_ATTEMPTS = {"transcribe": 3, "analyze": 3}


def rubric_for(store) -> dict:
    """The rubric built from Dashboard -> Train (falls back to the built-in default when Train is empty)."""
    return store.compiled_rubric()


# ---------------------------------------------------------------------- 1. sync (CPU, seconds)
def sync(store, drive: Drive | None = None) -> dict:
    cfg = settings()
    drive = drive or Drive()
    run = store.run_start("sync", HOST)
    known = store.known_file_ids()
    seen = added = skipped = 0
    try:
        for folder in cfg["drive_folder_ids"]:
            for f in drive.list_folder(folder):
                if not (is_audio_name(f["name"]) or f.get("mimeType", "").startswith(("audio/", "video/"))):
                    continue
                seen += 1
                if f["id"] in known:
                    continue
                owner = (f.get("owners") or [{}])[0]
                email = owner.get("emailAddress") or "unknown@unknown"
                closer_id = store.ensure_closer(email, closer_name_from_owner(owner.get("displayName"), email))
                p = parse_filename(f["name"])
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
        store.run_end(run, added, 0, f"seen {seen}, new {added}, skipped {skipped}")
    except Exception as e:                                                         # noqa: BLE001
        store.run_end(run, added, 1, f"sync failed: {e}")
        raise
    return {"seen": seen, "new": added, "skipped": skipped}


# ---------------------------------------------------------------------- 2. transcribe (GPU)
def transcribe(store, drive: Drive | None = None, budget_min: float = 480, batch: int = 4, limit: int | None = None,
               transcriber: Transcriber | None = None) -> dict:
    drive = drive or Drive()
    rubric = rubric_for(store)
    tr = transcriber or Transcriber(rubric.get("glossary"))
    run = store.run_start("transcribe", HOST)
    t0, done, errors = time.time(), 0, 0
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
                    except Exception as e:                                         # noqa: BLE001
                        errors += 1
                        store.fail(c["id"], "transcribe", f"{type(e).__name__}: {e}", c["attempts"], MAX_ATTEMPTS["transcribe"], "queued")
                        print(f"[transcribe] FAILED {c['file_name']}: {e}", flush=True)
        store.run_end(run, done, errors, f"{(time.time() - t0) / 60:.1f} min")
    except Exception as e:                                                         # noqa: BLE001
        store.run_end(run, done, errors + 1, f"crashed: {e}")
        raise
    return {"transcribed": done, "errors": errors}


# ---------------------------------------------------------------------- 3. analyze (CPU + Claude Haiku)
def analyze(store, budget_min: float = 40, batch: int = 8, limit: int | None = None, analyzer: Analyzer | None = None) -> dict:
    rubric = rubric_for(store)
    az = analyzer or Analyzer(rubric)
    run = store.run_start("analyze", HOST)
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
        store.run_end(run, done, errors, f"{(time.time() - t0) / 60:.1f} min, rubric {rubric['version']}")
    except Exception as e:                                                         # noqa: BLE001
        store.run_end(run, done, errors + 1, f"crashed: {e}")
        raise
    return {"analysed": done, "errors": errors}


# ---------------------------------------------------------------------- 4. journeys
def journeys(store, limit: int = 100, builder: JourneyBuilder | None = None) -> dict:
    rubric = rubric_for(store)
    jb = builder or JourneyBuilder(rubric)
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
            done += 1
        except Exception as e:                                                     # noqa: BLE001
            errors += 1
            print(f"[journeys] FAILED lead {row['lead_id']}: {e}", flush=True)
    store.run_end(run, done, errors, "")
    return {"journeys": done, "errors": errors}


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
