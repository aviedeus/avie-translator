"""Desktop Temporal Motion Video Detector (3-frame motion energy bbox)."""

from __future__ import annotations

from collections import deque

import cv2
import numpy as np


class TemporalMotionDetector:
    """Detects moving rectangular video regions across 3 consecutive downscaled frames."""

    def __init__(self, target_width: int = 320, min_area_ratio: float = 0.04) -> None:
        self._target_w = target_width
        self._min_area_ratio = min_area_ratio
        self._frames: deque[np.ndarray] = deque(maxlen=3)
        self._ema_rect: np.ndarray | None = None

    def reset(self) -> None:
        self._frames.clear()
        self._ema_rect = None

    def update(self, bgr: np.ndarray) -> tuple[list[int] | None, float]:
        """Feed a full-screen BGR frame. Returns (rect [x,y,w,h] or None, confidence 0..1)."""
        h, w = bgr.shape[:2]
        scale = self._target_w / max(1, w)
        sw = max(1, int(round(w * scale)))
        sh = max(1, int(round(h * scale)))
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        small = cv2.resize(gray, (sw, sh), interpolation=cv2.INTER_AREA)
        self._frames.append(small)

        if len(self._frames) < 3:
            return None, 0.0

        f0, f1, f2 = self._frames
        d1 = cv2.absdiff(f1, f0)
        d2 = cv2.absdiff(f2, f1)
        # 3-frame temporal intersection suppresses one-shot cursor/UI flickers
        _, m1 = cv2.threshold(d1, 10, 255, cv2.THRESH_BINARY)
        _, m2 = cv2.threshold(d2, 10, 255, cv2.THRESH_BINARY)
        k_small = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))
        # Dilate slightly before intersecting so fast-moving video objects overlap across 3 frames
        mask = cv2.bitwise_and(cv2.dilate(m1, k_small, iterations=2), cv2.dilate(m2, k_small, iterations=2))
        kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (11, 11))
        mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)
        mask = cv2.dilate(mask, kernel, iterations=1)

        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        if not contours:
            self._ema_rect = None
            return None, 0.0

        # Merge significant motion blobs into the dominant video bounding box
        sig = [c for c in contours if cv2.contourArea(c) >= (sw * sh * 0.004)]
        if not sig:
            return None, 0.0
        xs, ys, x2s, y2s = [], [], [], []
        for c in sig:
            cx, cy, cw, ch = cv2.boundingRect(c)
            xs.append(cx)
            ys.append(cy)
            x2s.append(cx + cw)
            y2s.append(cy + ch)
        bx, by = min(xs), min(ys)
        bw, bh = max(x2s) - bx, max(y2s) - by
        area_ratio = (bw * bh) / float(sw * sh)
        if area_ratio < self._min_area_ratio:
            return None, 0.0
        # Clamp unrealistic thin strips (e.g. scrolling ticker)
        aspect = bw / max(1.0, bh)
        if aspect < 0.45 or aspect > 4.2:
            return None, 0.0

        rect_full = np.array(
            [bx / scale, by / scale, bw / scale, bh / scale], dtype=np.float32
        )
        if self._ema_rect is None:
            self._ema_rect = rect_full
        else:
            # Smooth jitter with EMA
            self._ema_rect = 0.7 * self._ema_rect + 0.3 * rect_full

        rx, ry, rw, rh = [int(round(v)) for v in self._ema_rect]
        rx = max(0, min(w - 1, rx))
        ry = max(0, min(h - 1, ry))
        rw = max(1, min(w - rx, rw))
        rh = max(1, min(h - ry, rh))

        # Confidence combines energy density and relative area
        fill_density = float(np.mean(mask[by : by + bh, bx : bx + bw]) / 255.0)
        conf = round(min(0.99, max(0.35, 0.45 * fill_density + 0.55 * min(1.0, area_ratio * 4.0))), 2)
        return [rx, ry, rw, rh], conf
