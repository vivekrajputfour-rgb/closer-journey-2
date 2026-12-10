"""Parse recording file names and turn them into (contact, phone, time).

Seen so far:
  Call 9876543210_261209_153012.m4a          number, YYMMDD_HHMMSS
  Call +919876543210_261209_153012.m4a       +91 prefix
  Call Sun Optics Shivam  Lalit_261209_..    saved contact name instead of a number
  +91 98765 43210 2026-11-02 14-03-55.m4a    older sync format, YYYY-MM-DD HH-MM-SS
  Name BS Lead (City) 2026-11-02 14-03-55.m4a
Times in the names are phone-local time (IST).
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))
AUDIO_EXT = {".m4a", ".mp3", ".wav", ".aac", ".ogg", ".opus", ".amr", ".3gp", ".mp4", ".flac", ".wma"}

_NEW = re.compile(r"^(?:Call\s+)?(?P<who>.+?)_(?P<d>\d{6})_(?P<t>\d{6})$", re.I)
_OLD = re.compile(r"^(?P<who>.+?)\s+(?P<d>\d{4}-\d{2}-\d{2})\s+(?P<t>\d{2}-\d{2}-\d{2})$")
_DUP_SUFFIX = re.compile(r"\s*\(\d+\)$")
_PHONE_ONLY = re.compile(r"^[\d\s+\-().]+$")
_EMBEDDED = re.compile(r"(?<!\d)(?:\+?91[\s-]?)?([6-9]\d{4}[\s-]?\d{5})(?!\d)")
GENERIC_NAMES = {"unknown", "private number", "private", "no caller id", "anonymous", "no number", "unknown number"}


@dataclass
class ParsedName:
    raw_contact: str            # exactly what was in the file name
    phone: str | None           # 10-digit Indian mobile, or None
    contact_name: str | None    # saved contact name, or None when the file carries a number
    called_at: datetime | None  # timezone-aware
    generic: bool = False       # "Unknown"/"Private number": cannot be grouped into a lead


def normalise_phone(text: str) -> str | None:
    digits = re.sub(r"\D", "", text or "")
    if len(digits) == 10 and digits[0] in "6789":
        return digits
    if len(digits) == 11 and digits[0] == "0" and digits[1] in "6789":
        return digits[1:]
    if len(digits) == 12 and digits.startswith("91") and digits[2] in "6789":
        return digits[2:]
    if len(digits) == 14 and digits.startswith("0091") and digits[4] in "6789":
        return digits[4:]
    return None


def norm_name(name: str) -> str:
    return re.sub(r"\s+", " ", (name or "").strip()).lower()


def is_audio_name(name: str) -> bool:
    i = name.rfind(".")
    return i >= 0 and name[i:].lower() in AUDIO_EXT


def parse_filename(file_name: str) -> ParsedName:
    stem = file_name.rsplit(".", 1)[0] if "." in file_name else file_name
    stem = _DUP_SUFFIX.sub("", stem.strip())
    when, who = None, stem
    m = _NEW.match(stem)
    if m:
        d, t = m["d"], m["t"]
        when = datetime(2000 + int(d[:2]), int(d[2:4]), int(d[4:]), int(t[:2]), int(t[2:4]), int(t[4:]), tzinfo=IST)
        who = m["who"]
    else:
        m = _OLD.match(stem)
        if m:
            y, mo, da = map(int, m["d"].split("-"))
            hh, mi, ss = map(int, m["t"].split("-"))
            when = datetime(y, mo, da, hh, mi, ss, tzinfo=IST)
            who = m["who"]
    who = who.strip()
    phone = normalise_phone(who) if _PHONE_ONLY.match(who) else None
    name = None
    if phone is None:
        emb = _EMBEDDED.search(who)
        if emb:
            phone = normalise_phone(emb.group(1))
            name = re.sub(r"\s+", " ", _EMBEDDED.sub(" ", who)).strip(" -_") or None
        else:
            name = re.sub(r"\s+", " ", who)
    generic = phone is None and norm_name(name or "") in GENERIC_NAMES
    return ParsedName(raw_contact=who, phone=phone, contact_name=name, called_at=when, generic=generic)


def closer_name_from_owner(display_name: str | None, email: str | None) -> str:
    if display_name and display_name.strip():
        return display_name.strip()
    local = (email or "unknown").split("@")[0]
    return " ".join(p.capitalize() for p in re.split(r"[._-]+", local) if p) or "Unknown"
