# Closer Journey

Real-time dashboard for Burger Singh closer call recordings: every recording in Google Drive is transcribed with open-source Whisper, analysed by Claude Haiku against the rules you enter in **Train the model**, matched to the lead's stage in **Zoho CRM**, and rolled up into a **journey per lead** (all calls with the same phone number, in order). Concerns raised by prospects are tracked per call and analysed across all calls.

**New here? Follow `SETUP-GUIDE.md` (step by step, no coding). The rest of this file is reference.**

> **Update of 23 Dec — transcription moved from Kaggle to Groq.** Recordings are now transcribed through Groq's hosted Whisper (`ASR_ENGINE=groq`), which runs inside the GitHub Actions pipeline with no GPU. Kaggle is no longer used. Add a free Groq key as the `GROQ_API_KEY` GitHub secret; optionally set a `GROQ_MODEL` repository variable (`whisper-large-v3` default, or `whisper-large-v3-turbo` for the free tier). The Groq path paces itself under the free tier's 20 requests/minute and backs off on rate limits. The `kaggle/` folder and `KAGGLE_*` secrets are now unused and can be ignored or removed.

```
Google Drive (DriveSyncFiles)            GitHub Actions, every 30 min (free, CPU)
   *.m4a, owner = closer   ───────────►  1 sync     register new recordings, closer = Drive owner,
                                                    lead = phone number (or saved contact name)
                                         crm      Zoho CRM (read-only): lead stage by phone number
                                         3 analyze  Claude Haiku scores each transcript, flags breaches, lists the
                                                    prospect's concerns, then builds lead journeys + concern playbooks
                                         starts ─┐
                                                 ▼
                              Kaggle notebook, free GPU, started only when work is queued
                              2 transcribe   download → Whisper → transcript saved
                                                 │
                       all stages read/write     ▼
                         Supabase  (Postgres + Realtime + Auth)
                                                 │  live push to every open browser
                                                 ▼
                                 Netlify (static site, this repo's /site)
```
Netlify only serves the page. Whisper needs a GPU, so it runs on Kaggle; Netlify cannot run it.

