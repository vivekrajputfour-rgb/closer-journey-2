"""The daily morning e-mail.

Each closer gets their own follow-up list (overdue, due today, next 3 days) and their hot leads, with why each
follow-up exists and what to do. Managers get one team summary. Sent through the company Google Workspace over SMTP
(GMAIL_USER + GMAIL_APP_PASSWORD). Recipients and on/off live in app_config -> 'email' (edit them in Dashboard -> Train -> Email),
so nothing here is hard-coded. Runs from the normal pipeline but only fires once, in the morning window.
"""
from __future__ import annotations

import smtplib
import ssl
from datetime import datetime, timedelta, timezone
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.utils import formataddr

from .config import settings
from .filenames import IST


def _dt(v):
    if isinstance(v, datetime):
        return v if v.tzinfo else v.replace(tzinfo=timezone.utc)
    try:
        return datetime.fromisoformat(str(v).replace("Z", "+00:00")) if v else None
    except ValueError:
        return None


def _phone(p):
    return f"+91 {p[:5]} {p[5:]}" if p and len(p) == 10 else (p or "")


def _esc(s):
    return (str(s or "")).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


# ------------------------------------------------------------------ assemble each closer's digest
def bucketise(fus: list[dict], now: datetime) -> dict:
    today = now.astimezone(IST).date()
    out = {"overdue": [], "today": [], "upcoming": []}
    for f in fus:
        if f.get("status") in ("done", "dismissed") or f.get("auto_status") == "done_auto":
            continue
        due = _dt(f.get("due_at"))
        d = due.astimezone(IST).date() if due else today
        if d < today:
            out["overdue"].append(f)
        elif d == today:
            out["today"].append(f)
        elif d <= today + timedelta(days=3):
            out["upcoming"].append(f)
    for k in out:
        out[k].sort(key=lambda f: str(f.get("due_at") or ""))
    return out


def gather(store) -> dict:
    """All data the e-mails need, keyed for fast lookup."""
    leads = {l["id"]: l for l in store.b.select("leads", columns="id,display_name,phone,closer_ids,crm_bucket,crm_status,crm_last_note_at")}
    journeys = {j["lead_id"]: j for j in store.b.select("lead_journeys", columns="lead_id,stage,temperature,win_probability")}
    closers = {c["id"]: c for c in store.b.select("closers", columns="id,name,email,active")}
    fus = store.follow_ups()
    return {"leads": leads, "journeys": journeys, "closers": closers, "follow_ups": fus}


def hot_leads_for(closer_id, data) -> list[dict]:
    out = []
    for lid, j in data["journeys"].items():
        if j.get("temperature") != "hot":
            continue
        lead = data["leads"].get(lid)
        if not lead or lead.get("crm_bucket") in ("won", "dead", "token_received", "ignore"):
            continue
        if closer_id not in (lead.get("closer_ids") or []):
            continue
        out.append({"lead": lead, "j": j})
    out.sort(key=lambda x: -(x["j"].get("win_probability") or 0))
    return out


# ------------------------------------------------------------------ HTML
S = {"ink": "#1b1b1b", "soft": "#6a6a6a", "line": "#e6e4df", "brand": "#e8511e",
     "good": "#0a7a1a", "warn": "#c2560f", "bg": "#f6f5f2"}


