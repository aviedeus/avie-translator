"""Comic Text Detector (ONNXRuntime CPU) wrapper for bubble boxes & text masks."""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

from ..config import MANGA_MODELS_DIR


@dataclass
class DetectedBubble:
    bbox: tuple[int, int, int, int]  # (x, y, w, h)
    confidence: float
    is_vertical: bool


def _letterbox(img: np.ndarray, size: int = 1024) -> tuple[np.ndarray, float, int, int]:
    h, w = img.shape[:2]
    scale = min(size / max(1, w), size / max(1, h))
    nw = max(1, int(round(w * scale)))
    nh = max(1, int(round(h * scale)))
    resized = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR)
    canvas = np.zeros((size, size, 3), dtype=np.uint8)
    canvas[:nh, :nw] = resized
    return canvas, scale, nw, nh


def _nms_xywh(boxes: list[tuple[int, int, int, int]], scores: list[float], iou_thr: float = 0.45) -> list[int]:
    if not boxes:
        return []
    arr = np.array(
        [[x, y, x + w, y + h] for x, y, w, h in boxes], dtype=np.float32
    )
    sc = np.array(scores, dtype=np.float32)
    order = sc.argsort()[::-1]
    areas = (arr[:, 2] - arr[:, 0]) * (arr[:, 3] - arr[:, 1])
    keep: list[int] = []
    while order.size > 0:
        i = int(order[0])
        keep.append(i)
        if order.size == 1:
            break
        xx1 = np.maximum(arr[i, 0], arr[order[1:], 0])
        yy1 = np.maximum(arr[i, 1], arr[order[1:], 1])
        xx2 = np.minimum(arr[i, 2], arr[order[1:], 2])
        yy2 = np.minimum(arr[i, 3], arr[order[1:], 3])
        inter = np.maximum(0.0, xx2 - xx1) * np.maximum(0.0, yy2 - yy1)
        union = areas[i] + areas[order[1:]] - inter + 1e-6
        iou = inter / union
        order = order[1:][iou <= iou_thr]
    return keep


class ComicTextDetector:
    """Runs comic-text-detector.onnx on CPU returning bubble boxes and full-res text mask."""

    def __init__(self, model_path: Path = MANGA_MODELS_DIR / "comic-text-detector.onnx") -> None:
        self._model_path = model_path
        self._lock = threading.RLock()
        self._session = None
        self._input_name = ""
        self._output_names: list[str] = []

    def _load(self) -> None:
        if self._session is not None:
            return
        if not self._model_path.exists():
            raise FileNotFoundError(f"comic-text-detector.onnx missing: {self._model_path}")
        import onnxruntime as ort

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 8
        opts.inter_op_num_threads = 1
        self._session = ort.InferenceSession(
            str(self._model_path), sess_options=opts, providers=["CPUExecutionProvider"]
        )
        self._input_name = self._session.get_inputs()[0].name
        self._output_names = [o.name for o in self._session.get_outputs()]

    def detect(
        self, bgr: np.ndarray, conf_thr: float = 0.35
    ) -> tuple[list[DetectedBubble], np.ndarray, int]:
        """Return (bubbles, full_res_mask_uint8_0_255, detect_ms)."""
        t0 = time.perf_counter()
        orig_h, orig_w = bgr.shape[:2]
        canvas, scale, nw, nh = _letterbox(bgr, 1024)
        rgb = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
        inp = np.transpose(rgb, (2, 0, 1))[None, ...]

        with self._lock:
            self._load()
            assert self._session is not None
            outputs = self._session.run(None, {self._input_name: inp})

        # Outputs from mayocream/comic-text-detector-onnx:
        # blks: [1, N, 7] (cx, cy, w, h, obj_conf, cls0, cls1)
        # mask: [1, 1, 1024, 1024] text segmentation probability map
        # lines_map: [1, 2, 1024, 1024] (optional)
        blks_out = None
        mask_out = None
        for out in outputs:
            if out.ndim == 3 and out.shape[-1] >= 6:
                blks_out = out
            elif out.ndim == 4 and out.shape[1] == 1:
                mask_out = out

        mask_full = np.zeros((orig_h, orig_w), dtype=np.uint8)
        if mask_out is not None:
            m = mask_out[0, 0, :nh, :nw]
            m = np.clip(m, 0.0, 1.0)
            m_u8 = (m > 0.35).astype(np.uint8) * 255
            mask_full = cv2.resize(m_u8, (orig_w, orig_h), interpolation=cv2.INTER_NEAREST)

        raw_boxes: list[tuple[int, int, int, int]] = []
        raw_scores: list[float] = []
        if blks_out is not None:
            preds = blks_out[0]
            obj_conf = preds[:, 4]
            valid = preds[obj_conf > conf_thr]
            for row in valid:
                cx, cy, bw, bh = row[0], row[1], row[2], row[3]
                score = float(row[4] * max(row[5], row[6]) if row.shape[0] >= 7 else row[4])
                if score < conf_thr:
                    continue
                x1 = max(0, int(round((cx - bw * 0.5) / scale)))
                y1 = max(0, int(round((cy - bh * 0.5) / scale)))
                x2 = min(orig_w, int(round((cx + bw * 0.5) / scale)))
                y2 = min(orig_h, int(round((cy + bh * 0.5) / scale)))
                if x2 - x1 < 8 or y2 - y1 < 8:
                    continue
                raw_boxes.append((x1, y1, x2 - x1, y2 - y1))
                raw_scores.append(score)

        keep = _nms_xywh(raw_boxes, raw_scores, iou_thr=0.45)
        bubbles: list[DetectedBubble] = []
        for idx in keep:
            x, y, bw, bh = raw_boxes[idx]
            is_vert = bh > bw * 1.15
            bubbles.append(DetectedBubble(bbox=(x, y, bw, bh), confidence=round(raw_scores[idx], 3), is_vertical=is_vert))

        # Fallback: derive boxes from connected components of mask if YOLO head returned none
        if not bubbles and np.any(mask_full):
            dilated = cv2.dilate(mask_full, cv2.getStructuringElement(cv2.MORPH_RECT, (11, 11)), iterations=1)
            n_lbl, _, stats, _ = cv2.connectedComponentsWithStats(dilated)
            for lbl in range(1, n_lbl):
                x, y, bw, bh, area = stats[lbl]
                if area < 150 or bw < 12 or bh < 12:
                    continue
                bubbles.append(DetectedBubble(bbox=(int(x), int(y), int(bw), int(bh)), confidence=0.75, is_vertical=bh > bw * 1.15))

        elapsed_ms = int(round((time.perf_counter() - t0) * 1000))
        return bubbles, mask_full, elapsed_ms
