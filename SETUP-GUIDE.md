# Closer Journey: setup guide, from zero to a live dashboard

> **Update of 23 Dec — transcription now runs on Groq, not Kaggle.** The free Kaggle GPU was unreliable (jobs sat queued for hours), so recordings are now transcribed through Groq's hosted Whisper, which runs inside the normal GitHub pipeline — no GPU, no Kaggle, no waiting. **What changed for setup:** you no longer need the Kaggle account, the Kaggle secrets, or the `start-gpu` step. Instead, get a free API key at **console.groq.com**, and add it to GitHub as a secret named **`GROQ_API_KEY`**. Everything else below is the same; wherever the old steps mention Kaggle, you can skip it. (Optional: to stay strictly on Groq's free tier, add a GitHub repository *variable* `GROQ_MODEL` = `whisper-large-v3-turbo`; the default `whisper-large-v3` is a little sharper on Hindi.)

Follow the parts in order. Do one step, tick the box, go to the next. Nothing here needs coding. Total time: about 90 minutes the first time, most of it waiting for pages to load.

**What you are building**

```
Your closers' Google Drive recordings
        |  every 30 minutes (day), hourly (night)
        v
GitHub (the robot that runs the steps)  -->  Kaggle (free GPU turns audio into text)
        |                                          |
        |  Claude Haiku reads each call            |
        |  Zoho CRM tells us each lead's stage     |
        v                                          v
                  Supabase (the database)
                          |
                          v
          Netlify (your live dashboard website)
```

**Seven accounts you will use.** If you already have one, just sign in.

| Account | What it is for | Cost |
|---|---|---|
| Google (Drive and Cloud) | The recordings | Free |
| GitHub | Holds the code and runs it on a timer | Free |
| Supabase | The database and live updates | Free |
| Netlify | The dashboard website | Free |
| Kaggle | A free GPU for transcription | Free |
| Anthropic | Claude Haiku reads the calls | Pay as you go, about a tenth of a cent per call |
| Zoho CRM | You already have it | Already paid |

---

## Part 0. Make a notes file for secrets

You will collect about a dozen codes during setup. Keep them in one place.

- [ ] Open a blank Notes app or text file on your computer. Name it `closer-journey-secrets`. Never share it and never put it in the zip or GitHub.
- [ ] Copy this list into it. You will fill in each line as you go.

```
SUPABASE_URL =
SUPABASE_ANON_KEY (the "publishable" key) =
SUPABASE_SERVICE_ROLE_KEY (the "secret" key) =
ANTHROPIC_API_KEY =
GOOGLE credentials (Part 3) =
KAGGLE_USERNAME =
KAGGLE_KEY =
ZOHO_CLIENT_ID =
ZOHO_CLIENT_SECRET =
ZOHO_REFRESH_TOKEN =
GitHub repo address =
```

---

## Part 1. Put the files on GitHub

You downloaded `closer-journey.zip`. GitHub is where the robot will read it from.

- [ ] Unzip the file. You get a folder called `closer-journey`.
- [ ] Go to **github.com** and sign in (or create a free account).
- [ ] Click the **+** at the top right, then **New repository**.
- [ ] Name it `closer-journey`. Choose **Private**. Do not tick any boxes about README or .gitignore. Click **Create repository**.
- [ ] Install **GitHub Desktop** from desktop.github.com and sign in with the same GitHub account.
- [ ] In GitHub Desktop choose **File, Add local repository**, pick the unzipped `closer-journey` folder. If it says "this directory does not appear to be a Git repository", click **create a repository**, keep the defaults and click **Create repository**.
- [ ] Type `first version` in the summary box at the bottom left and click **Commit to main**.
- [ ] Click **Publish repository** at the top. Choose the repository you made (or tick **Keep this code private** and keep the same name). Click **Publish**.
- [ ] In your browser open your repository page. Click the folder `.github`, then `workflows`. You must see a file called `pipeline.yml`.

> If you do not see `.github`, the hidden folder was left out. In the unzipped folder turn on hidden files (Mac: press Cmd+Shift+. in Finder; Windows: View, Show, Hidden items), then commit again in GitHub Desktop.

- [ ] Copy your repository address, for example `https://github.com/YOURNAME/closer-journey.git`, into your notes as `GitHub repo address`.

---

## Part 2. Supabase (the database)

- [ ] Go to **supabase.com**, click **Start your project**, sign in.
- [ ] Click **New project**. Name: `closer-journey`. Pick a strong database password and save it in your notes. Region: **Mumbai (ap-south-1)** if shown, otherwise the closest. Click **Create new project**. Wait about two minutes.
- [ ] In the left menu click **SQL Editor**, then **New query**.
- [ ] On your computer open the file `supabase/schema.sql` from the unzipped folder in any text editor. Select everything (Ctrl+A or Cmd+A), copy it.
- [ ] Paste it into the Supabase query box and click **Run**.
- [ ] You should see **Success. No rows returned**. A red error means something was cut off while copying. Clear the box and paste again.

**Check that your starter training was created**

- [ ] Click **New query**, paste this, click **Run**:

```sql
select kind, count(*) from training_items group by kind order by kind;
```

- [ ] You should see rows such as `concern_topic 17`, `crm_map 51`, `guardrail 7`, `rule 6`. These are the starter guardrails, rules, concern topics and the Zoho stage map that you will edit later from the dashboard.

**Make yourself the admin**

- [ ] In the left menu click **Authentication**, then **Users**, then **Add user**, then **Create new user**. Type your work email and a password. Tick **Auto Confirm User**. Click **Create user**.
- [ ] Go back to **SQL Editor**, new query. Paste this, **change the email to yours**, and click **Run**:

```sql
insert into app_members (email, role) values ('YOUR_EMAIL_HERE', 'admin')
on conflict (email) do update set role = 'admin';
```

