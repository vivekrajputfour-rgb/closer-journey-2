"""Zoho CRM (REST v6) — the module is called "Franchise Leads" in the UI but its API name is `Leads`.

1. sync_crm(): for every lead with a phone number, find the Zoho record by phone and copy its stage
   (Franchise Lead Status / Stage / drop-out reason / token amount ...) onto our lead. Read-only: nothing is ever
   written to Zoho.
2. resolve_unresolved(): optional — match a saved-contact-name lead to a phone number (links only when exactly
   ONE Zoho record matches).

Needs ZOHO_CLIENT_ID / ZOHO_CLIENT_SECRET / ZOHO_REFRESH_TOKEN, plus ZOHO_ACCOUNTS_URL / ZOHO_API_URL when the org is
not on the .in data centre. Scope needed: ZohoCRM.modules.READ (and ZohoCRM.settings.READ is not required).
"""
from __future__ import annotations

import time

import requests

from .config import settings
from .filenames import normalise_phone

LEAD_FIELDS = ("Phone,Full_Name,Lead_Status,Stage,Reason_to_Drop_Out,Franchise_Fee_Received,Token_Amount,"
               "Status_Modified_time,Franchise_owner_1,Owner,Lead_Source,"
               # persona / lookalike fields
               "Occupation,Occupation1,Business_Occupation_Description,Lead_Budget,Age,City,Interested_Location,"
               "Experience_in_QSR_F_B,Indicate_the_sources_of_funds_for_Investment,Do_you_have_a_location_in_mind")

# Zoho field -> our short persona key (copied onto the lead as crm_profile)
PROFILE_FIELDS = {
    "Occupation": "occupation", "Occupation1": "occupation2", "Business_Occupation_Description": "occupation_desc",
    "Lead_Budget": "budget", "Age": "age", "City": "city", "Interested_Location": "interested_location",
    "Experience_in_QSR_F_B": "qsr_experience", "Indicate_the_sources_of_funds_for_Investment": "funds_source",
    "Do_you_have_a_location_in_mind": "location_in_mind",
}
NOTE_FIELDS = "Note_Title,Note_Content,Created_Time,Created_By"


class ZohoAuthError(RuntimeError):
    pass


class Zoho:
    def __init__(self):
        self.cfg = settings()["zoho"]
        self.ok = all(self.cfg.get(k) for k in ("client_id", "client_secret", "refresh_token"))
        self._tok, self._exp = None, 0.0

    # ------------------------------------------------------------ plumbing
    def _token(self, force: bool = False) -> str:
        if self._tok and time.time() < self._exp and not force:
            return self._tok
        r = requests.post(f"{self.cfg['accounts']}/oauth/v2/token", timeout=30, data={
            "refresh_token": self.cfg["refresh_token"], "client_id": self.cfg["client_id"],
            "client_secret": self.cfg["client_secret"], "grant_type": "refresh_token"})
        j = r.json() if r.content else {}
        if r.status_code != 200 or "access_token" not in j:
            raise ZohoAuthError(f"Zoho token refresh failed: {j.get('error') or r.status_code} "
                                f"(check ZOHO_ACCOUNTS_URL matches your data centre)")
        self._tok, self._exp = j["access_token"], time.time() + int(j.get("expires_in", 3600)) - 60
        return self._tok

    def _get(self, path: str, params: dict) -> list[dict]:
        url = f"{self.cfg['api']}/crm/v6/{path}"
        for attempt in range(4):
            r = requests.get(url, params=params, timeout=30, headers={"Authorization": f"Zoho-oauthtoken {self._token()}"})
            if r.status_code == 204:
                return []
            if r.status_code == 401:
                self._token(force=True)
                continue
            if r.status_code in (429, 500, 502, 503):
                time.sleep(2 ** attempt)
                continue
            if r.status_code >= 400:
                raise RuntimeError(f"Zoho {path} -> {r.status_code}: {r.text[:200]}")
            return r.json().get("data", [])
        raise RuntimeError(f"Zoho {path} kept failing")

    # ------------------------------------------------------------ 1. phone -> CRM stage
    def lookup_phone(self, phone: str) -> dict:
        """Find the Franchise Lead for a 10-digit phone number. Returns a dict ready for apply_crm_result."""
        want = normalise_phone(phone)
        if not want:
            return {"found": False}
        rows = self._get("Leads/search", {"phone": want, "fields": LEAD_FIELDS, "converted": "both", "per_page": 50})
        rows = [r for r in rows if normalise_phone(r.get("Phone") or "") == want]      # search is partial-match; keep exact numbers
        if not rows:
            return {"found": False}
        rows.sort(key=lambda r: str(r.get("Status_Modified_time") or ""), reverse=True)  # duplicates: newest activity wins
        r = rows[0]
        profile = {k: (str(r[z]).strip() if r.get(z) not in (None, "", "-None-") else None) for z, k in PROFILE_FIELDS.items()}
        profile = {k: v for k, v in profile.items() if v}
        return {"found": True, "id": r["id"], "status": r.get("Lead_Status"), "stage": r.get("Stage"),
                "drop_reason": r.get("Reason_to_Drop_Out"), "fee_received": r.get("Franchise_Fee_Received"),
                "token_amount": r.get("Token_Amount"), "status_at": r.get("Status_Modified_time"),
                "source": r.get("Lead_Source"), "owner": (r.get("Owner") or {}).get("name"), "closer": (r.get("Franchise_owner_1") or {}).get("name"),
                "matches": len(rows), "profile": profile}

    # ------------------------------------------------------------ notes written on the Zoho lead record
    def lead_notes(self, zoho_id: str, limit: int = 20) -> list[dict]:
        """Newest-first notes on one Franchise Lead. Needs ZohoCRM.modules.notes.READ in the token's scope."""
        rows = self._get(f"Leads/{zoho_id}/Notes", {"fields": NOTE_FIELDS, "per_page": limit,
                                                     "sort_by": "Created_Time", "sort_order": "desc"})
        out = []
        for n in rows:
            body = " ".join(filter(None, [n.get("Note_Title"), n.get("Note_Content")])).strip()
            if not body:
                continue
            by = n.get("Created_By") or {}
            out.append({"content": body[:1500], "by": by.get("name"), "by_email": by.get("email"),
                        "at": n.get("Created_Time"), "title": n.get("Note_Title")})
        return out

    # ------------------------------------------------------------ 2. contact name -> phone
    def find_phone(self, name: str) -> tuple[str, str] | None:
        """Return (phone, zoho_id) when the name matches exactly one record with a mobile number."""
        hits = []
        for module, fields in (("Leads", "Full_Name,Phone"), ("Contacts", "Full_Name,Mobile,Phone")):
            hits += self._get(f"{module}/search", {"word": name, "fields": fields})
        phones = {}
        for h in hits:
            p = normalise_phone(h.get("Mobile") or "") or normalise_phone(h.get("Phone") or "")
            if p:
                phones[p] = h["id"]
        return next(iter(phones.items())) if len(phones) == 1 else None


