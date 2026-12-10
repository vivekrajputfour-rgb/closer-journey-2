# Closer Journey: setup guide, from zero to a live dashboard

Follow the parts in order. Do one step, tick the box, go to the next. Nothing here needs coding. Total time: about 90 minutes the first time, most of it waiting for pages to load.

**What you are building**

```
Your closers' Google Drive recordings
        |  every 2 hours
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

Without this, analysis starts at the next 2-hour tick after transcription ends. With it, it starts immediately.

- [ ] On GitHub create a fine-grained token: **Settings, Developer settings, Personal access tokens, Fine-grained tokens, Generate new token**. Only this repo. Permission **Actions: Read and write**.
- [ ] In the Kaggle notebook secrets add `GITHUB_REPO` = `YOURNAME/closer-journey` and `GITHUB_DISPATCH_TOKEN` = that token.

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

## How it runs from now on

You do nothing. Every 2 hours the robot registers new recordings, copies Zoho stages, analyses finished transcripts, rebuilds lead journeys and refreshes concern playbooks. It starts the free GPU only when recordings are waiting. The dashboard updates by itself within about a second.

## If something goes wrong

| What you see | What to do |
|---|---|
| Dashboard shows "DEMO DATA" | Netlify variables missing. Re-check Part 8. |
| Dashboard is empty after signing in | Your email is not in `app_members`. Re-run the admin line in Part 2 with the exact email you sign in with. |
| Pipeline shows 0 recordings | Open the latest GitHub Actions run and read the red step. Usually Drive is not shared with the robot. |
| Recordings stuck at **Queued** | Kaggle did not run. Open the notebook, check Secrets are attached, Internet is On, a GPU is selected, and read the Logs. |
| Calls show **Error** | Pipeline page, **Errors** list, click **Retry all**. The error text says what failed. |
| Many leads show **Not in Zoho** | The Zoho `Phone` field has a different number than the recording file name. Tell me an example and I will adjust the match. |
| Zoho card shows a sync error | Re-check the three Zoho secrets and the region addresses. The refresh token needs the scope `ZohoCRM.modules.READ`. |
| Kaggle says GPU quota used up | The free quota resets weekly. Recordings simply wait for the next run. |

## Safety notes

- Never paste the **secret** Supabase key, the Anthropic key, the Zoho secrets or the Google JSON into Netlify, a chat, or an email. They belong only in GitHub and Kaggle secrets.
- The robot cannot change anything in Zoho or Drive. It only reads.
- Recordings contain customer voices. Keep the GitHub repo private and give dashboard access only to people who need it.