Later, give a colleague view-only access the same way: create their user, then run the same line with `'viewer'` instead of `'admin'`. People who are not in this list see nothing, even if they sign in.

**Copy three values into your notes**

- [ ] Click the **Project Settings** gear (bottom left), then **API Keys**.
- [ ] Copy the **Project URL** (looks like `https://abcdxyz.supabase.co`). It may be on the **Data API** page or the project home page. Save it as `SUPABASE_URL`.
- [ ] Copy the **Publishable key** (starts with `sb_publishable_`). Save it as `SUPABASE_ANON_KEY`. This one is safe to show in the dashboard.
- [ ] Copy the **Secret key** (starts with `sb_secret_`; click **Reveal** or **Create new API key** if none exists). Save it as `SUPABASE_SERVICE_ROLE_KEY`. **This one is private. It never goes in Netlify.**

> If your project shows older "anon" and "service_role" keys instead, use those. The anon key goes in the first place and the service_role key in the second.

---

## Part 3. Google Drive access for the robot

The robot needs permission to read the recordings folder. Choose **Option A**. If Google blocks you at step A3 with a message about policy, use **Option B**.

### Option A: a robot account (service account)

- [ ] Go to **console.cloud.google.com** and sign in with your work Google account.
- [ ] At the top click the project picker, then **New project**. Name it `closer-journey`. Click **Create**, then select it.
- [ ] In the search bar at the top type `Google Drive API`, open it, click **Enable**.
- [ ] A3. Search for `Service accounts`, open it, click **Create service account**. Name: `closer-journey-robot`. Click **Create and continue**, then **Done**.
- [ ] Click the new service account, open the **Keys** tab, click **Add key**, **Create new key**, choose **JSON**, click **Create**. A file downloads. Open it in a text editor, select everything, and save it in your notes as `GOOGLE_SERVICE_ACCOUNT_JSON`.
- [ ] Copy the service account's email (looks like `closer-journey-robot@closer-journey.iam.gserviceaccount.com`).
- [ ] Open Google Drive, find the folder `DriveSyncFiles`, right-click, **Share**, paste that email, set **Viewer**, untick **Notify**, click **Share**. If your folder is nested, share the one whose link ends with `1woas_cWa8x7YYDHFzPx8oOox0jdfiPs4`.

### Option B: use your own login (only if Option A was blocked)

You will make one-time permission for the robot to read Drive as you.

- [ ] In Google Cloud (same project) open **APIs and services**, **OAuth consent screen**. If asked, click **Get started**. App name: `closer-journey`. Support email: yours. Audience: choose **Internal** if available, otherwise **External**. Finish and **Create**.
- [ ] If you had to choose **External**, open **Audience** and click **Publish app**, then **Confirm**. This stops the permission from expiring after 7 days.
- [ ] Open **Clients**, click **Create client**. Type: **Web application**. Name: `closer-journey`. Under **Authorized redirect URIs** click **Add URI** and paste `https://developers.google.com/oauthplayground`. Click **Create**. Copy the **Client ID** and **Client secret** into your notes as `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`.
- [ ] Open **developers.google.com/oauthplayground**. Click the gear at the top right, tick **Use your own OAuth credentials**, paste the Client ID and secret, close the gear panel.
- [ ] In the box on the left type `https://www.googleapis.com/auth/drive.readonly` and click **Authorize APIs**. Sign in, click **Continue** through any "unverified app" warning, and allow access.
- [ ] Click **Exchange authorization code for tokens**. Copy the **Refresh token** into your notes as `GOOGLE_OAUTH_REFRESH_TOKEN`.

---

## Part 4. Anthropic (Claude Haiku)

- [ ] Go to **console.anthropic.com** and sign in or sign up.
- [ ] Open **Settings, Billing** and add a card and a small amount of credit, for example $10. This is plenty to start.
- [ ] Open **API keys**, click **Create key**, name it `closer-journey`, copy the key (starts with `sk-ant-`). Save it as `ANTHROPIC_API_KEY`. It is shown only once.

---

## Part 5. Zoho CRM (so each lead gets its stage)

The robot only **reads** from Zoho. It never changes anything in your CRM.

**Find your Zoho region.** Look at the web address you use for Zoho CRM.

| Address looks like | Region | Accounts address | API address |
|---|---|---|---|
| `crm.zoho.in` | India | `https://accounts.zoho.in` | `https://www.zohoapis.in` |
| `crm.zoho.com` | US | `https://accounts.zoho.com` | `https://www.zohoapis.com` |
| `crm.zoho.eu` | Europe | `https://accounts.zoho.eu` | `https://www.zohoapis.eu` |

India is the default. If yours is different, you will add two settings in Part 6.

- [ ] Go to **api-console.zoho.in** (use `.com` or `.eu` for your region). Sign in with your Zoho account.
- [ ] Click **Add Client** (or **Get Started**), choose **Self Client**, click **Create**, then **OK**.
- [ ] Open the **Client Secret** tab. Copy **Client ID** and **Client Secret** into your notes as `ZOHO_CLIENT_ID` and `ZOHO_CLIENT_SECRET`.
- [ ] Open the **Generate Code** tab. Scope: `ZohoCRM.modules.READ`. Time duration: **10 minutes**. Description: `closer journey`. Click **Create**, pick your Zoho CRM organisation if asked, and copy the **code** that appears. **It works only for 10 minutes, so do the next step right away.**
- [ ] Open a terminal (Mac: Terminal app. Windows: PowerShell). Paste the command below after replacing the three capital-letter words with your values. Use `accounts.zoho.com` or `.eu` if that is your region.