def _row(f, data, url, kind):
    lead = data["leads"].get(f["lead_id"]) or {}
    j = data["journeys"].get(f["lead_id"]) or {}
    name = lead.get("display_name") or _phone(lead.get("phone")) or "Lead"
    due = _dt(f.get("due_at"))
    due_s = due.astimezone(IST).strftime("%d %b, %I:%M %p").lstrip("0") if due else "—"
    temp = j.get("temperature")
    tcol = {"hot": S["brand"], "warm": S["warn"], "cold": S["soft"]}.get(temp, S["soft"])
    last_note = _dt(lead.get("crm_last_note_at"))
    link = f'{url}/#/lead/{f["lead_id"]}' if url else None
    name_html = f'<a href="{link}" style="color:{S["ink"]};text-decoration:none">{_esc(name)}</a>' if link else _esc(name)
    meta = []
    if lead.get("phone"):
        meta.append(_esc(_phone(lead["phone"])))
    if lead.get("crm_status"):
        meta.append(_esc(lead["crm_status"]))
    if temp:
        meta.append(f'<span style="color:{tcol};font-weight:600">{temp.upper()}</span>')
    if last_note:
        meta.append("last note " + last_note.astimezone(IST).strftime("%d %b"))
    assumed = ' <span style="color:%s">(date assumed)</span>' % S["soft"] if f.get("date_assumed") else ""
    return f"""<tr>
      <td style="padding:10px 12px;border-bottom:1px solid {S['line']};vertical-align:top">
        <div style="font-weight:600;font-size:14px">{name_html}</div>
        <div style="color:{S['soft']};font-size:12px;margin-top:2px">{' · '.join(meta)}</div>
        <div style="font-size:13px;margin-top:6px"><b style="color:{S['brand']}">Do:</b> {_esc(f.get('action') or '—')}</div>
        <div style="font-size:12px;color:{S['soft']};margin-top:2px">Why: {_esc(f.get('reason') or '—')}</div>
      </td>
      <td style="padding:10px 12px;border-bottom:1px solid {S['line']};vertical-align:top;white-space:nowrap;font-size:13px">{due_s}{assumed}</td>
    </tr>"""


def _section(title, rows, data, url, kind):
    if not rows:
        return ""
    return (f'<h3 style="font-size:14px;margin:20px 0 6px;color:{S["ink"]}">{title} '
            f'<span style="color:{S["soft"]};font-weight:400">({len(rows)})</span></h3>'
            f'<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid {S["line"]};border-radius:8px">'
            + "".join(_row(f, data, url, kind) for f in rows) + "</table>")


def closer_email_html(closer, groups, hot, data, url) -> str:
    nm = closer["name"].split()[0]
    total = len(groups["overdue"]) + len(groups["today"])
    hot_rows = ""
    if hot:
        hot_rows = f'<h3 style="font-size:14px;margin:20px 0 6px;color:{S["ink"]}">Your hot leads — chase these first ({len(hot)})</h3><table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid {S["line"]};border-radius:8px">'
        for h in hot[:8]:
            lead, j = h["lead"], h["j"]
            name = lead.get("display_name") or _phone(lead.get("phone")) or "Lead"
            link = f'{url}/#/lead/{lead["id"]}' if url else None
            nh = f'<a href="{link}" style="color:{S["ink"]};text-decoration:none">{_esc(name)}</a>' if link else _esc(name)
            win = j.get("win_probability")
            hot_rows += (f'<tr><td style="padding:9px 12px;border-bottom:1px solid {S["line"]};font-size:14px;font-weight:600">{nh}'
                         f'<div style="color:{S["soft"]};font-size:12px;font-weight:400">{_esc(lead.get("crm_status") or "")}</div></td>'
                         f'<td style="padding:9px 12px;border-bottom:1px solid {S["line"]};text-align:right;font-size:13px;white-space:nowrap">{win if win is not None else "–"}% win</td></tr>')
        hot_rows += "</table>"
    body = (_section("Overdue — do today", groups["overdue"], data, url, "overdue")
            + _section("Due today", groups["today"], data, url, "today")
            + _section("Coming up (next 3 days)", groups["upcoming"], data, url, "upcoming")
            + hot_rows)
    if not body:
        body = f'<p style="color:{S["soft"]}">No follow-ups are due in the next few days. Nice and clear.</p>'
    cta = f'<p style="margin:22px 0 0"><a href="{url}/#/followups" style="background:{S["brand"]};color:#fff;padding:9px 16px;border-radius:7px;text-decoration:none;font-size:13px">Open the dashboard</a></p>' if url else ""
    return _frame(f"Good morning, {_esc(nm)}", f"You have <b>{total}</b> follow-up{'s' if total != 1 else ''} needing attention today.", body + cta)


