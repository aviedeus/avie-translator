"""SenseVoiceSmall INT8 (CPU, 0 VRAM) and Faster-Whisper large-v3-turbo (CUDA) ASR engines."""

from __future__ import annotations

import re
import threading
import time
from pathlib import Path

import numpy as np

from ..config import ASR_MODELS_DIR, WHISPER_DIR, add_cuda_dll_directories
from ..models_manager import SENSEVOICE_DIR_NAME

_SV_TAG_RE = re.compile(r"<\|([^|]+)\|>")
_SV_LANG_MAP = {"zh": "zh", "en": "en", "ja": "ja", "yue": "zh", "ko": "en"}
_CJK_OR_KANA_OR_HANGUL_RE = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]")
_KANA_RE = re.compile(r"[\u3040-\u30ff]")
_LATIN_WORD_RE = re.compile(r"[A-Za-z]{2,}")


class SenseVoiceEngine:
    """sherpa-onnx SenseVoiceSmall INT8 running purely on CPU (0 VRAM)."""

    def __init__(self, model_dir: Path = ASR_MODELS_DIR / SENSEVOICE_DIR_NAME) -> None:
        self._model_dir = model_dir
        self._lock = threading.RLock()
        self._recognizer = None
        self.last_asr_ms: int = 0

    def _load(self) -> None:
        if self._recognizer is not None:
            return
        model_path = self._model_dir / "model.int8.onnx"
        tokens_path = self._model_dir / "tokens.txt"
        if not model_path.exists() or not tokens_path.exists():
            raise FileNotFoundError(f"SenseVoice INT8 missing in {self._model_dir}")
        import sherpa_onnx

        self._recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
            model=str(model_path),
            tokens=str(tokens_path),
            num_threads=4,
            sample_rate=16000,
            use_itn=True,
            provider="cpu",
            language="auto",
        )

    def transcribe(self, audio_f32: np.ndarray, sample_rate: int = 16000) -> tuple[str, str, int]:
        """Return (text, detected_lang, latency_ms)."""
        if audio_f32 is None or audio_f32.size < 1600:
            return "", "auto", 0
        t0 = time.perf_counter()
        with self._lock:
            self._load()
            assert self._recognizer is not None
            stream = self._recognizer.create_stream()
            stream.accept_waveform(sample_rate, np.ascontiguousarray(audio_f32, dtype=np.float32))
            self._recognizer.decode_stream(stream)
            res = stream.result
            raw_text = getattr(res, "text", "") or ""
            raw_lang = getattr(res, "lang", "") or ""
        elapsed_ms = int(round((time.perf_counter() - t0) * 1000))
        self.last_asr_ms = elapsed_ms

        tags = _SV_TAG_RE.findall(raw_text)
        clean_text = _SV_TAG_RE.sub("", raw_text).strip()
        lang_tag = raw_lang.strip("<|>").lower()
        if not lang_tag:
            for t in tags:
                if t.lower() in _SV_LANG_MAP:
                    lang_tag = t.lower()
                    break
        lang = _SV_LANG_MAP.get(lang_tag, "auto")
        if clean_text:
            if _KANA_RE.search(clean_text):
                lang = "ja"
            elif (
                not _CJK_OR_KANA_OR_HANGUL_RE.search(clean_text)
                and _LATIN_WORD_RE.search(clean_text)
                and lang in ("zh", "auto")
            ):
                lang = "en"
        return clean_text, lang, elapsed_ms


class WhisperTurboEngine:
    """Faster-Whisper large-v3-turbo (CUDA int8_float16), loaded strictly offline."""

    def __init__(self, model_dir: Path = WHISPER_DIR) -> None:
        self._model_dir = model_dir
        self._lock = threading.RLock()
        self._model = None
        self.last_asr_ms: int = 0

    def _load(self) -> None:
        if self._model is not None:
            return
        if not (self._model_dir / "model.bin").exists():
            raise FileNotFoundError(f"Whisper large-v3-turbo missing in {self._model_dir}")
        add_cuda_dll_directories()
        from faster_whisper import WhisperModel

        self._model = WhisperModel(
            str(self._model_dir),
            device="cuda",
            compute_type="int8_float16",
            local_files_only=True,
        )

    def unload(self) -> None:
        with self._lock:
            self._model = None

    def transcribe(
        self, audio_f32: np.ndarray, sample_rate: int = 16000, language: str | None = None
    ) -> tuple[str, str, int]:
        if audio_f32 is None or audio_f32.size < 1600:
            return "", "auto", 0
        t0 = time.perf_counter()
        lang_hint = language if language in ("en", "zh", "ja") else None
        with self._lock:
            self._load()
            assert self._model is not None
            segments, info = self._model.transcribe(
                np.ascontiguousarray(audio_f32, dtype=np.float32),
                language=lang_hint,
                beam_size=1,
                vad_filter=False,
                without_timestamps=True,
            )
            text = " ".join(seg.text.strip() for seg in segments).strip()
            det_lang = getattr(info, "language", "en") or "en"
        elapsed_ms = int(round((time.perf_counter() - t0) * 1000))
        self.last_asr_ms = elapsed_ms
        if det_lang not in ("en", "zh", "ja"):
            det_lang = "en"
        return text, det_lang, elapsed_ms