```
curl -X POST "https://accounts.zoho.in/oauth/v2/token" -d "grant_type=authorization_code" -d "client_id=YOUR_CLIENT_ID" -d "client_secret=YOUR_CLIENT_SECRET" -d "code=THE_CODE_YOU_COPIED"
```

- [ ] The answer contains `"refresh_token":"1000.xxxx..."`. Copy that value into your notes as `ZOHO_REFRESH_TOKEN`. Ignore the `access_token`, it expires in an hour.
- [ ] If the answer says `invalid_code`, the code expired. Go back to **Generate Code**, make a new one, and repeat the command.

---

## Part 6. Give the robot its keys (GitHub secrets)

- [ ] Open your repository on github.com. Click **Settings**, then on the left **Secrets and variables**, then **Actions**.
- [ ] Click **New repository secret** and add each row below. Name on the left, value from your notes on the right. Add only the Google rows that match what you did in Part 3.

| Secret name | Value |
|---|---|
| `SUPABASE_URL` | the Project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | the **secret** key (`sb_secret_...`) |
| `ANTHROPIC_API_KEY` | your `sk-ant-` key |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | the whole JSON file text (Option A) |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REFRESH_TOKEN` | the three values (Option B) |
| `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_REFRESH_TOKEN` | the three Zoho values |
| `KAGGLE_USERNAME`, `KAGGLE_KEY` | added in Part 7 |

- [ ] Only if your Zoho is **not** the India region: click the **Variables** tab (next to Secrets), **New repository variable**, and add `ZOHO_ACCOUNTS_URL` and `ZOHO_API_URL` with the two addresses from the table in Part 5.

---

## Part 7. Kaggle (the free GPU)

- [ ] Go to **kaggle.com**, sign up, and verify your phone number when asked. Without this the GPU and internet switches stay locked.
- [ ] Click your profile picture, **Settings**. Scroll to the **API** section. Find **Legacy API Credentials** and click **Create Legacy API Key** (older screens say **Create New Token**). A file `kaggle.json` downloads. Open it in a text editor. It has your `username` and `key`.
- [ ] Add two more GitHub secrets (same screen as Part 6): `KAGGLE_USERNAME` = the username, `KAGGLE_KEY` = the key.
- [ ] Back in your repository click **Actions** (top menu). If asked, click **I understand my workflows, enable them**. In the left list click **closer-pipeline**, click **Run workflow**, then the green **Run workflow** button.
- [ ] Wait about two minutes. Click the run that appears. The first job `cpu-stages` should turn green. This step registers every recording from Drive. It can take longer the first time because it reads the whole folder.
- [ ] The second job `start-gpu` should also turn green. It pushes a private notebook to your Kaggle account.

**If `cpu-stages` is red:** click it, open the red step, read the last lines. Most common causes: a secret pasted with a space at the end, the Drive folder not shared with the service account, or a wrong Supabase key. Fix the secret and press **Re-run all jobs**.

**Connect the notebook to your keys (one time only)**

- [ ] On kaggle.com click **Code**, then **Your Work**. Open the notebook `closer-journey-transcriber`.
- [ ] Click **Add-ons**, then **Secrets**. Add these secrets, one at a time, and make sure each one is switched **on** (attached) for this notebook:

| Kaggle secret | Value |
|---|---|
| `SUPABASE_URL` | same as GitHub |
| `SUPABASE_SERVICE_ROLE_KEY` | same as GitHub |
| `WORKER_REPO_URL` | your GitHub repo address (ends in `.git`) |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | same as GitHub (or the three `GOOGLE_OAUTH_...` values) |

- [ ] **Private GitHub repo:** Kaggle cannot download a private repo without permission. Do one of these: make the repo public (the code holds no secrets), or create a GitHub token (GitHub, Settings, Developer settings, Personal access tokens, Fine-grained tokens, only this repo, permission **Contents: Read**) and set `WORKER_REPO_URL` to `https://YOUR_TOKEN@github.com/YOURNAME/closer-journey.git`.
- [ ] In the right panel check **Accelerator** says a GPU (for example **GPU T4 x2**) and **Internet** says **On**. Click **Save Version**, **Save & Run All (Commit)**, then **Save**.
- [ ] Watch the **Logs**. You should see the recordings being downloaded and transcribed one by one, and at the end a line saying `transcribe stage finished`. The first run downloads the Whisper model, so allow 15 to 30 minutes.

**Make the analysis start sooner (optional)**

Without this, analysis starts at the next scheduled run (within 30 to 60 minutes) after transcription ends. With it, it starts immediately.

- [ ] On GitHub create a fine-grained token: **Settings, Developer settings, Personal access tokens, Fine-grained tokens, Generate new token**. Only this repo. Permission **Actions: Read and write**.
- [ ] In the Kaggle notebook secrets add `GITHUB_REPO` = `YOURNAME/closer-journey` and `GITHUB_DISPATCH_TOKEN` = that token.

**Only the last 7 days (already built in)**

By default the robot registers only recordings of calls made in the **last 7 days**, judged from the date in each file name. Older recordings are ignored: not downloaded, not transcribed, no cost. From then on every new recording is picked up automatically within 30 to 60 minutes of landing in Drive (see "How it runs from now on").

- [ ] If you already ran the pipeline before this setting existed, the older recordings are already waiting in the database. Clean them up once: in Supabase open **SQL Editor, New query**, paste this, click **Run**:

```sql
delete from calls
 where status in ('queued', 'skipped', 'error')
   and coalesce(called_at, created_at) < now() - interval '7 days';
delete from leads l where not exists (select 1 from calls c where c.lead_id = l.id);
delete from closers k where not exists (select 1 from calls c where c.closer_id = k.id);
```

- [ ] Later, to look further back: on GitHub open **Settings, Secrets and variables, Actions, Variables tab, New repository variable**. Name `BACKFILL_DAYS`, value `30` (or `0` for everything). The next run registers the older recordings too. To start from an exact date instead, add a variable `SYNC_FROM` with a value such as `2026-12-03`.

