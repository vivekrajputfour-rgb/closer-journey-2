-- ============================================================================
-- RESET THE PIPELINE DATA — start fresh (e.g. after switching the Drive source
-- to AutoSync so long recordings are included).
--
-- WIPES: every recording, transcript, analysis, flag, concern, lead, journey,
--        follow-up, name->phone alias, closer and worker-run log.
-- KEEPS: your training (rules, facts, guardrails, lead-scoring rules), the
--        rubric, dashboard logins (app_members) and settings (app_config).
--
-- This is IRREVERSIBLE. Run it in Supabase -> SQL Editor only when you intend
-- to rebuild everything from scratch from the new Drive folders.
-- ============================================================================

truncate
  call_transcripts,
  call_analyses,
  call_concerns,
  flags,
  concern_insights,
  lead_journeys,
  follow_ups,
  contact_aliases,
  leads,
  calls,
  closers,
  worker_runs
restart identity cascade;
