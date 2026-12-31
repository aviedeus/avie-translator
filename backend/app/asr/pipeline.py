"""Silero VAD + interim (700ms) / final (>=350ms silence, max 7.5s) realtime ASR pipeline."""

from __future__ import annotations

import asyncio
import threading
import time
from typing import Any

import numpy as np

from ..config import ASR_MODELS_DIR, ConfigManager
from ..events import EventHub
from ..history import HistoryStore
from ..translate.lang_detect import detect_language
from ..translate.router import TranslationRouter
from .audio_capture import WasapiLoopbackCapture
from .engines import SenseVoiceEngine, WhisperTurboEngine


class RealtimeAsrPipeline:
    """Streams WASAPI loopback audio -> Silero VAD -> latest-wins ASR -> MT -> WS."""

    def __init__(
        self,
        config_mgr: ConfigManager,
        translator: TranslationRouter,
        events: EventHub,
        history: HistoryStore,
    ) -> None:
        self._config_mgr = config_mgr
        self._translator = translator
        self._events = events
        self._history = history
        self.capture = WasapiLoopbackCapture(target_sr=16000)
        self.sensevoice = SenseVoiceEngine()
        self.whisper = WhisperTurboEngine()
        self._active_engine: str = "sensevoice"
        self.last_asr_ms: int = 0
        self.last_error: str | None = None
        self.latest_subtitle: dict[str, Any] | None = None
        self.latest_subtitle_ts: float = 0.0

        self._vad = None
        self._speech_buf: list[np.ndarray] = []
        self._speech_samples = 0
        self._silence_samples = 0
        self._in_speech = False
        self._last_interim_ts = 0.0
        self._utt_counter = 0
        self._current_utt_id = "a-1"
        self._current_start_ts = 0.0
        self._buf_lock = threading.Lock()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._latest_queue: asyncio.Queue[tuple[str, str, np.ndarray, float]] | None = None
        self._worker_task: asyncio.Task[None] | None = None

    @property
    def active_engine(self) -> str:
        return self._active_engine

    def set_engine(self, engine_id: str) -> None:
        if engine_id in ("sensevoice", "whisper-turbo"):
            if engine_id == "sensevoice" and self._active_engine == "whisper-turbo":
                self.whisper.unload()
            self._active_engine = engine_id

    def _load_vad(self) -> None:
        if self._vad is not None:
            return
        vad_path = ASR_MODELS_DIR / "silero_vad.onnx"
        if not vad_path.exists():
            return
        import sherpa_onnx

        silero = sherpa_onnx.SileroVadModelConfig(
            model=str(vad_path),
            threshold=0.45,
            min_silence_duration=0.35,
            min_speech_duration=0.15,
            window_size=512,
        )
        cfg = sherpa_onnx.VadModelConfig(
            silero_vad=silero, sample_rate=16000, num_threads=1, provider="cpu"
        )
        self._vad = sherpa_onnx.VoiceActivityDetector(cfg, buffer_size_in_seconds=30)

    def _energy_is_speech(self, chunk: np.ndarray) -> bool:
        rms = float(np.sqrt(np.mean(np.square(chunk)))) if chunk.size else 0.0
        return rms > 0.0055

    def _enqueue_latest(self, utt_id: str, status: str, audio: np.ndarray, start_ts: float) -> None:
        loop = self._loop
        q = self._latest_queue
        if loop is None or q is None or loop.is_closed():
            return

        def _put() -> None:
            while q.full():
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    break
            try:
                q.put_nowait((utt_id, status, audio, start_ts))
            except asyncio.QueueFull:
                pass

        loop.call_soon_threadsafe(_put)

    def _on_audio_chunk(self, chunk: np.ndarray) -> None:
        sr = 16000
        # Silence threshold: 350ms; max segment: 7.5s; interim every 700ms
        max_samples = int(sr * 7.5)
        silence_flush = int(sr * 0.35)
        now = time.monotonic()

        is_voice = self._energy_is_speech(chunk)
        if self._vad is not None:
            try:
                self._vad.accept_waveform(chunk)
                is_voice = self._vad.is_speech_detected() or is_voice
            except Exception:
                pass

        with self._buf_lock:
            if is_voice:
                if not self._in_speech:
                    self._in_speech = True
                    self._utt_counter += 1
                    self._current_utt_id = f"a-{self._utt_counter}"
                    self._current_start_ts = time.time()
                    self._last_interim_ts = now
                    self._speech_buf = []
                    self._speech_samples = 0
                self._speech_buf.append(chunk)
                self._speech_samples += chunk.size
                self._silence_samples = 0

                if self._speech_samples >= max_samples:
                    audio = np.concatenate(self._speech_buf)
                    self._enqueue_latest(self._current_utt_id, "final", audio, self._current_start_ts)
                    self._speech_buf = []
                    self._speech_samples = 0
                    self._in_speech = False
                    if self._vad is not None:
                        self._vad.reset()
                elif (now - self._last_interim_ts) >= 0.7 and self._speech_samples >= int(sr * 0.45):
                    self._last_interim_ts = now
                    audio = np.concatenate(self._speech_buf)
                    self._enqueue_latest(self._current_utt_id, "interim", audio, self._current_start_ts)
            elif self._in_speech:
                self._speech_buf.append(chunk)
                self._speech_samples += chunk.size
                self._silence_samples += chunk.size
                if self._silence_samples >= silence_flush:
                    audio = np.concatenate(self._speech_buf)
                    self._enqueue_latest(self._current_utt_id, "final", audio, self._current_start_ts)
                    self._speech_buf = []
                    self._speech_samples = 0
                    self._silence_samples = 0
                    self._in_speech = False
                    if self._vad is not None:
                        self._vad.reset()

    async def _worker(self) -> None:
        assert self._latest_queue is not None
        while True:
            utt_id, status, audio, start_ts = await self._latest_queue.get()
            try:
                cfg = self._config_mgr.get()
                engine_id = self._active_engine
                if engine_id == "whisper-turbo":
                    hint = cfg.source_lang if cfg.source_lang in ("en", "zh", "ja") else None
                    text, det_lang, asr_ms = await asyncio.to_thread(
                        self.whisper.transcribe, audio, 16000, hint
                    )
                else:
                    text, det_lang, asr_ms = await asyncio.to_thread(
                        self.sensevoice.transcribe, audio, 16000
                    )
                self.last_asr_ms = asr_ms
                clean_text = text.strip()
                if len(clean_text) < 2 or not any(ch.isalnum() for ch in clean_text):
                    continue
                src_lang = detect_language(clean_text, det_lang if det_lang in ("en", "zh", "ja") else cfg.source_lang)
                if src_lang == cfg.target_lang:
                    translated = clean_text
                    mt_ms = 0
                else:
                    translated, _, mt_ms = await self._translator.translate_one(
                        clean_text,
                        model_id=cfg.translation_model,
                        source_lang=src_lang,
                        target_lang=cfg.target_lang,
                        tamkun_style=cfg.tamkun_style,
                        is_manga=False,
                        use_context=False,
                        update_context=False,
                        priority=0,
                    )
                payload: dict[str, Any] = {
                    "id": utt_id,
                    "status": status,
                    "source_lang": src_lang,
                    "original": clean_text,
                    "translated": translated,
                    "latency_ms": {"asr": asr_ms, "translate": mt_ms},
                }
                self.latest_subtitle = payload
                self.latest_subtitle_ts = time.time()
                self.last_error = None
                await self._events.broadcast("subtitle_audio", payload)
                if status == "final":
                    self._history.add(
                        mode="audio",
                        source_lang=src_lang,
                        original=clean_text,
                        translated=translated,
                        ts=start_ts,
                        end_ts=time.time(),
                    )
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self.last_error = str(exc)[:200]

    def start(
        self,
        loop: asyncio.AbstractEventLoop,
        device_index: int | None = None,
        asr_engine: str | None = None,
    ) -> tuple[int, str]:
        self._load_vad()
        self._loop = loop
        if self._latest_queue is None:
            self._latest_queue = asyncio.Queue(maxsize=2)

        # Idempotent restart guard: avoid killing live WASAPI stream on repeated browser polls
        already_same_engine = asr_engine is None or asr_engine == self._active_engine
        already_same_dev = device_index is None or device_index == self.capture.device_index
        if self.capture.is_running and already_same_engine and already_same_dev:
            if self._worker_task is None or self._worker_task.done():
                self._worker_task = loop.create_task(self._worker())
            return (self.capture.device_index if self.capture.device_index is not None else 0), self._active_engine

        if asr_engine:
            self.set_engine(asr_engine)
        if self._worker_task is None or self._worker_task.done():
            self._worker_task = loop.create_task(self._worker())
        self.last_error = None
        dev_idx = self.capture.start(device_index, self._on_audio_chunk)
        return dev_idx, self._active_engine

    async def stop(self) -> None:
        self.capture.stop()
        if self._worker_task is not None and not self._worker_task.done():
            self._worker_task.cancel()
            try:
                await self._worker_task
            except asyncio.CancelledError:
                pass
        self._worker_task = None
