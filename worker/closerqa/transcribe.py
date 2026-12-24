"""Speech-to-text with open-source Whisper.

Engines (ASR_ENGINE)
  transformers   Hugging Face checkpoint. Default model is the Hinglish fine-tune
                 Oriserve/Whisper-Hindi2Hinglish-Apex, far more accurate than vanilla large-v3 on code-mixed
                 Hindi-English phone calls. Runs on a free Kaggle / Colab GPU.
  faster-whisper OpenAI Whisper weights (large-v3, large-v3-turbo) through CTranslate2. Also the automatic
                 fallback if the primary model cannot be loaded.
  groq           Hosted whisper-large-v3 on Groq's free tier, for when no GPU is available (needs GROQ_API_KEY).
Phone-recorder files are mono, so speakers are not split here; Claude labels closer vs prospect from context.
"""
from __future__ import annotations

import json
import os
import subprocess
import tempfile
import time
from pathlib import Path


class RateLimited(RuntimeError):
    """Raised when Groq's hourly/daily audio cap is hit. The caller requeues the call (no attempt
    consumed) and stops the run, so the next scheduled run resumes once the cap window resets."""

from .config import settings


def probe(path: Path) -> dict:
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries",
                          "stream=channels:format=duration", "-of", "json", str(path)],
                         capture_output=True, text=True, check=True).stdout
    info = json.loads(out)
    return {"channels": int((info.get("streams") or [{}])[0].get("channels", 1)),
            "duration": float(info.get("format", {}).get("duration") or 0)}


def to_wav(src: Path, dst: Path) -> Path:
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(src), "-vn", "-ac", "1", "-ar", "16000", str(dst)], check=True)
    return dst


def to_ogg(src: Path, dst: Path) -> Path:
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(src), "-vn", "-ac", "1", "-ar", "16000",
                    "-c:a", "libopus", "-b:a", "24k", str(dst)], check=True)
    return dst


JUNK = {"thank you.", "thanks for watching!", "subscribe", "you", "धन्यवाद।", "thank you", "bye.", "okay."}


def drop_hallucinations(segs: list[dict]) -> list[dict]:
    """Remove Whisper's silence hallucinations and runaway repeats."""
    out, prev, run = [], None, 0
    for s in segs:
        t = s["text"].strip()
        if t.lower() in JUNK and (s["end"] - s["start"]) < 2.5:
            continue
        if prev and t == prev["text"]:
            run += 1
            if run >= 2:          # same line 3+ times in a row = loop
                continue
        else:
            run = 0
        out.append(s)
        prev = s
    return out