---

## Part 8. Netlify (the dashboard website)

- [ ] Go to **netlify.com** and sign up with your GitHub account.
- [ ] Click **Add new site**, **Import an existing project**, **GitHub**. Allow access and choose `closer-journey`.
- [ ] The build settings fill in by themselves (build command `node scripts/build.js`, publish folder `site`). Do not change them.
- [ ] Click **Add environment variables** (or after creating the site go to **Site configuration, Environment variables**). Add exactly two:

| Name | Value |
|---|---|
| `SUPABASE_URL` | the Project URL |
| `SUPABASE_ANON_KEY` | the **publishable** key (`sb_publishable_...`). **Not** the secret key. |

- [ ] Click **Deploy**. After a minute you get a web address like `https://something.netlify.app`. Open it.
- [ ] You should see a **Sign in** box, not a yellow "DEMO DATA" badge. If you see demo data, the two variables are missing or misspelled: fix them, then **Deploys, Trigger deploy, Clear cache and deploy site**.
- [ ] Sign in with the email and password from Part 2.
- [ ] Optional: **Site configuration, Change site name** to something memorable such as `burgersingh-closers`.

---

## Part 9. First look and first training

- [ ] Open the **Pipeline** page. You should see counts of recordings and a log of worker runs. While Kaggle is working, **Transcribed** climbs and then **Done** climbs. Nothing for you to click.
- [ ] After the first calls are analysed, open **Overview**. Cards fill up and the **Live activity** list moves by itself.
- [ ] Open **Leads**. Click any lead. You should see the **Zoho CRM** card with the stage, and **Concerns raised** with each concern and whether it was resolved.
- [ ] If the Zoho card says "not found", the phone number is not in Zoho. If it says **Unmapped status**, go to **Train the model, Zoho stages** and choose a funnel step for that value.

**Train the model (the part you asked for)**

Open **Train the model**. Everything the AI uses to judge calls lives here. No JSON.

| Tab | What you add | Example |
|---|---|---|
| Guardrails | Things a closer must never say or do | "Promises exclusive territory" (Major) |
| Rules | What a good call does, with a weight | "Asks about the prospect's own budget", weight 15 |
| Facts | Approved statements the closer may make | "The franchise agreement is for 5 years." |
| Approved answers | The right reply to a recurring concern | Your best answer to "Royalty is too high" |
| Concern topics | The kinds of worries prospects raise | "Worried about licences" |
| Lead details | What the closer should find out | "Preferred city", required |
| Zoho stages | Which Zoho status counts as which funnel step | "Token Amount Received" counts as Token received |

- [ ] Open **Guardrails** and read the 7 starter guardrails. **Edit** any that do not match how you work. Click **Add guardrail** to add your own.
- [ ] Open **Facts** and add every approved number and term: fees, royalty, agreement length, support included. The AI only checks fee and term accuracy against facts you add.
- [ ] Open **Zoho stages** and check the list. Move any status to the right funnel step using the dropdown beside it. This takes effect for every lead right away and costs nothing.
- [ ] After changing guardrails, rules, facts or answers, a yellow bar says how many calls were judged with older training. Click **Re-analyse these calls** when you are ready. Only those calls are re-done, not everything.

**How to use the Concerns page**

- [ ] Open **Concerns**. The table lists each worry from most to least frequent, with a coloured bar for how often it was resolved, resolved partly, not resolved, or not addressed.
- [ ] Look for the red **Hard to handle** tag and the column **Dead in Zoho if still open**. These are the worries that, when left open, are followed by dead leads in Zoho. Build your pitch answers for these first.
- [ ] Click a topic. You see real examples of what worked and what did not, who handles it best, and an **AI playbook draft**. Click **Use as the approved answer** to copy the draft into Train, or **Edit** to write your own. From then on the AI checks every call against it.
- [ ] Open **Calls**, then any call. At the top right is **Concerns raised by the prospect**, with the quote, the closer's answer and a stronger answer.

---

## Update of 11 Dec: more closers, lead source, weekly reports

**A. Put the new files on GitHub**

- [ ] Unzip the new `closer-journey.zip`. Copy everything over your local `closer-journey` folder (replace files when asked). In GitHub Desktop write `lead source and reports` in the summary box, click **Commit to main**, then **Push origin**. Netlify redeploys the dashboard by itself within a minute or two.

**B. Add the other closers' recordings**

The robot, not you, must be able to open each closer's folder. Your own view access does not count. The robot only reads the folders listed in the `DRIVE_FOLDER_IDS` secret, and today that holds only one folder (Rishabh's). Do this for **each** other closer:

- [ ] Ask the closer (the owner of the folder) to open Google Drive, right-click their recordings folder, click **Share**, paste the robot's email (the service account email from Part 3, it looks like `closer-journey-robot@...iam.gserviceaccount.com`), set **Viewer**, untick **Notify**, click **Share**.
- [ ] Open the folder in Drive and copy the ID: it is the last part of the address, after `/folders/`.
- [ ] On GitHub open **Settings, Secrets and variables, Actions**, click the pencil beside `DRIVE_FOLDER_IDS` and put all folder IDs in one line, separated by commas, with no spaces: `FIRSTID,SECONDID,THIRDID`.
- [ ] Do the same in the Kaggle notebook: **Add-ons, Secrets**, edit `DRIVE_FOLDER_IDS` to the same line (and make sure it is attached to the notebook).
- [ ] Start a run: **Actions, closer-pipeline, Run workflow** (leave skip_gpu **unticked**). In the `cpu-stages` log the sync line shows more recordings seen. The closer's name comes from who owns the recording file in Drive, so each new closer appears by themselves.
- Only the last 7 days of each closer's recordings are registered (see Part 7).