def manager_email_html(data, url) -> str:
    now = datetime.now(timezone.utc)
    rows = ""
    per = {}
    for f in data["follow_ups"]:
        if f.get("status") in ("done", "dismissed") or f.get("auto_status") == "done_auto":
            continue
        cid = f.get("closer_id")
        g = bucketise([f], now)
        d = per.setdefault(cid, {"overdue": 0, "today": 0, "hot": 0})
        d["overdue"] += len(g["overdue"]); d["today"] += len(g["today"])
    for cid in data["closers"]:
        per.setdefault(cid, {"overdue": 0, "today": 0, "hot": 0})["hot"] = len(hot_leads_for(cid, data))
    active = [(cid, d) for cid, d in per.items() if data["closers"].get(cid) and (d["overdue"] or d["today"] or d["hot"])]
    active.sort(key=lambda x: -(x[1]["overdue"] * 2 + x[1]["today"] + x[1]["hot"]))
    for cid, d in active:
        c = data["closers"][cid]
        rows += (f'<tr><td style="padding:9px 12px;border-bottom:1px solid {S["line"]};font-size:14px">{_esc(c["name"])}</td>'
                 f'<td style="padding:9px 12px;border-bottom:1px solid {S["line"]};text-align:center;font-size:14px;color:{S["warn"] if d["overdue"] else S["soft"]};font-weight:{700 if d["overdue"] else 400}">{d["overdue"]}</td>'
                 f'<td style="padding:9px 12px;border-bottom:1px solid {S["line"]};text-align:center;font-size:14px">{d["today"]}</td>'
                 f'<td style="padding:9px 12px;border-bottom:1px solid {S["line"]};text-align:center;font-size:14px;color:{S["brand"]};font-weight:600">{d["hot"]}</td></tr>')
    table = (f'<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid {S["line"]};border-radius:8px">'
             f'<tr style="background:{S["bg"]}"><td style="padding:8px 12px;font-size:12px;color:{S["soft"]}">Closer</td>'
             f'<td style="padding:8px 12px;font-size:12px;color:{S["soft"]};text-align:center">Overdue</td>'
             f'<td style="padding:8px 12px;font-size:12px;color:{S["soft"]};text-align:center">Due today</td>'
             f'<td style="padding:8px 12px;font-size:12px;color:{S["soft"]};text-align:center">Hot leads</td></tr>{rows}</table>') if rows else f'<p style="color:{S["soft"]}">No follow-ups pending across the team.</p>'
    cta = f'<p style="margin:22px 0 0"><a href="{url}/#/followups" style="background:{S["brand"]};color:#fff;padding:9px 16px;border-radius:7px;text-decoration:none;font-size:13px">Open the dashboard</a></p>' if url else ""
    tot_over = sum(d["overdue"] for _, d in active)
    return _frame("Team follow-up summary", f"<b>{tot_over}</b> follow-ups are overdue across the team this morning.", table + cta)


def _frame(title, lede, body):
    return f"""<!doctype html><html><body style="margin:0;background:{S['bg']};font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:{S['ink']}">
  <div style="max-width:620px;margin:0 auto;padding:24px 16px">
    <div style="font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:{S['soft']}">Burger Singh · Franchise sales</div>
    <h1 style="font-size:20px;margin:4px 0 2px">{title}</h1>
    <p style="color:{S['soft']};margin:0 0 4px;font-size:14px">{lede}</p>
    <div style="background:#fff;border:1px solid {S['line']};border-radius:12px;padding:18px 18px 22px;margin-top:14px">{body}</div>
    <p style="color:{S['soft']};font-size:11px;margin-top:16px">Automated from the Closer Journey dashboard. Dates without a stated time are best estimates. Reply to reach the team.</p>
  </div></body></html>"""