ACTIVE_BUCKETS_DEFAULT = {"new", "not_reached", "contacted", "qualified", "meeting_set",
                          "meeting_successful", "meeting_failed", "negotiation", None}


def sync_crm(store, zoho: Zoho | None = None, limit: int | None = None) -> dict:
    z = zoho or Zoho()
    if not z.ok:
        print("[crm] Zoho not configured — skipping CRM stage sync")
        return {"skipped": True}
    from .pipeline import HOST
    active = set(store.config("followups").get("active_buckets") or []) | {None} or ACTIVE_BUCKETS_DEFAULT
    run = store.run_start("crm", HOST)
    found = missing = errors = notes_n = 0
    notes_scope_ok = True                                 # flips off if the token lacks ZohoCRM.modules.notes.READ
    try:
        for lead in store.leads_for_crm(limit or settings()["crm_batch"]):
            try:
                res = z.lookup_phone(lead["phone"])
            except ZohoAuthError:
                raise
            except Exception as e:                                                # noqa: BLE001
                errors += 1
                store.b.update("leads", {"id": lead["id"]}, {"crm_error": str(e)[:300]})
                continue
            store.apply_crm(lead["id"], res)
            found += 1 if res.get("found") else 0
            missing += 0 if res.get("found") else 1
            if res.get("found"):
                notes = None
                if notes_scope_ok and lead.get("crm_bucket") in active:            # only chase notes for still-open leads
                    try:
                        notes = z.lead_notes(res["id"])
                        notes_n += 1
                    except Exception as e:                                         # noqa: BLE001
                        if "OAUTH_SCOPE_MISMATCH" in str(e) or "notes" in str(e).lower():
                            notes_scope_ok = False
                            print("[crm] notes are not readable — regenerate the Zoho token with ZohoCRM.modules.notes.READ", flush=True)
                        else:
                            print(f"[crm] notes lookup failed for lead {lead['id']}: {e}", flush=True)
                store.save_crm_profile(lead["id"], res.get("profile") or {}, notes)
            time.sleep(0.15)                                                      # stay well inside Zoho API limits
        note = f"in CRM {found}, not in CRM {missing}" + (f", notes {notes_n}" if notes_n else "")
        if not notes_scope_ok:
            note += " (notes scope missing)"
        store.run_end(run, found + missing, errors, note)
    except Exception as e:                                                        # noqa: BLE001
        store.run_end(run, found + missing, errors + 1, f"crm failed: {e}")
        raise
    return {"in_crm": found, "not_in_crm": missing, "errors": errors, "notes": notes_n, "notes_scope_ok": notes_scope_ok}


def resolve_unresolved(store) -> int:
    z = Zoho()
    if not z.ok:
        print("[zoho] not configured — skipping CRM lookup")
        return 0
    linked = 0
    for lead in store.unresolved_leads():
        name = (lead.get("display_name") or "").strip()
        if len(name) < 4 or name.lower().startswith("unknown caller"):
            continue
        try:
            hit = z.find_phone(name)
        except Exception as e:                                                    # noqa: BLE001
            print(f"[zoho] lookup failed for {name!r}: {e}")
            continue
        if hit:
            store.link_lead_phone(lead["id"], hit[0], "zoho")
            linked += 1
            print(f"[zoho] {name!r} -> {hit[0]}")
    return linked