**C. Lead source (Franchise Lead Source from Zoho)**

- [ ] In Supabase open **SQL Editor, New query**, paste everything below, click **Run**. It is safe to run twice.

```sql
-- 11 Dec 2026: add the Zoho "Franchise Lead Source" to every lead. Safe to run more than once.
alter table leads add column if not exists lead_source text;
create index if not exists leads_source_idx on leads (lead_source);

create or replace function public.apply_crm_result(p_lead uuid, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p ->> 'found' = 'true' then
    update leads set
      zoho_id = p ->> 'id', crm_status = p ->> 'status', crm_stage = p ->> 'stage',
      crm_bucket = public.crm_bucket_of(p ->> 'status', p ->> 'stage'),
      crm_drop_reason = nullif(p ->> 'drop_reason', ''), crm_owner = p ->> 'owner', crm_closer = p ->> 'closer',
      crm_token_amount = nullif(p ->> 'token_amount', '')::numeric, crm_fee_received = p ->> 'fee_received',
      crm_status_at = nullif(p ->> 'status_at', '')::timestamptz, crm_matches = coalesce((p ->> 'matches')::int, 1),
      lead_source = nullif(nullif(btrim(p ->> 'source'), ''), '-None-'),
      crm_synced_at = now(), crm_error = null
     where id = p_lead;
  else
    update leads set crm_status = null, crm_stage = null, crm_bucket = 'not_in_crm', crm_drop_reason = null,
           crm_matches = 0, crm_synced_at = now(), crm_error = nullif(p ->> 'error', '')
     where id = p_lead;
  end if;
end $$;

-- make the robot re-read every lead that is in Zoho once, so the source is filled in for existing leads
update leads set crm_synced_at = null where phone is not null and zoho_id is not null;
```

- [ ] After the next pipeline runs, the **Leads** page has a **Source** column and an **Any lead source** filter, the lead page shows the source in the Zoho card, and the new **Lead sources** page compares every source: how many leads, average call score, how many reached a meeting, how many paid a token or won, how many died and the main drop-out reasons. Existing leads fill in over one or two runs.

**D. Weekly reports**

- [ ] Open **Weekly reports** in the left menu. Choose the week (last full week is the default) and a closer, or **All closers** for a team summary page plus a two-page report for each closer.
- [ ] Each closer report has two A4 pages. Page 1: calls, average score against the week before, pass rate, flags, concerns resolved, score by day, strongest and lowest-scoring areas, what went well, what needs work, and a table of the week's calls. Page 2: one call to learn from and one call to review together, each with the closer's real words from the call, guardrail flags, concerns left open with a stronger answer, and a three-point coaching plan for next week.
- [ ] Click **Download PDF**. In the print window choose **Save as PDF**, paper size **A4**, margins **None**, and tick **Background graphics**.

---

## Update of 16 Dec: follow-ups, lead persona, and the daily e-mail

This update adds a **Follow-ups** page, a **Lead persona** page (hot/warm/cold leads and a look-alike profile for Meta ads), and an optional **daily morning e-mail** to each closer and the managers. It also reads the **notes** your team writes on each Zoho lead.

**A. Put the new files on GitHub**

- [ ] Unzip the new `closer-journey.zip` over your local `closer-journey` folder (replace when asked). In GitHub Desktop write `follow-ups, persona, email`, **Commit to main**, then **Push origin**. Netlify redeploys on its own.

**B. Let the robot read Zoho notes (regenerate the Zoho token once)**

Notes are a separate permission in Zoho, so the token you made earlier cannot read them. Make a new one with the notes scope added. It stays read-only.

- [ ] Go to **api-console.zoho.in** (or `.com` / `.eu`), open your **Self Client**, then the **Generate Code** tab.
- [ ] In **Scope** paste exactly this (two scopes, comma separated, no spaces):

```
ZohoCRM.modules.READ,ZohoCRM.modules.notes.READ
```

- [ ] Time duration **10 minutes**, description `closer journey notes`, click **Create**, pick your org, copy the code.
- [ ] Within 10 minutes run the same `curl` command from Part 5 (same Client ID and Secret, the new code). Copy the new `refresh_token`.
- [ ] On GitHub open **Settings, Secrets and variables, Actions**, edit `ZOHO_REFRESH_TOKEN` and paste the new token. The old one keeps working until you save, so nothing breaks in between.
- [ ] If notes still do not appear, the Pipeline page CRM run will say `notes scope missing` — redo this step. The rest of the system works regardless.

**C. Run the database update in Supabase**

- [ ] In Supabase open **SQL Editor, New query**, paste everything below, click **Run**. It is safe to run more than once.