# ------------------------------------------------------------------ sending
def send(smtp, cfg, sender_name, reply_to, to_addr, subject, html):
    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = formataddr((sender_name, cfg["user"]))
    msg["To"] = to_addr
    if reply_to:
        msg["Reply-To"] = reply_to
    msg.attach(MIMEText("Open this e-mail in an HTML-capable client to see your follow-ups.", "plain"))
    msg.attach(MIMEText(html, "html"))
    smtp.sendmail(cfg["user"], [to_addr], msg.as_string())


def _already_sent_today(store, now) -> bool:
    st = store.config("email_state")
    return st.get("last_sent_date") == now.astimezone(IST).strftime("%Y-%m-%d")


def run_daily(store, force: bool = False) -> dict:
    cfg = store.config("email")
    creds = settings()["email"]
    url = settings()["dashboard_url"] or (cfg.get("dashboard_url") or "")
    now = datetime.now(timezone.utc)
    if not force:
        if not cfg.get("enabled"):
            return {"skipped": "disabled"}
        if now.astimezone(IST).hour < int(cfg.get("send_hour_ist", 8)):
            return {"skipped": "before send hour"}
        if _already_sent_today(store, now):
            return {"skipped": "already sent today"}
    if not creds.get("user") or not creds.get("password"):
        return {"skipped": "GMAIL_USER / GMAIL_APP_PASSWORD not set"}

    data = gather(store)
    test_mode = bool(cfg.get("test_mode", True))
    test_to = (cfg.get("test_to") or creds["user"]).strip()
    sender_name = cfg.get("sender_name") or "Burger Singh Franchise"
    reply_to = cfg.get("reply_to") or ""
    managers = [m.strip() for m in (cfg.get("managers") or []) if m and "@" in m]

    jobs = []   # (to_addr, subject, html)
    for cid, c in data["closers"].items():
        if c.get("active") is False or not (c.get("email") and "@" in c["email"]):
            continue
        fus = [f for f in data["follow_ups"] if f.get("closer_id") == cid]
        groups = bucketise(fus, now)
        hot = hot_leads_for(cid, data)
        if not (groups["overdue"] or groups["today"] or groups["upcoming"] or hot):
            continue
        html = closer_email_html(c, groups, hot, data, url)
        n = len(groups["overdue"]) + len(groups["today"])
        subj = f"Your franchise follow-ups — {n} due today" if n else "Your franchise follow-ups this week"
        jobs.append((test_to if test_mode else c["email"], subj, html))
    if managers or test_mode:
        mhtml = manager_email_html(data, url)
        for m in ([test_to] if test_mode else managers):
            jobs.append((m, "Team franchise follow-ups — morning summary", mhtml))

    if not jobs:
        return {"skipped": "nothing to send"}
    ctx = ssl.create_default_context()
    sent = 0
    with smtplib.SMTP(creds["smtp_host"], creds["smtp_port"], timeout=30) as smtp:
        smtp.starttls(context=ctx)
        smtp.login(creds["user"], creds["password"])
        for to_addr, subj, html in jobs:
            try:
                send(smtp, creds, sender_name, reply_to, to_addr, subj, html)
                sent += 1
            except Exception as e:  # noqa: BLE001
                print(f"[email] failed to {to_addr}: {e}", flush=True)
    try:
        store.b.insert("app_config", {"key": "email_state", "value": {"last_sent_date": now.astimezone(IST).strftime("%Y-%m-%d"),
                                                                      "last_sent_at": now.isoformat(), "sent": sent}}, on_conflict="key")
    except Exception:  # noqa: BLE001
        pass
    return {"sent": sent, "test_mode": test_mode, "recipients": "test_to only" if test_mode else f"{len(jobs)} addresses"}
