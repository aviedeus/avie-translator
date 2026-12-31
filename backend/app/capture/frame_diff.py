"""Adaptive edge frame-diff, 100ms stability gate, and RapidFuzz dedup cache."""

from __future__ import annotations

import time

import cv2
import numpy as np
from rapidfuzz import fuzz


class FrameStabilityGate:
    """Filters transient transitions and skips near-identical frames/text."""

    def __init__(
        self,
        edge_diff_threshold: float = 0.035,
        stability_ms: int = 100,
        dedup_ratio: float = 88.0,
    ) -> None:
        self._edge_diff_thr = edge_diff_threshold
        self._stability_sec = stability_ms / 1000.0
        self._dedup_ratio = dedup_ratio
        self._prev_edges: np.ndarray | None = None
        self._last_change_ts: float = 0.0
        self._pending_ocr: bool = False
        self._cached_text_by_video: dict[str, str] = {}
        self._cached_blocks_by_video: dict[str, list[dict]] = {}

    @staticmethod
    def _edge_signature(bgr: np.ndarray) -> np.ndarray:
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        small = cv2.resize(gray, (160, 48), interpolation=cv2.INTER_AREA)
        return cv2.Canny(small, 60, 160)

    def should_run_ocr(self, bgr: np.ndarray, now: float | None = None) -> bool:
        """Return True when image changed and remained stable for >= stability_ms."""
        ts = now if now is not None else time.monotonic()
        edges = self._edge_signature(bgr)
        if self._prev_edges is None:
            self._prev_edges = edges
            self._last_change_ts = ts
            self._pending_ocr = True
            return True

        diff = float(np.mean(np.abs(edges.astype(np.float32) - self._prev_edges.astype(np.float32))) / 255.0)
        self._prev_edges = edges
        if diff >= self._edge_diff_thr:
            self._last_change_ts = ts
            self._pending_ocr = True
            return False

        if self._pending_ocr and (ts - self._last_change_ts) >= self._stability_sec:
            self._pending_ocr = False
            return True
        return False

    def is_duplicate_text(self, video_id: str, new_text: str) -> bool:
        clean = (new_text or "").strip()
        prev = self._cached_text_by_video.get(video_id, "")
        if not clean and not prev:
            return True
        if not prev or not clean:
            return False
        ratio = fuzz.ratio(clean, prev)
        return ratio >= self._dedup_ratio

    def update_cache(self, video_id: str, text: str, blocks: list[dict]) -> None:
        self._cached_text_by_video[video_id] = (text or "").strip()
        self._cached_blocks_by_video[video_id] = blocks

    def get_cached_blocks(self, video_id: str) -> list[dict]:
        return self._cached_blocks_by_video.get(video_id, [])

    def reset(self, video_id: str | None = None) -> None:
        self._prev_edges = None
        self._pending_ocr = False
        if video_id is None:
            self._cached_text_by_video.clear()
            self._cached_blocks_by_video.clear()
        else:
            self._cached_text_by_video.pop(video_id, None)
            self._cached_blocks_by_video.pop(video_id, None)