```sql
-- =====================================================================================
-- 16 Dec 2026 — Follow-ups, Lead Persona (temperature + lookalike), Zoho notes, daily email settings.
-- Safe to run more than once. Paste the whole block into Supabase → SQL Editor → Run.
-- =====================================================================================

-- ---- Zoho notes + persona fields copied onto each lead (read-only from Zoho) -------------------
alter table leads add column if not exists crm_notes        jsonb;        -- [{content, by, by_email, at, title}] newest first
alter table leads add column if not exists crm_last_note_at timestamptz;  -- time of the most recent note in Zoho
alter table leads add column if not exists crm_last_note_by text;
alter table leads add column if not exists crm_profile      jsonb;        -- {occupation, budget, age, city, qsr_experience, funds, ...} from Zoho fields
create index if not exists leads_last_note_idx on leads (crm_last_note_at);

-- ---- Persona (temperature + lookalike profile) lives on the lead's journey (1:1 with lead) -----
alter table lead_journeys add column if not exists temperature text;       -- hot | warm | cold
alter table lead_journeys add column if not exists persona     jsonb;      -- {temperature_score, reasons[], profession, work_type, employment, interests[], ...}

-- ---- Follow-ups: one active follow-up per lead, rebuilt from the latest call + Zoho notes -------
create table if not exists follow_ups (
  lead_id          uuid primary key references leads(id) on delete cascade,
  closer_id        uuid references closers(id) on delete set null,
  due_at           timestamptz,                 -- when to follow up next (best estimate)
  due_text         text,                        -- what the source actually said ("Thursday 4pm", "after Diwali")
  date_assumed     boolean not null default false,  -- true = no date was stated, so it was defaulted
  reason           text,                        -- why this follow-up exists (what happened on the last call / note)
  action           text,                        -- what to talk about or do next
  source           text,                        -- call | note | default
  source_call_id   uuid references calls(id) on delete set null,
  source_sig       text,                        -- the journey signature this was built from (new calls -> rebuild)
  confidence       text,                        -- high | medium | low
  baseline_note_at timestamptz,                 -- newest note known when this follow-up was built (to spot fresh contact)
  -- worker-computed state (never overwrites the human decision below)
  auto_status      text,                        -- open | overdue | done_auto
  auto_done_reason text,
  -- human decision
  status           text not null default 'pending' check (status in ('pending','done','dismissed')),
  confirmed_by     text,
  confirmed_at     timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists follow_ups_due_idx    on follow_ups (due_at);
create index if not exists follow_ups_closer_idx on follow_ups (closer_id, due_at);
create index if not exists follow_ups_status_idx on follow_ups (status);

-- ---- operational config (manager emails, test mode ...) — kept OUT of training so it never marks calls stale
create table if not exists app_config (
  key        text primary key,
  value      jsonb not null default '{}'::jsonb,
  updated_by text,
  updated_at timestamptz not null default now()
);

create or replace function public.set_config(p_key text, p_value jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  insert into app_config (key, value, updated_by, updated_at) values (p_key, p_value, public.my_email(), now())
  on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now();
end $$;

-- ---- a member confirms / reschedules / dismisses a follow-up from the dashboard --------------
create or replace function public.set_follow_up(p_lead uuid, p_status text, p_due timestamptz default null, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member() then raise exception 'not allowed'; end if;
  if p_status not in ('pending','done','dismissed') then raise exception 'bad status'; end if;
  update follow_ups set
    status       = p_status,
    due_at       = coalesce(p_due, due_at),
    auto_status  = case when p_status = 'pending' and p_due is not null then 'open' else auto_status end,
    auto_done_reason = case when p_status = 'pending' then null else auto_done_reason end,
    confirmed_by = public.my_email(),
    confirmed_at = now(),
    updated_at   = now()
   where lead_id = p_lead;
end $$;

-- ---- allow a new training kind: persona_rule (signals that make a lead hot or cold) ----------
alter table training_items drop constraint if exists training_items_kind_check;
alter table training_items add  constraint training_items_kind_check
  check (kind in ('rule','guardrail','fact','answer','concern_topic','qualification',
                  'instruction','glossary','crm_map','setting','persona_rule'));

-- save_training_item hard-codes the allowed kinds twice; replace it so persona_rule is accepted
create or replace function public.save_training_item(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id   uuid := nullif(p ->> 'id', '')::uuid;
  v_kind text := p ->> 'kind';
  v_key  text := nullif(trim(coalesce(p ->> 'key', '')), '');
  v_before jsonb;
  v_action text := 'update';
  v_kinds text[] := array['rule','guardrail','fact','answer','concern_topic','qualification','instruction','glossary','crm_map','setting','persona_rule'];
  v_buckets text[] := array['new','not_reached','contacted','qualified','meeting_set','meeting_successful','meeting_failed',
                            'negotiation','token_received','won','parked','dead','ignore'];
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if v_id is null and v_key is not null and v_kind is not null then
    select id into v_id from training_items where kind = v_kind and key = v_key;       -- upsert by key
  end if;
  if v_id is not null then
    select kind, to_jsonb(t) into v_kind, v_before from training_items t where id = v_id;
    if v_kind is null then raise exception 'item not found'; end if;
  end if;
  if v_kind is null or not (v_kind = any (v_kinds)) then
    raise exception 'unknown kind';
  end if;
  if coalesce(trim(p ->> 'title'), '') = '' then raise exception 'title is required'; end if;
  if v_kind = 'guardrail' and coalesce(p ->> 'severity', (v_before ->> 'severity'), '') not in ('critical','major','minor') then
    raise exception 'a guardrail needs a severity (critical, major or minor)';
  end if;
  if v_kind = 'rule' and coalesce((p ->> 'weight')::int, (v_before ->> 'weight')::int, 0) not between 1 and 100 then
    raise exception 'a rule needs a weight between 1 and 100';
  end if;
  if v_kind = 'crm_map' and not (coalesce(p -> 'options' ->> 'bucket', v_before -> 'options' ->> 'bucket', '') = any (v_buckets)) then
    raise exception 'unknown funnel bucket';
  end if;
  if v_kind = 'answer' and coalesce(p -> 'options' ->> 'topic', v_before -> 'options' ->> 'topic', '') = '' then
    raise exception 'an answer must belong to a concern topic';
  end if;

  if v_id is null then
    v_action := 'create';
    if v_key is null and v_kind in ('rule','guardrail','concern_topic','qualification','persona_rule') then
      v_key := left(trim(both '_' from regexp_replace(lower(p ->> 'title'), '[^a-z0-9]+', '_', 'g')), 40);
      if v_key = '' then v_key := v_kind; end if;
      while exists (select 1 from training_items where kind = v_kind and key = v_key) loop
        v_key := left(v_key, 34) || '_' || substr(md5(random()::text), 1, 4);
      end loop;
    end if;
    insert into training_items (kind, key, title, body, severity, weight, options, active, sort, created_by, updated_by)
    values (v_kind, v_key, trim(p ->> 'title'), nullif(trim(coalesce(p ->> 'body', '')), ''),
            nullif(p ->> 'severity', ''), nullif(p ->> 'weight', '')::int, coalesce(p -> 'options', '{}'::jsonb),
            coalesce((p ->> 'active')::boolean, true), coalesce((p ->> 'sort')::int, 500), public.my_email(), public.my_email())
    returning id into v_id;
  else
    update training_items set
      title = trim(p ->> 'title'),
      body = case when p ? 'body' then nullif(trim(coalesce(p ->> 'body', '')), '') else body end,
      severity = case when p ? 'severity' then nullif(p ->> 'severity', '') else severity end,
      weight = case when p ? 'weight' then nullif(p ->> 'weight', '')::int else weight end,
      options = case when p ? 'options' then p -> 'options' else options end,
      active = coalesce((p ->> 'active')::boolean, active),
      sort = coalesce((p ->> 'sort')::int, sort),
      updated_by = public.my_email(), updated_at = now()
     where id = v_id;
  end if;
  insert into training_events (item_id, kind, action, before, after, by_email)
  values (v_id, v_kind, v_action, v_before, (select to_jsonb(t) from training_items t where id = v_id), public.my_email());
  if v_kind = 'crm_map' then perform public.remap_crm(); end if;
  return v_id;
end $$;

-- persona_rule changes should NOT mark call scores stale (they only affect the journey/persona roll-up),
-- so exclude them from the training hash too.
create or replace function public.training_hash() returns text
language sql stable security definer set search_path = public as $$
  select substr(md5(coalesce(string_agg(t.id::text || ':' || t.updated_at::text || ':' || t.active::text, ',' order by t.id), '')), 1, 8)
    from training_items t where t.kind not in ('crm_map', 'persona_rule')
$$;

-- ---- row-level security + realtime + privileges for the new tables --------------------------
do $$
declare t text;
begin
  foreach t in array array['follow_ups','app_config'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I on %I', t || '_read', t);
    execute format('create policy %I on %I for select to authenticated using (public.is_member())', t || '_read', t);
  end loop;
end $$;

grant select on follow_ups, app_config to authenticated;
grant all on follow_ups, app_config to service_role;
revoke execute on function public.set_config(text, jsonb)                 from public, anon;
revoke execute on function public.set_follow_up(uuid, text, timestamptz, text) from public, anon;
grant  execute on function public.set_config(text, jsonb)                 to authenticated;
grant  execute on function public.set_follow_up(uuid, text, timestamptz, text) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin execute 'alter publication supabase_realtime add table public.follow_ups'; exception when duplicate_object then null; end;
  end if;
end $$;

-- ---- starter "what makes a lead hot" signals (safe: only added if missing) -------------------
insert into training_items (kind, key, title, body, weight, options, sort, created_by, updated_by)
select * from (values
  ('persona_rule','funds_ready','Funds ready in hand','Prospect says the investment money is arranged and available now (own funds, loan approved, family backing confirmed).', 25, '{"direction":"hot"}'::jsonb, 100, 'starter set','starter set'),
  ('persona_rule','location_ready','Property or location ready','Prospect already has a shop, site or specific location in mind or available.', 20, '{"direction":"hot"}'::jsonb, 110, 'starter set','starter set'),
  ('persona_rule','clear_timeline','Wants to start soon','Prospect gives a near-term timeline to open (within ~3 months) and sounds decisive.', 15, '{"direction":"hot"}'::jsonb, 120, 'starter set','starter set'),
  ('persona_rule','asked_next_steps','Asks about agreement / token / next steps','Prospect themselves asks about the agreement, token amount, documentation or how to proceed.', 20, '{"direction":"hot"}'::jsonb, 130, 'starter set','starter set'),
  ('persona_rule','budget_below','Budget clearly below requirement','Prospect''s available budget is well under what the model needs, with no plan to bridge it.', 20, '{"direction":"cold"}'::jsonb, 140, 'starter set','starter set'),
  ('persona_rule','wants_foco','Only wants company-run (FOCO)','Prospect only wants a company-operated outlet and will not run it themselves.', 15, '{"direction":"cold"}'::jsonb, 150, 'starter set','starter set'),
  ('persona_rule','just_enquiring','Only casually enquiring','Prospect is comparing many options or just gathering information with no intent to commit.', 15, '{"direction":"cold"}'::jsonb, 160, 'starter set','starter set')
) as v(kind,key,title,body,weight,options,sort,created_by,updated_by)
where not exists (select 1 from training_items t where t.kind = 'persona_rule' and t.key = v.key);

-- ---- default operational config (only inserted if missing) -----------------------------------
insert into app_config (key, value) values
  ('followups', '{"default_days": 2, "active_buckets": ["new","not_reached","contacted","qualified","meeting_set","meeting_successful","meeting_failed","negotiation"]}'::jsonb),
  ('email',     '{"enabled": false, "test_mode": true, "test_to": "", "managers": [], "send_hour_ist": 8, "sender_name": "Burger Singh Franchise", "reply_to": ""}'::jsonb)
on conflict (key) do nothing;
```

