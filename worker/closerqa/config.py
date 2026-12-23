"""All settings come from environment variables (GitHub Actions secrets / Kaggle secrets / .env)."""
from __future__ import annotations

import json
import os
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_RUBRIC = HERE.parent / "rubric.default.json"


def env(name: str, default: str | None = None) -> str | None:
    v = os.environ.get(name)
    return v if v not in (None, "") else default


def load_dotenv(path: str | Path = ".env") -> None:
    p = Path(path)
    if not p.exists():
        return
    for line in p.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def load_kaggle_secrets(names: list[str]) -> None:
    """On Kaggle, 'Add-ons -> Secrets' are only readable through kaggle_secrets."""
    try:
        from kaggle_secrets import UserSecretsClient  # type: ignore
    except Exception:
        return
    client = UserSecretsClient()
    for n in names:
        if not os.environ.get(n):
            try:
                os.environ[n] = client.get_secret(n)
            except Exception:
                pass


def settings() -> dict:
    return {
        "supabase_url": (env("SUPABASE_URL") or "").rstrip("/"),
        "supabase_key": env("SUPABASE_SERVICE_ROLE_KEY"),
        "drive_folder_ids": [x.strip() for x in (env("DRIVE_FOLDER_IDS", "1woas_cWa8x7YYDHFzPx8oOox0jdfiPs4") or "").split(",") if x.strip()],
        "asr": {
            "engine": env("ASR_ENGINE", "transformers"),                    # transformers | faster-whisper | groq
            "model": env("ASR_MODEL", "Oriserve/Whisper-Hindi2Hinglish-Apex"),
            "fallback_model": env("ASR_FALLBACK_MODEL", "large-v3"),       # faster-whisper model if the primary fails to load
            "language": env("ASR_LANGUAGE", "hi"),                          # '' = auto-detect
            "beam_size": int(env("ASR_BEAM_SIZE", "5")),
            "device": env("ASR_DEVICE", "auto"),
            "groq_model": env("GROQ_MODEL", "whisper-large-v3"),
            "groq_min_interval": float(env("GROQ_MIN_INTERVAL", "3.2")),   # seconds between Groq calls; keeps us under the free tier's 20/min
        },
        "analysis": {
            "model": env("ANALYSIS_MODEL", "claude-haiku-5-5"),
            "max_tokens": int(env("ANALYSIS_MAX_TOKENS", "4000")),
            "min_words": int(env("ANALYSIS_MIN_WORDS", "25")),             # below this = no real conversation, skip the LLM
        },
        "journey_stale_days": int(env("JOURNEY_STALE_DAYS", "10")),
        "min_file_bytes": int(env("MIN_FILE_BYTES", "8000")),
        "backfill_days": float(env("BACKFILL_DAYS", "7")),                      # only register recordings from the last N days (0 = no limit)
        "sync_from": env("SYNC_FROM"),                                          # or a fixed start date, e.g. 2026-12-03 (wins over BACKFILL_DAYS)
        "crm_refresh_hours": float(env("CRM_REFRESH_HOURS", "6")),            # re-check open leads in Zoho this often
        "crm_closed_refresh_hours": float(env("CRM_CLOSED_REFRESH_HOURS", "48")),
        "crm_batch": int(env("CRM_BATCH", "400")),
        "insight_min_cases": int(env("INSIGHT_MIN_CASES", "5")),              # concern cases needed before a playbook is written
        "zoho": {
            "client_id": env("ZOHO_CLIENT_ID"), "client_secret": env("ZOHO_CLIENT_SECRET"),
            "refresh_token": env("ZOHO_REFRESH_TOKEN"),
            "accounts": env("ZOHO_ACCOUNTS_URL", "https://accounts.zoho.in"),
            "api": env("ZOHO_API_URL", "https://www.zohoapis.in"),
        },
        "email": {                                                           # transport only — recipients/toggles live in app_config
            "smtp_host": env("SMTP_HOST", "smtp.gmail.com"),
            "smtp_port": int(env("SMTP_PORT", "587")),
            "user": env("GMAIL_USER"),                                       # the Google Workspace mailbox to send from
            "password": env("GMAIL_APP_PASSWORD"),                           # a Google App Password (16 chars), never the login password
        },
        "dashboard_url": (env("DASHBOARD_URL") or "").rstrip("/"),           # used for links inside the e-mails
    }


def load_rubric_file(path: str | Path | None = None) -> dict:
    p = Path(path) if path else DEFAULT_RUBRIC
    rubric = json.loads(p.read_text())
    validate_rubric(rubric)
    return rubric


def validate_rubric(r: dict) -> None:
    for key in ("version", "scoring", "checks", "guardrails"):
        if key not in r:
            raise ValueError(f"rubric is missing '{key}'")
    ids = [c["id"] for c in r["checks"]]
    if len(ids) != len(set(ids)):
        raise ValueError("duplicate check ids in rubric")
    for g in r["guardrails"]:
        if g.get("severity") not in ("critical", "major", "minor"):
            raise ValueError(f"guardrail {g.get('id')} needs severity critical|major|minor")