class Transcriber:
    def __init__(self, glossary: list[str] | None = None):
        self.cfg = settings()["asr"]
        self.engine = self.cfg["engine"]
        self.model_name = self.cfg["model"] if self.engine != "groq" else self.cfg["groq_model"]
        self.prompt = ("Franchise sales call. " + ", ".join(glossary)) if glossary else None
        self._model = None
        self._last_groq = 0.0

    # ---------------------------------------------------------------- loading
    def _device(self) -> str:
        if self.cfg["device"] != "auto":
            return self.cfg["device"]
        try:
            import torch
            return "cuda" if torch.cuda.is_available() else "cpu"
        except ImportError:
            return "cpu"

    def _load(self):
        if self._model is not None:
            return self._model
        device = self._device()
        if self.engine == "transformers":
            try:
                import torch
                from transformers import pipeline
                print(f"[asr] loading {self.model_name} on {device}", flush=True)
                self._model = pipeline("automatic-speech-recognition", model=self.model_name,
                                       torch_dtype=torch.float16 if device == "cuda" else torch.float32,
                                       device=0 if device == "cuda" else -1, chunk_length_s=30, batch_size=8)
                return self._model
            except Exception as e:                           # noqa: BLE001
                print(f"[asr] could not load {self.model_name} ({e}); falling back to faster-whisper {self.cfg['fallback_model']}", flush=True)
                self.engine, self.model_name = "faster-whisper", self.cfg["fallback_model"]
        if self.engine == "faster-whisper":
            from faster_whisper import WhisperModel
            ct = "float16" if device == "cuda" else "int8"
            print(f"[asr] loading faster-whisper {self.model_name} on {device} ({ct})", flush=True)
            self._model = WhisperModel(self.model_name, device=device, compute_type=ct)
            return self._model
        if self.engine == "groq":
            return None
        raise ValueError(f"unknown ASR_ENGINE {self.engine}")

    # ---------------------------------------------------------------- engines
    def _run_transformers(self, wav: Path) -> list[dict]:
        kwargs = {"task": "transcribe"}
        if self.cfg["language"]:
            kwargs["language"] = self.cfg["language"]
        out = self._model(str(wav), return_timestamps=True, generate_kwargs=kwargs)
        segs = []
        for ch in out.get("chunks", []):
            a, b = ch["timestamp"]
            if ch["text"].strip():
                segs.append({"start": round(a or 0, 2), "end": round(b or a or 0, 2), "text": ch["text"].strip()})
        return segs

    def _run_faster(self, wav: Path) -> list[dict]:
        segments, info = self._model.transcribe(
            str(wav), language=self.cfg["language"] or None, beam_size=self.cfg["beam_size"], vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 500}, condition_on_previous_text=False, initial_prompt=self.prompt)
        self.detected = getattr(info, "language", None)
        out = []
        for s in segments:
            if not s.text.strip():
                continue
            if getattr(s, "no_speech_prob", 0) > 0.8 and getattr(s, "avg_logprob", 0) < -1.0:
                continue
            out.append({"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()})
        return out

    def _run_groq(self, audio: Path, tmp: Path) -> list[dict]:
        import requests
        ogg = to_ogg(audio, tmp / "a.ogg")                      # opus mono 24k keeps calls well under the 25 MB free-tier cap
        key = os.environ["GROQ_API_KEY"]
        data = {"model": self.cfg["groq_model"], "response_format": "verbose_json", "temperature": "0"}
        if self.cfg["language"]:
            data["language"] = self.cfg["language"]
        if self.prompt:
            data["prompt"] = self.prompt[:800]
        interval = self.cfg["groq_min_interval"]
        for attempt in range(3):
            gap = interval - (time.monotonic() - self._last_groq)   # pace requests to stay under the tier's requests/min
            if gap > 0:
                time.sleep(gap)
            with open(ogg, "rb") as fh:
                r = requests.post("https://api.groq.com/openai/v1/audio/transcriptions",
                                  headers={"Authorization": f"Bearer {key}"}, data=data,
                                  files={"file": ("a.ogg", fh)}, timeout=300)
            self._last_groq = time.monotonic()
            if r.status_code == 429:                            # rate limit — a short retry covers brief RPM bursts;
                wait = float(r.headers.get("retry-after") or 5)  # a long retry-after means the hourly/daily audio cap is hit
                if attempt < 2 and wait <= 30:
                    time.sleep(wait)
                    continue
                raise RateLimited(f"groq audio cap reached (provider asked to wait {wait:.0f}s)")
            if r.status_code >= 500 and attempt < 2:             # transient server error
                time.sleep(5 * (attempt + 1))
                continue
            r.raise_for_status()
            return [{"start": round(s["start"], 2), "end": round(s["end"], 2), "text": s["text"].strip()}
                    for s in r.json().get("segments", []) if s["text"].strip()]
        raise RateLimited("groq rate limit")

    # ---------------------------------------------------------------- public
    def transcribe(self, audio: Path) -> dict:
        self.detected = None
        info = probe(audio)
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            if self.engine == "groq":
                segs = self._run_groq(audio, tmp)
            else:
                self._load()
                wav = to_wav(audio, tmp / "mono.wav")
                segs = self._run_transformers(wav) if self.engine == "transformers" else self._run_faster(wav)
        segs = drop_hallucinations(segs)
        for i, s in enumerate(segs):
            s["id"], s["speaker"] = i, None
        return {"engine": self.engine, "model": self.model_name, "language": self.cfg["language"] or self.detected,
                "audio_seconds": info["duration"], "segments": segs,
                "text": " ".join(s["text"] for s in segs)}