**D. Follow-ups (new page)**

- [ ] Open **Follow-ups** in the left menu. Every active lead gets one follow-up, worked out from its latest call and the Zoho notes: a date, what to do and why. Tabs split them into **Overdue, Due today, Upcoming, Done**.
- [ ] For each lead you can mark **Done**, **Not needed**, or **Reschedule** to a new date. When a closer adds a new Zoho note after the follow-up was created, it is marked done automatically (you can confirm or keep it open).
- [ ] If a call or note gives no date, the system defaults the follow-up to 2 days after the last contact and marks it "assumed". Change the gap in **Train, Email**.
- Only leads that are still open get a follow-up. Once a lead is **Token received, Won or Dead** in Zoho, its follow-up is removed.

**E. Lead persona and low-hanging fruit (new page)**

- [ ] Open **Lead persona**. Each lead is scored **hot, warm or cold** from the call sentiment, buying signals and the Zoho profile. **Low-hanging fruit** lists the hot leads to chase first, with the evidence for why.
- [ ] The **Look-alike profile for Meta targeting** shows the occupation, budget, city, funding source and interests most common among leads that reached a meeting or paid a token, with a conversion rate next to each value. Use the high-conversion values to build look-alike and interest audiences.
- [ ] Teach the model what "hot" means for you in **Train, Lead scoring**: add signals (for example "Funds ready in hand" as hotter, "Only wants FOCO" as colder) with a strength. Seven starter signals are included.

