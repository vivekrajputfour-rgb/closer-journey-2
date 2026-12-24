"""Groq transcription path: pacing + free-tier rate-limit backoff, without touching the network or ffmpeg."""
from pathlib import Path
from types import SimpleNamespace

from closerqa import transcribe as T
from closerqa.transcribe import RateLimited, Transcriber


def _resp(status, segments=None, headers=None):
    return SimpleNamespace(
        status_code=status, headers=headers or {},
        json=lambda: {"segments": segments or []},
        raise_for_status=lambda: None)


def test_groq_retries_on_429_then_succeeds(monkeypatch, tmp_path):
    monkeypatch.setenv("GROQ_API_KEY", "test-key")
    monkeypatch.setattr(T, "to_ogg", lambda src, dst: dst)      # skip ffmpeg
    sleeps, calls = [], {"n": 0}
    monkeypatch.setattr(T.time, "sleep", lambda s: sleeps.append(s))

    def fake_post(url, **kw):
        calls["n"] += 1
        if calls["n"] == 1:
            return _resp(429, headers={"retry-after": "1"})     # free-tier limit on first try
        return _resp(200, segments=[{"start": 0.0, "end": 1.0, "text": "hello"}])

    monkeypatch.setattr(T, "requests", SimpleNamespace(post=fake_post), raising=False)
    import sys
    monkeypatch.setitem(sys.modules, "requests", SimpleNamespace(post=fake_post))

    tr = Transcriber()
    tr.cfg = {**tr.cfg, "engine": "groq", "groq_model": "whisper-large-v3", "language": "hi", "groq_min_interval": 0.0}
    (tmp_path / "a.ogg").write_bytes(b"x")
    segs = tr._run_groq(tmp_path / "a.ogg", tmp_path)
    assert calls["n"] == 2 and segs[0]["text"] == "hello"       # retried once, then got the transcript
    assert any(s >= 1 for s in sleeps)                          # honoured the retry-after backoff


def test_groq_gives_up_after_retries(monkeypatch, tmp_path):
    monkeypatch.setenv("GROQ_API_KEY", "test-key")
    monkeypatch.setattr(T, "to_ogg", lambda src, dst: dst)
    monkeypatch.setattr(T.time, "sleep", lambda s: None)
    import sys
    monkeypatch.setitem(sys.modules, "requests", SimpleNamespace(post=lambda *a, **k: _resp(429)))
    tr = Transcriber()
    tr.cfg = {**tr.cfg, "engine": "groq", "groq_min_interval": 0.0}
    (tmp_path / "a.ogg").write_bytes(b"x")
    try:
        tr._run_groq(tmp_path / "a.ogg", tmp_path)
        assert False, "should have raised"
    except RateLimited:
        pass                                    # caller requeues the call and stops the run
