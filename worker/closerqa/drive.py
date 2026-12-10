"""Google Drive access (Drive API v3) for the recordings folder.

Auth, in order of preference:
  1. GOOGLE_SERVICE_ACCOUNT_JSON  — a service account; share the DriveSyncFiles folder with its e-mail (Viewer).
  2. GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET / GOOGLE_OAUTH_REFRESH_TOKEN — a user's offline token.
The file's Drive *owner* is the closer. Sub-folders are walked recursively, so one flat folder or
one folder per closer both work.
"""
from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Iterator

import requests

API = "https://www.googleapis.com/drive/v3"
SCOPES = ["https://www.googleapis.com/auth/drive.readonly"]
FIELDS = "nextPageToken,files(id,name,mimeType,size,createdTime,modifiedTime,webViewLink,owners(displayName,emailAddress))"


class Drive:
    def __init__(self, session: requests.Session | None = None):
        self.http = session or requests.Session()
        self._creds = None
        self._token_exp = 0.0

    # ---------------------------------------------------------------- auth
    def _credentials(self):
        if self._creds is not None:
            return self._creds
        raw = os.environ.get("GOOGLE_SERVICE_ACCOUNT_JSON")
        if raw:
            from google.oauth2 import service_account
            info = json.loads(raw) if raw.strip().startswith("{") else json.loads(Path(raw).read_text())
            self._creds = service_account.Credentials.from_service_account_info(info, scopes=SCOPES)
            return self._creds
        cid, sec, rt = (os.environ.get(k) for k in
                        ("GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "GOOGLE_OAUTH_REFRESH_TOKEN"))
        if cid and sec and rt:
            from google.oauth2.credentials import Credentials
            self._creds = Credentials(None, refresh_token=rt, client_id=cid, client_secret=sec,
                                      token_uri="https://oauth2.googleapis.com/token", scopes=SCOPES)
            return self._creds
        raise RuntimeError("No Google credentials: set GOOGLE_SERVICE_ACCOUNT_JSON or the GOOGLE_OAUTH_* variables")

    def _headers(self) -> dict:
        creds = self._credentials()
        if not creds.valid:
            from google.auth.transport.requests import Request
            creds.refresh(Request())
        return {"Authorization": f"Bearer {creds.token}"}

    def _get(self, url: str, **kw) -> requests.Response:
        for attempt in range(5):
            r = self.http.get(url, headers=self._headers(), timeout=kw.pop("timeout", 120), **kw)
            if r.status_code in (429, 500, 502, 503, 504):
                time.sleep(2 ** attempt)
                continue
            r.raise_for_status()
            return r
        r.raise_for_status()
        return r

    # ---------------------------------------------------------------- listing
    def list_folder(self, folder_id: str) -> Iterator[dict]:
        """Yield every non-folder file below `folder_id` (recursive)."""
        stack = [folder_id]
        while stack:
            fid = stack.pop()
            token = None
            while True:
                params = {"q": f"'{fid}' in parents and trashed = false", "fields": FIELDS, "pageSize": 1000,
                          "supportsAllDrives": "true", "includeItemsFromAllDrives": "true", "orderBy": "createdTime desc"}
                if token:
                    params["pageToken"] = token
                data = self._get(f"{API}/files", params=params).json()
                for f in data.get("files", []):
                    if f["mimeType"] == "application/vnd.google-apps.folder":
                        stack.append(f["id"])
                    else:
                        yield f
                token = data.get("nextPageToken")
                if not token:
                    break

    # ---------------------------------------------------------------- download
    def download(self, file_id: str, dest: Path) -> Path:
        dest.parent.mkdir(parents=True, exist_ok=True)
        with self._get(f"{API}/files/{file_id}", params={"alt": "media", "supportsAllDrives": "true"},
                       stream=True, timeout=300) as r:
            with open(dest, "wb") as fh:
                for chunk in r.iter_content(1 << 20):
                    fh.write(chunk)
        return dest