**F. Daily morning e-mail (optional)**

Each closer gets their follow-ups (overdue, due today, next 3 days) and their hot leads, with what to say. Managers get a team summary. It is sent through your company Google Workspace.

- [ ] **Pick a sending mailbox** (your own or a shared one like `followups@yourdomain`). Turn on 2-Step Verification for it, then at **myaccount.google.com, Security** generate an **App password** (16 characters). If you do not see "App passwords", your Workspace admin has disabled them — ask the admin to allow app passwords, or tell me and we will use the Google service account instead.
- [ ] On GitHub add two secrets (**Settings, Secrets and variables, Actions**): `GMAIL_USER` = the mailbox address, `GMAIL_APP_PASSWORD` = the app password.
- [ ] Add a repository **variable** `DASHBOARD_URL` = your Netlify address (for example `https://burgersingh-closers.netlify.app`) so the e-mails can link back.
- [ ] In the dashboard open **Train, Email**. Keep **Test mode** on, put your own address in **Test / preview recipient**, tick **Send the daily e-mail**, add the **manager e-mails**, set the sender name and reply-to, and **Save**.
- [ ] While test mode is on, every e-mail (closers and managers) comes to you so you can check it. The next scheduled run on or after the send hour (8 IST) sends once that day. GitHub may start it up to an hour late.
- [ ] When you are happy, turn **Test mode off** and save. From the next morning each closer gets their own e-mail and the managers get the summary.
- Closers are e-mailed at their own address, which is the Google Drive owner of their recordings. The secret app password lives only in GitHub, never in the dashboard or Netlify.

**G. The weekly report now shows more**

- [ ] **Weekly reports** now opens with a one-line verdict per closer, their follow-up discipline, their hot leads, and a **Leads to chase next week** list on page 2. The team page ranks follow-up discipline and lists the team's hottest leads.

---

## How it runs from now on

You do nothing. Every 30 minutes during the day (about 08:30 to 22:30 IST) and every hour overnight, the robot registers new recordings from Drive, copies Zoho stages, analyses finished transcripts, rebuilds lead journeys and refreshes concern playbooks. It also keeps follow-ups up to date, and sends the morning e-mail once a day if you have turned it on. It starts the free GPU only when recordings are waiting. The dashboard updates by itself within about a second.

## If something goes wrong

| What you see | What to do |
|---|---|
| Dashboard shows "DEMO DATA" | Netlify variables missing. Re-check Part 8. |
| GitHub run fails with `permission denied for table worker_runs` (code 42501) | The database tables were created without permission for the robot's secret key. In Supabase open **SQL Editor, New query**, paste the snippet below, click **Run**, then in GitHub **Actions** click the failed run and **Re-run all jobs**. The newest `schema.sql` already includes this, so a brand new project does not need it. |
| Dashboard is empty after signing in | Your email is not in `app_members`. Re-run the admin line in Part 2 with the exact email you sign in with. |
| Pipeline shows 0 recordings | Open the latest GitHub Actions run and read the red step. Usually Drive is not shared with the robot. |
| Far fewer recordings than your Drive holds | Expected: only the last 7 days are registered. Add the `BACKFILL_DAYS` variable (end of Part 7) to look further back. |
| GitHub warns about Actions minutes | The free plan gives private repos 2,000 minutes a month. Make the repo public (the code holds no secrets) or make the schedule in `.github/workflows/pipeline.yml` less frequent. |
| GitHub run: `start-gpu` fails with `No module named 'six'` | Open `.github/workflows/pipeline.yml` on GitHub, change `pip install kaggle` to `pip install kaggle six`, commit, then start a NEW run with **Run workflow** (Re-run jobs reuses the old file). |
| Recordings stuck at **Queued** | Kaggle did not run. Open the notebook, check Secrets are attached, Internet is On, a GPU is selected, and read the Logs. |
| Calls show **Error** | Pipeline page, **Errors** list, click **Retry all**. The error text says what failed. |
| Many leads show **Not in Zoho** | The Zoho `Phone` field has a different number than the recording file name. Tell me an example and I will adjust the match. |
| Zoho card shows a sync error | Re-check the three Zoho secrets and the region addresses. The refresh token needs the scope `ZohoCRM.modules.READ`. |
| Kaggle says GPU quota used up | The free quota resets weekly. Recordings simply wait for the next run. |

**Permission fix snippet** (safe to run more than once):

```sql
grant usage on schema public to anon, authenticated, service_role;
revoke all on all tables in schema public from anon;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
grant select on all tables in schema public to authenticated;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
```

## Safety notes

- Never paste the **secret** Supabase key, the Anthropic key, the Zoho secrets or the Google JSON into Netlify, a chat, or an email. They belong only in GitHub and Kaggle secrets.
- The robot cannot change anything in Zoho or Drive. It only reads.
- Recordings contain customer voices. Keep the GitHub repo private and give dashboard access only to people who need it.
