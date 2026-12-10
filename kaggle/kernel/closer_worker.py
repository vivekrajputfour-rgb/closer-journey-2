"""Kaggle GPU worker — transcribes queued closer recordings with open-source Whisper.

Started automatically by the GitHub Actions workflow (`kaggle kernels push`), only when there is work queued.
One-time setup in the Kaggle notebook UI: Add-ons -> Secrets, attach:
  SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, DRIVE_FOLDER_IDS, WORKER_REPO_URL,
  GOOGLE_SERVICE_ACCOUNT_JSON (or GOOGLE_OAUTH_CLIENT_ID / _CLIENT_SECRET / _REFRESH_TOKEN),
  optional: HF_TOKEN, ASR_MODEL, ASR_ENGINE, GITHUB_REPO + GITHUB_DISPATCH_TOKEN (to start analysis the moment we finish).
The notebook needs Internet = On and Accelerator = GPU (both set in kernel-metadata.json).
"""
import os
import subprocess
import sys
import time

SECRETS = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "DRIVE_FOLDER_IDS", "WORKER_REPO_URL", "GOOGLE_SERVICE_ACCOUNT_JSON",
           "GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "GOOGLE_OAUTH_REFRESH_TOKEN", "HF_TOKEN",
           "ASR_MODEL", "ASR_ENGINE", "ASR_LANGUAGE", "GITHUB_REPO", "GITHUB_DISPATCH_TOKEN"]
BUDGET_MIN = float(os.environ.get("BUDGET_MIN", "420"))   # stop starting new files after 7 h (Kaggle session limit is longer)


def sh(cmd, **kw):
    print("$", cmd, flush=True)
    return subprocess.run(cmd, shell=True, check=True, **kw)


try:
    from kaggle_secrets import UserSecretsClient
    client = UserSecretsClient()
    for name in SECRETS:
        try:
            os.environ.setdefault(name, client.get_secret(name))
        except Exception:
            pass
except ImportError:
    pass  # running somewhere else: use plain environment variables

repo = os.environ.get("WORKER_REPO_URL")
if not repo:
    sys.exit("WORKER_REPO_URL secret is missing (https://github.com/<you>/closer-journey.git, with a token in the URL if private)")

sh("rm -rf /kaggle/working/src && git clone --depth 1 " + repo + " /kaggle/working/src")
sh("pip install -q faster-whisper google-auth requests anthropic PyYAML 'transformers>=4.44' accelerate")
if os.environ.get("HF_TOKEN"):
    os.environ["HUGGING_FACE_HUB_TOKEN"] = os.environ["HF_TOKEN"]

t0 = time.time()
rc = subprocess.run([sys.executable, "-m", "closerqa", "transcribe", "--budget-min", str(BUDGET_MIN)],
                    cwd="/kaggle/working/src/worker").returncode
print(f"transcribe stage finished with code {rc} after {(time.time() - t0) / 60:.1f} min", flush=True)

# hand over to the CPU analysis stage immediately instead of waiting for the next scheduled run
gh_repo, gh_tok = os.environ.get("GITHUB_REPO"), os.environ.get("GITHUB_DISPATCH_TOKEN")
if gh_repo and gh_tok:
    import requests
    r = requests.post(f"https://api.github.com/repos/{gh_repo}/actions/workflows/pipeline.yml/dispatches",
                      headers={"Authorization": f"Bearer {gh_tok}", "Accept": "application/vnd.github+json"},
                      json={"ref": "main", "inputs": {"skip_gpu": "true"}}, timeout=30)
    print("triggered analysis workflow:", r.status_code, flush=True)
sys.exit(rc)
