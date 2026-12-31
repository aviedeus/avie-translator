"""External desktop app video capture + OCR + motion detection loop."""

from __future__ import annotations

import asyncio
import threading
import time
from typing import Callable

import numpy as np

from ..config import ConfigManager
from ..events import EventHub
from ..history import HistoryStore
from ..ocr.rapid_engine import RapidOcrEngine
from ..translate.router import TranslationRouter
from .frame_diff import FrameStabilityGate
from .motion_detector import TemporalMotionDetector


class ExternalVideoOverlayLoop:
    """Captures external desktop video or manual ROI via mss and emits motion_video_rect & subtitle_video_ocr."""

    _VIDEO_STRIP_Y0 = 0.58
    _VIDEO_STRIP_Y1 = 0.98

    def __init__(
        self,
        config_mgr: ConfigManager,
        ocr: RapidOcrEngine,
        translator: TranslationRouter,
        events: EventHub,
        history: HistoryStore,
    ) -> None:
        self._config_mgr = config_mgr
        self._ocr = ocr
        self._translator = translator
        self._events = events
        self._history = history
        self._stop_evt = threading.Event()
        self._thread: threading.Thread | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._auto_motion = True
        self._roi: list[int] | None = None
        self._enable_ocr = True
        self._scale_factor = 1.0
        self._motion = TemporalMotionDetector()
        self._gate = FrameStabilityGate(stability_ms=100, dedup_ratio=88.0)

    @property
    def is_running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def start(
        self,
        loop: asyncio.AbstractEventLoop,
        auto_motion_detect: bool = True,
        roi: list[int] | None = None,
        enable_ocr: bool = True,
        scale_factor: float = 1.0,
    ) -> None:
        self.stop()
        self._loop = loop
        self._auto_motion = auto_motion_detect
        self._roi = roi
        self._enable_ocr = enable_ocr
        self._scale_factor = max(0.5, min(4.0, float(scale_factor or 1.0)))
        self._stop_evt.clear()
        self._motion.reset()
        self._gate.reset("external")
        self._thread = threading.Thread(target=self._run, name="external-video-ocr", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop_evt.set()
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=3.0)
        self._thread = None

    def _run(self) -> None:
        import mss

        last_rect: list[int] | None = None
        last_motion_emit = 0.0
        had_blocks = False
        scale = self._scale_factor

        with mss.mss() as sct:
            mon = sct.monitors[1] if len(sct.monitors) > 1 else sct.monitors[0]
            mon_left = int(mon["left"])
            mon_top = int(mon["top"])
            mon_w = int(mon["width"])
            mon_h = int(mon["height"])

            while not self._stop_evt.is_set():
                t0 = time.monotonic()
                try:
                    is_manual_roi = bool(self._roi and len(self._roi) == 4)
                    if is_manual_roi and self._roi is not None:
                        rx, ry, rw, rh = self._roi
                        # Convert logical DIP ROI -> physical mss pixels
                        px = max(mon_left, min(mon_left + mon_w - 32, mon_left + int(round(rx * scale))))
                        py = max(mon_top, min(mon_top + mon_h - 32, mon_top + int(round(ry * scale))))
                        pw = max(32, min(mon_left + mon_w - px, int(round(rw * scale))))
                        ph = max(32, min(mon_top + mon_h - py, int(round(rh * scale))))
                        phys_rect: list[int] | None = [px, py, pw, ph]
                        logical_rect: list[int] | None = [int(rx), int(ry), int(rw), int(rh)]
                    else:
                        raw = sct.grab(mon)
                        full_bgr = np.asarray(raw)[:, :, :3]
                        if self._auto_motion:
                            det_rect, conf = self._motion.update(full_bgr)
                            if det_rect is not None:
                                phys_rect = [
                                    mon_left + det_rect[0],
                                    mon_top + det_rect[1],
                                    det_rect[2],
                                    det_rect[3],
                                ]
                                logical_rect = [
                                    int(round(det_rect[0] / scale)),
                                    int(round(det_rect[1] / scale)),
                                    int(round(det_rect[2] / scale)),
                                    int(round(det_rect[3] / scale)),
                                ]
                            else:
                                phys_rect = None
                                logical_rect = None
                            now = time.monotonic()
                            if logical_rect != last_rect or (now - last_motion_emit) > 1.0:
                                last_rect = logical_rect
                                last_motion_emit = now
                                self._events.broadcast_threadsafe(
                                    "motion_video_rect",
                                    {"rect": logical_rect, "confidence": conf},
                                )
                        else:
                            phys_rect = [mon_left, mon_top, mon_w, mon_h]
                            logical_rect = [
                                0,
                                0,
                                int(round(mon_w / scale)),
                                int(round(mon_h / scale)),
                            ]

                    if self._enable_ocr and phys_rect is not None and logical_rect is not None:
                        vx, vy, vw, vh = phys_rect
                        if is_manual_roi:
                            # Manual ROI: capture the ENTIRE selected region (Telegram, Discord, VN, game UI, sub bar)
                            region = {"left": vx, "top": vy, "width": max(32, vw), "height": max(32, vh)}
                        else:
                            # Auto-motion video: capture bottom 40% strip (0.58..0.98) and map via crop_y_range
                            sy = vy + int(vh * self._VIDEO_STRIP_Y0)
                            sh = max(32, int(vh * (self._VIDEO_STRIP_Y1 - self._VIDEO_STRIP_Y0)))
                            sh = min(sh, max(32, mon_top + mon_h - sy))
                            region = {"left": vx, "top": sy, "width": max(32, vw), "height": sh}

                        sub_raw = sct.grab(region)
                        sub_bgr = np.asarray(sub_raw)[:, :, :3]

                        if self._gate.should_run_ocr(sub_bgr):
                            cfg = self._config_mgr.get()
                            if is_manual_roi:
                                blocks, ocr_ms = self._ocr.recognize_blocks(
                                    sub_bgr,
                                    subtitle_only=False,
                                    crop_y_range=None,
                                    source_lang=cfg.source_lang,
                                    skip_vietnamese=True,
                                )
                            else:
                                blocks, ocr_ms = self._ocr.recognize_blocks(
                                    sub_bgr,
                                    subtitle_only=True,
                                    crop_y_range=(self._VIDEO_STRIP_Y0, self._VIDEO_STRIP_Y1),
                                    source_lang=cfg.source_lang,
                                )

                            joined = " ".join(b["original"] for b in blocks).strip()
                            if not blocks:
                                if had_blocks:
                                    had_blocks = False
                                    self._gate.update_cache("external", "", [])
                                    self._events.broadcast_threadsafe(
                                        "subtitle_video_ocr",
                                        {
                                            "video_rect": logical_rect,
                                            "is_roi": is_manual_roi,
                                            "blocks": [],
                                            "latency_ms": {"ocr": ocr_ms, "translate": 0},
                                        },
                                    )
                            elif not self._gate.is_duplicate_text("external", joined):
                                loop = self._loop
                                translate_ms = 0
                                if loop and not loop.is_closed():
                                    fut = asyncio.run_coroutine_threadsafe(
                                        self._translator.translate_batch(
                                            [b["original"] for b in blocks],
                                            model_id=cfg.translation_model,
                                            source_lang=cfg.source_lang,
                                            target_lang=cfg.target_lang,
                                            tamkun_style=cfg.tamkun_style,
                                            is_manga=False,
                                            uncensored_slang=cfg.uncensored_slang_mode,
                                            update_context=False,
                                            use_context=False,
                                            priority=0,
                                        ),
                                        loop,
                                    )
                                    try:
                                        trs, langs, translate_ms = fut.result(timeout=20.0)
                                        for b, tr in zip(blocks, trs):
                                            b["translated"] = tr
                                        src_lang = langs[0] if langs else "auto"
                                        self._history.add(
                                            mode="video_ocr",
                                            source_lang=src_lang,
                                            original=joined,
                                            translated=" ".join(trs).strip(),
                                        )
                                    except Exception:
                                        pass

                                # Keep bbox in logical rect coords; bbox_norm is already normalized to full rect
                                y_off = 0 if is_manual_roi else int(vh * self._VIDEO_STRIP_Y0)
                                for b in blocks:
                                    bx, by, bw, bh = b["bbox"]
                                    b["bbox"] = [
                                        int(round(bx / scale)),
                                        int(round((by + y_off) / scale)),
                                        max(1, int(round(bw / scale))),
                                        max(1, int(round(bh / scale))),
                                    ]
                                had_blocks = True
                                self._gate.update_cache("external", joined, blocks)
                                self._events.broadcast_threadsafe(
                                    "subtitle_video_ocr",
                                    {
                                        "video_rect": logical_rect,
                                        "is_roi": is_manual_roi,
                                        "blocks": blocks,
                                        "latency_ms": {"ocr": ocr_ms, "translate": translate_ms},
                                    },
                                )
                except Exception:
                    pass
                elapsed = time.monotonic() - t0
                sleep_s = max(0.05, 0.22 - elapsed)
                self._stop_evt.wait(sleep_s)
