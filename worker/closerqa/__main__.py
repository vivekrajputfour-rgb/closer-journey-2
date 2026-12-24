"""python -m closerqa <command>

  sync                    list the Drive folder(s), register new recordings (CPU, seconds)
  transcribe              download + Whisper new recordings (GPU)
  analyze                 Claude Haiku analysis of transcribed (or re-queued) calls (CPU)
  journeys                rebuild lead journeys whose calls changed (CPU)
  resolve                 try to match saved-contact-name leads to phone numbers through Zoho CRM
  crm                     look every lead's phone number up in Zoho CRM and copy its stage (read-only)
  insights                write / refresh the concern playbooks (needs enough analysed calls)
  pending                 print queue counts as JSON (used by the scheduler to decide whether to start the GPU)
  all                     sync -> transcribe -> resolve -> crm -> analyze -> journeys -> insights in one process
  rubric push FILE        load an old-style rubric JSON into Dashboard -> Train (rules, guardrails, facts ...)
"""
from __future__ import annotations

import argparse
import json
import sys

from .config import load_dotenv, load_rubric_file


def main(argv=None) -> int:
    load_dotenv()
    ap = argparse.ArgumentParser(prog="closerqa")
    ap.add_argument("command", choices=["sync", "transcribe", "analyze", "drain", "journeys", "resolve", "crm", "insights", "followups", "email", "pending", "all", "rubric"])
    ap.add_argument("arg", nargs="?", help="rubric: 'push'")
    ap.add_argument("file", nargs="?")
    ap.add_argument("--budget-min", type=float, default=None, help="stop starting new work after this many minutes")
    ap.add_argument("--limit", type=int, default=None)
    args = ap.parse_args(argv)

    from .store import open_store
    store = open_store()
    out = {}
    if args.command == "rubric":
        if args.arg != "push":
            ap.error("usage: rubric push [FILE]")
        from .training import items_from_rubric
        rubric = load_rubric_file(args.file)
        out = {"imported_items": store.import_items(items_from_rubric(rubric))}
    elif args.command == "pending":
        c = store.counts()
        out = {**c, "to_transcribe": c.get("queued", 0) + c.get("transcribing", 0),
               "to_analyze": c.get("transcribed", 0) + c.get("analyzing", 0)}
    else:
        from . import pipeline
        if args.command in ("sync", "all"):
            out["sync"] = pipeline.sync(store)
        if args.command in ("transcribe", "all"):
            out["transcribe"] = pipeline.transcribe(store, budget_min=args.budget_min or 480, limit=args.limit)
        if args.command in ("resolve", "all"):
            from .crm import resolve_unresolved
            out["resolved"] = resolve_unresolved(store)
        if args.command in ("crm", "all"):
            from .crm import sync_crm
            out["crm"] = sync_crm(store)
        if args.command == "drain":
            # transcribe + analyse interleaved (one process), then the roll-ups. Used by the GitHub pipeline.
            out["drain"] = pipeline.transcribe_and_analyze(store, budget_min=args.budget_min or 280)
        if args.command in ("analyze", "all"):
            out["analyze"] = pipeline.analyze(store, budget_min=args.budget_min or 40, limit=args.limit)
        if args.command in ("journeys", "analyze", "drain", "all"):
            out["journeys"] = pipeline.journeys(store)
        if args.command in ("insights", "analyze", "drain", "all"):
            out["insights"] = pipeline.insights(store)
        if args.command in ("followups", "journeys", "analyze", "drain", "crm", "all"):
            out["followups"] = pipeline.followups(store)
        if args.command in ("email", "analyze", "drain", "all"):
            # 'email' forces a send now (for testing); the scheduled 'analyze' run only sends in the
            # morning window, once per day, and only when the daily e-mail is enabled in Train -> Email.
            from .emailer import run_daily
            out["email"] = run_daily(store, force=(args.command == "email"))
    print(json.dumps(out, default=str))
    return 0


if __name__ == "__main__":
    sys.exit(main())