## What you get
| Page | Purpose |
|---|---|
| Overview | KPIs, score trend, lead funnel, leads needing attention, live activity feed |
| Closers / closer page | Leaderboard, skill heatmap, strengths vs team average, their leads and flags |
| Leads / **Lead journey** | Per-lead stage, **Zoho stage card**, momentum, win chance, call timeline with gaps, **concerns raised and whether each was resolved**, commitments, what is known about the lead, next best action |
| Calls / call review | Transcript with evidence highlighting, **concerns raised in this call** (quote, closer's answer, a stronger answer), scorecard, guardrail breaches, coaching, re-analyse |
| Flags | Review queue: confirm or dismiss (kept across re-analysis) |
| Unresolved contacts | Recordings named after a saved contact: type the phone number once and history merges |
| Pipeline | Queue counts, errors with retry, worker run log |
| **Concerns** | Every worry prospects raise, ranked: how often, how often settled, how often left open on leads that died in Zoho, "hard to handle" tags, drop-out reasons, closer-by-topic heatmap. Each topic page has real examples, best handlers and an AI-drafted answer you can promote to an approved answer |
| **Train the model** | Add, edit, turn off or delete guardrails, rules (with weights), approved facts, approved answers, concern topics, lead details to capture, the Zoho status to funnel-step map, scoring settings, extra instructions and a glossary. Admin only; every change is logged. Shows how many calls were judged with older training and re-analyses only those |

Everyone signed in sees changes within about a second (Supabase Realtime); the header shows who is online.

## How recordings are understood
* **Closer** = the Google Drive *owner* of the file. Closers appear automatically on first sight.
* **Lead** = phone number from the file name (`Call 9876543210_261209_153012.m4a`, `+91…`, spaces and a leading 0 are normalised). Several recordings with the same number form one lead.
* **Name-only files** (`Call Sun Optics Shivam Lalit_…`) become a lead per closer + contact name, listed under *Unresolved contacts*. Enter the number once; the alias is remembered for future files. Optional: Zoho CRM auto-match (see step 7).
* `Unknown` / `Private number` recordings are never merged together.
* Files under 8 KB and non-audio files are skipped. Drive reports `.m4a` files as `video/mp4`/`3gpp`; that is handled.

## Setup (about 40 minutes)

### 1. Supabase
1. Create a project at supabase.com (free plan is enough to start).
2. SQL Editor → paste `supabase/schema.sql` → Run. Then run, with your own address:
   `insert into app_members (email, role) values ('you@burgersinghonline.com','admin');`
   Add every viewer the same way with role `viewer`.
3. Authentication → Users → add each person (or let them use the e-mail link). Anyone not in `app_members` sees nothing, even if signed in.
4. Settings → API: note the **Project URL**, **anon key** (goes to Netlify) and **service_role key** (worker only, never in the browser).

### 2. Google Drive access for the worker
Pick one:
* **Service account (preferred):** Google Cloud console → create a project → enable Drive API → create a service account + JSON key. Share the DriveSyncFiles folder with the service account's e-mail as *Viewer*.
* **Your own login:** create an OAuth client, authorise once with scope `drive.readonly`, keep the refresh token (`GOOGLE_OAUTH_CLIENT_ID/SECRET/REFRESH_TOKEN`). Use this if the service account cannot see the closers' files; it sees exactly what you see.

The folder id is already the default (`1woas_cWa8x7YYDHFzPx8oOox0jdfiPs4`). Sub-folders are walked automatically; set `DRIVE_FOLDER_IDS` to a comma-separated list for more folders (e.g. the older DriveSyncFiles folder `1nGVyMFl3IeCm0kRqtBWFm2zg66URzVlQ`).

### 3. GitHub
Push this folder to a GitHub repo. Add repository **secrets**: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_SERVICE_ACCOUNT_JSON` (paste the JSON) or the three `GOOGLE_OAUTH_*`, `KAGGLE_USERNAME`, `KAGGLE_KEY`. Optional: `DRIVE_FOLDER_IDS`, `ZOHO_*`. Optional variable `ANALYSIS_MODEL` (default `claude-haiku-5-5`).
The worker code holds no secrets, so the repo can be public (Kaggle then clones it without a token); keep it private if you prefer and put a token in `WORKER_REPO_URL`.

### 4. Kaggle (free GPU, 30 h/week quota)
1. Create a Kaggle account, verify the phone number (needed for GPU and Internet), Settings → API → create token → `KAGGLE_USERNAME` / `KAGGLE_KEY` secrets above.
2. Run the GitHub workflow once (Actions → closer-pipeline → Run workflow). It registers recordings, then pushes the notebook `closer-journey-transcriber`.
3. Open that notebook on Kaggle once: *Add-ons → Secrets*, attach `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `DRIVE_FOLDER_IDS`, `WORKER_REPO_URL` (`https://github.com/<you>/<repo>.git`) and the Google credential secret(s). Optional: `GITHUB_REPO` (`you/repo`) + `GITHUB_DISPATCH_TOKEN` (fine-grained token with Actions: write) so analysis starts the minute transcription ends instead of at the next 2-hour tick.
4. From then on nothing is manual: the schedule syncs Drive, starts Kaggle only when recordings are waiting, and a crashed or timed-out session simply leaves rows for the next run (stale locks are released after 45 min, three attempts per file, then the call shows under Pipeline → Errors with a Retry button).

*No GPU at all?* Set `ASR_ENGINE=groq` and a `GROQ_API_KEY` secret on the GitHub workflow and run `python -m closerqa transcribe` there; it uses Groq's hosted Whisper large-v3 free tier (check Groq's current per-day and file-size limits).

### 5. Netlify
New site from the repo. `netlify.toml` already sets build command `node scripts/build.js` and publish dir `site`. Add environment variables `SUPABASE_URL` and `SUPABASE_ANON_KEY`. Without them the site starts in **demo mode** with fictional data.

### 6. Your criteria: Train the model
Open **Train the model** in the dashboard (admin). The database starts with a **starter set** (7 guardrails, 6 rules, 17 concern topics, 6 lead details, 51 Zoho status mappings) so everything works on day one. Edit it to match how you sell: add guardrails, rules with weights, approved facts (fee and term accuracy is only checked against facts you list), approved answers to recurring concerns, and so on. No JSON editing. Scores are still computed in code from Haiku's per-check evidence, so the same judgement always gives the same number.

How versions work: the database computes a short hash of everything the AI uses. Each analysed call stores the hash it was judged with. After you change training the page shows how many calls are out of date, and **Re-analyse these calls** re-does only those. Changing the Zoho stage map does not change the hash and never needs re-analysis.
Power users can still bulk-load: `python -m closerqa rubric push my_rubric.json` converts a rubric file into Train items.

### 7. Zoho CRM (read-only)
Create a Self Client at api-console.zoho.in (scope `ZohoCRM.modules.READ`), exchange its code once for a refresh token (SETUP-GUIDE.md, Part 5), then set `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_REFRESH_TOKEN` as GitHub secrets (and the variables `ZOHO_ACCOUNTS_URL` / `ZOHO_API_URL` if you are not on the `.in` data centre). Two steps use it:
* `resolve`: links a saved contact name to a phone number only when exactly one Lead/Contact matches.
* `crm`: for every lead with a phone number, searches Zoho Leads by the last 10 digits (exact match after normalising, including converted leads), picks the most recently changed record when duplicates exist, and stores Lead_Status, Stage, drop-out reason, token amount, fee received, owner and time. The status is turned into a funnel step (meeting set, meeting successful, negotiation, token received, won, parked, dead, ...) by the **Zoho stages** map in Train; unknown values show as "Unmapped status" until you map them. Open leads re-sync every 6 hours, closed ones every 48. Nothing is ever written to Zoho.

## Which recordings are processed

Only calls from the last `BACKFILL_DAYS` days (default 7; judged from the date in the file name, else the Drive upload time) are registered. `BACKFILL_DAYS=0` means no limit; `SYNC_FROM=2026-12-03` sets an exact start date. Both are GitHub repository variables. Older files are never downloaded or transcribed. New recordings are polled every 30 minutes in the day and hourly overnight; the GPU only starts when something is waiting. True instant triggering would need Drive push notifications, which is not built.


## Follow-ups, persona and the daily e-mail

Each active lead gets one **follow-up** (date, action, reason), worked out by the journey step from the latest call and the Zoho notes; dateless cases default to `BACKFILL`-style `default_days` (2) after the last contact. A no-LLM refresh marks each follow-up overdue/done and removes it once the lead closes. The **Follow-ups** page lets a member mark done / not needed / reschedule (RPC `set_follow_up`).

Every lead journey also carries a **temperature** (hot/warm/cold), a win estimate and a **persona** (profession, employment, interests, Zoho profile) for look-alike targeting. Hot-lead rules are trainable (`persona_rule` items in Train -> Lead scoring).

The optional **daily e-mail** (`closerqa email`, and automatically in `analyze`/`all` at the send hour) goes to each closer and the managers through the company Google Workspace over SMTP (`GMAIL_USER` + `GMAIL_APP_PASSWORD`). Recipients and on/off live in `app_config` (Train -> Email), never in code.

The robot reads Zoho **notes** (needs `ZohoCRM.modules.notes.READ` in the token) and copies persona fields (occupation, budget, age, city, funds) onto each lead.

## Transcription model
Default: `Oriserve/Whisper-Hindi2Hinglish-Apex` (a Whisper large-v3 fine-tune for code-mixed Hindi-English phone speech) with `ASR_LANGUAGE=hi`. If it fails to load, the worker falls back to faster-whisper `large-v3`. Switch with `ASR_ENGINE` / `ASR_MODEL`, e.g. `faster-whisper` + `large-v3-turbo`. Recordings are single-channel phone-recorder files, so speakers are not separated by audio; Claude labels closer vs prospect from context. **Run a 20-call comparison of two models on your own recordings before trusting any WER claims.**

## Cost
GitHub Actions, Supabase, Netlify and Kaggle free tiers cover this volume. Only Claude Haiku costs money: one analysis per call (about 5k tokens in, 2k out now that concerns are extracted; the rubric is prompt-cached), one journey call per lead with 2+ calls, and one small playbook call per concern topic when enough new cases have arrived. At the Haiku 5.5 rates I checked this is roughly a tenth of a cent per call; confirm on Anthropic's pricing page. Supabase free projects pause after a week of inactivity; the 2-hourly sync keeps yours active.

## Local development
```
cd worker && pip install -r requirements.txt pytest "psycopg[binary]" && cp .env.example .env
python -m closerqa sync | transcribe | analyze | journeys | resolve | crm | insights | pending | all
python -m closerqa rubric push my_rubric.json   # optional bulk import into Train
python -m pytest tests            # 21 tests; needs a local Postgres, see tests/test_pipeline.py (TEST_PG_DSN)
node scripts/build.js && cd site && python -m http.server   # dashboard in demo mode
python3 scripts/guide_to_html.py                            # SETUP-GUIDE.html with tick-boxes
```

## What has and has not been tested
Tested here: the SQL schema and its functions on real PostgreSQL 16 (lead merging, queue claiming with skip-locked, re-analysis, access rules, the admin-only Train functions, training versioning and stale detection, Zoho stage mapping and remapping); the whole worker pipeline against that database with fake Drive, Whisper, Claude and Zoho clients (21 tests); file-name parsing; scoring maths; the dashboard in a real browser on demo data, including adding a guardrail, validation errors, Zoho stage mapping, promoting an AI draft to an approved answer, filters, and dark mode.
**Not** exercised against live services (no credentials here): Drive API calls, Supabase's REST/Realtime/Auth layer, real Whisper models on a GPU, real Haiku responses, the live Zoho API (the search endpoint and field names were checked against your CRM's metadata, and the data centre is assumed to be `.in`), Kaggle push/secrets behaviour and the GitHub workflow. Expect to fix small things during the first end-to-end run; start with `python -m closerqa sync` and `pending` locally, then one Kaggle run, then the schedule.
