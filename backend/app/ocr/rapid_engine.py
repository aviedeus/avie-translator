"""Offline CPU RapidOCR (PP-OCRv5) wrapper with CJK vertical/horizontal sorting."""

from __future__ import annotations

import re
import threading
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from ..config import RAPIDOCR_DIR
from .image_utils import sample_text_colors

_CJK_RE = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]")
_VI_DIACRITICS_RE = re.compile(
    r"[ăâđêôơưĂÂĐÊÔƠƯàáạảãầấậẩẫằắặẳẵèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ]"
)
_PROMO_URL_RE = re.compile(
    r"(https?://|www\.|\b[\w-]+\.(com|cc|net|org|tv|xyz|vip|app|cn|io|me|info)\b)",
    re.IGNORECASE,
)
_WATERMARK_RE = re.compile(
    r"^(AI生成|AI制作|AI合成|AI|HD|4K|1080P|720P|VIP|原创|短剧|广告|AD|黄果短剧|抖音|快手)$",
    re.IGNORECASE,
)
_LATIN_WORD_RE = re.compile(r"[A-Za-z]{3,}")
_SENTENCE_PUNCT_RE = re.compile(r"[.?!]")


_NUMERIC_OR_TIME_RE = re.compile(
    r"^[\s\d:.,/\-+%#@()\[\]|·•~`!?*$€¥£₫°]+$|^\d{1,2}:\d{2}(\s*[AP]M)?$|^\d+[dhms]$",
    re.IGNORECASE,
)


def _is_non_translatable_ui_token(text: str) -> bool:
    s = (text or "").strip()
    if not s:
        return True
    if _NUMERIC_OR_TIME_RE.match(s):
        return True
    if not _CJK_RE.search(s) and len(re.sub(r"[^A-Za-z\u00C0-\u024F\u1E00-\u1EFF]", "", s)) <= 1:
        return True
    return False


def _is_likely_vietnamese_only(text: str) -> bool:
    if _CJK_RE.search(text):
        return False
    return bool(_VI_DIACRITICS_RE.search(text))


def _is_tiny_latin_noise(text: str) -> bool:
    s = (text or "").strip()
    if not s or _CJK_RE.search(s):
        return False
    compact = re.sub(r"\s+", "", s)
    if not compact:
        return True
    if len(compact) <= 4 and not _SENTENCE_PUNCT_RE.search(s):
        return True
    tokens = s.split()
    if len(tokens) >= 2 and len(compact) <= 7:
        if any(len(tok) == 1 and tok not in ("I", "a") for tok in tokens):
            return True
    return False


def _collapse_dual_language_blocks(blocks: list[dict], source_lang: str = "auto") -> list[dict]:
    """Merge vertically stacked dual-language hardsub pairs (CJK + Latin) into one cover bbox.

    The merged bbox spans both original subtitle lines so the dark mask hides both cleanly,
    while ``original`` keeps only ONE language (EN when source_lang == 'en', otherwise CJK).
    """
    if len(blocks) < 2:
        return blocks

    used = [False] * len(blocks)
    merged: list[dict] = []

    def _classify(blk: dict) -> tuple[bool, bool]:
        txt = str(blk.get("original") or "")
        return bool(_CJK_RE.search(txt)), bool(_LATIN_WORD_RE.search(txt))

    for i, a in enumerate(blocks):
        if used[i]:
            continue
        a_cjk, a_lat = _classify(a)
        ax1, ay1, aw, ah = a["bbox"]
        ax2, ay2 = ax1 + aw, ay1 + ah
        anx, any_, anw, anh = a["bbox_norm"]
        any2 = any_ + anh
        ancx = anx + anw * 0.5

        paired_idx = -1
        for j in range(i + 1, len(blocks)):
            if used[j]:
                continue
            b = blocks[j]
            b_cjk, b_lat = _classify(b)
            is_dual = (a_cjk and not b_cjk and b_lat) or (b_cjk and not a_cjk and a_lat)
            if not is_dual:
                continue
            bnx, bny, bnw, bnh = b["bbox_norm"]
            bny2 = bny + bnh
            bncx = bnx + bnw * 0.5
            v_gap = max(any_, bny) - min(any2, bny2)
            max_h = max(anh, bnh, 0.01)
            if v_gap > max_h * 2.4:
                continue
            h_overlap = min(anx + anw, bnx + bnw) - max(anx, bnx)
            if not (h_overlap > 0 or abs(ancx - bncx) <= 0.25):
                continue
            paired_idx = j
            break

        if paired_idx == -1:
            used[i] = True
            merged.append(a)
            continue

        b = blocks[paired_idx]
        used[i] = True
        used[paired_idx] = True

        b_cjk, _ = _classify(b)
        cjk_blk = a if a_cjk else b
        lat_blk = b if a_cjk else a
        chosen = lat_blk if source_lang == "en" else cjk_blk

        bx1, by1, bw, bh = b["bbox"]
        bx2, by2 = bx1 + bw, by1 + bh
        mx1, my1 = min(ax1, bx1), min(ay1, by1)
        mx2, my2 = max(ax2, bx2), max(ay2, by2)
        bnx, bny, bnw, bnh = b["bbox_norm"]
        mnx1, mny1 = min(anx, bnx), min(any_, bny)
        mnx2, mny2 = max(anx + anw, bnx + bnw), max(any2, bny + bnh)

        merged.append(
            {
                **chosen,
                "bbox": [mx1, my1, max(1, mx2 - mx1), max(1, my2 - my1)],
                "bbox_norm": [
                    round(mnx1, 5),
                    round(mny1, 5),
                    round(max(0.0, mnx2 - mnx1), 5),
                    round(max(0.0, mny2 - mny1), 5),
                ],
                "confidence": round(max(float(a["confidence"]), float(b["confidence"])), 3),
            }
        )

    merged.sort(key=lambda blk: blk["bbox_norm"][1])
    for idx, blk in enumerate(merged, start=1):
        blk["id"] = f"b{idx}"
    return merged


def _is_watermark_or_promo(text: str) -> bool:
    s = (text or "").strip()
    if not s:
        return True
    if _PROMO_URL_RE.search(s):
        return True
    compact = re.sub(r"[\s·•\-_:|/]+", "", s)
    if _WATERMARK_RE.match(compact):
        return True
    return False


@dataclass
class OcrLine:
    text: str
    bbox: tuple[int, int, int, int]  # (x, y, w, h)
    confidence: float


class RapidOcrEngine:
    """Runs RapidOCR PP-OCRv5 strictly on CPU ONNXRuntime using local cached models."""

    def __init__(self, model_dir: Path = RAPIDOCR_DIR) -> None:
        self._model_dir = model_dir
        self._lock = threading.RLock()
        self._engine = None
        self.last_ocr_ms: int = 0

    def _load(self) -> None:
        if self._engine is not None:
            return
        from rapidocr import EngineType, ModelType, OCRVersion, RapidOCR

        det_path = self._model_dir / "ch_PP-OCRv5_det_mobile.onnx"
        rec_path = self._model_dir / "ch_PP-OCRv5_rec_mobile.onnx"

        params: dict[str, object] = {
            "Global.use_cls": False,
            "Det.engine_type": EngineType.ONNXRUNTIME,
            "Rec.engine_type": EngineType.ONNXRUNTIME,
            "EngineConfig.onnxruntime.use_cuda": False,
            "EngineConfig.onnxruntime.intra_op_num_threads": 4,
            "EngineConfig.onnxruntime.inter_op_num_threads": 1,
        }
        if det_path.exists() and rec_path.exists():
            params["Det.ocr_version"] = OCRVersion.PPOCRV5
            params["Rec.ocr_version"] = OCRVersion.PPOCRV5
            params["Det.model_type"] = ModelType.MOBILE
            params["Rec.model_type"] = ModelType.MOBILE
            params["Det.model_path"] = str(det_path)
            params["Rec.model_path"] = str(rec_path)
        else:
            # Fall back to the pre-bundled PP-OCRv6 local wheels (still 100% offline)
            import rapidocr as _ro

            bundled = Path(_ro.__file__).parent / "models"
            b_det = bundled / "PP-OCRv6_det_small.onnx"
            b_rec = bundled / "PP-OCRv6_rec_small.onnx"
            b_cls = bundled / "ch_ppocr_mobile_v2.0_cls_mobile.onnx"
            if b_det.exists() and b_rec.exists():
                params["Det.model_path"] = str(b_det)
                params["Rec.model_path"] = str(b_rec)
                if b_cls.exists():
                    params["Cls.model_path"] = str(b_cls)

        self._engine = RapidOCR(params=params)

    def recognize(self, bgr: np.ndarray) -> tuple[list[OcrLine], int]:
        """Run OCR on a BGR numpy image. Returns (lines, latency_ms)."""
        if bgr is None or bgr.size == 0:
            return [], 0
        t0 = time.perf_counter()
        with self._lock:
            self._load()
            assert self._engine is not None
            result = self._engine(bgr)
        elapsed_ms = int(round((time.perf_counter() - t0) * 1000))
        self.last_ocr_ms = elapsed_ms

        lines: list[OcrLine] = []
        boxes = getattr(result, "boxes", None)
        txts = getattr(result, "txts", None)
        scores = getattr(result, "scores", None)
        if boxes is None or txts is None:
            return lines, elapsed_ms

        h_img, w_img = bgr.shape[:2]
        for idx, (box, text) in enumerate(zip(boxes, txts)):
            clean = (text or "").strip()
            if not clean:
                continue
            pts = np.asarray(box, dtype=np.float32)
            x1 = max(0, int(np.floor(pts[:, 0].min())))
            y1 = max(0, int(np.floor(pts[:, 1].min())))
            x2 = min(w_img, int(np.ceil(pts[:, 0].max())))
            y2 = min(h_img, int(np.ceil(pts[:, 1].max())))
            bw = max(1, x2 - x1)
            bh = max(1, y2 - y1)
            conf = float(scores[idx]) if scores is not None and idx < len(scores) else 0.9
            if conf < 0.35:
                continue
            lines.append(OcrLine(text=clean, bbox=(x1, y1, bw, bh), confidence=round(conf, 3)))
        return lines, elapsed_ms

    def recognize_blocks(
        self,
        bgr: np.ndarray,
        subtitle_only: bool = True,
        crop_y_range: tuple[float, float] | None = None,
        source_lang: str = "auto",
        skip_vietnamese: bool = False,
    ) -> tuple[list[dict], int]:
        """Recognize subtitle lines and group close horizontal lines into tight blocks.

        When ``subtitle_only`` is True (default for video frames), rejects giant
        background calligraphy/logos, corner watermarks/info cards, small side badges,
        fragmented Latin cover-art noise, and already-Vietnamese lines, prevents merging
        distant lines or mixed CJK+Latin dual-sub lines, and collapses stacked dual-sub
        pairs into one unified cover bbox with one chosen source language.
        """
        lines, ms = self.recognize(bgr)
        if not lines:
            return [], ms
        h_img, w_img = bgr.shape[:2]

        use_crop = False
        y0, y1, span = 0.0, 1.0, 1.0
        if crop_y_range is not None and len(crop_y_range) == 2:
            cy0, cy1 = float(crop_y_range[0]), float(crop_y_range[1])
            if 0.0 <= cy0 < cy1 <= 1.0 and (cy1 - cy0) >= 0.1:
                use_crop = True
                y0, y1, span = cy0, cy1, cy1 - cy0

        full_h = (h_img / span) if use_crop else float(h_img)

        def _map_y(py: float) -> float:
            if not use_crop:
                return py / max(1.0, float(h_img))
            return y0 + (py / max(1.0, float(h_img))) * span

        def _map_h(ph: float) -> float:
            if not use_crop:
                return ph / max(1.0, float(h_img))
            return (ph / max(1.0, float(h_img))) * span

        if subtitle_only:
            filtered: list[OcrLine] = []
            min_line_h = max(10.0, full_h * 0.015)
            max_line_h = full_h * 0.115
            for ln in lines:
                x, y, bw, bh = ln.bbox
                y2 = y + bh
                cx = x + bw * 0.5

                if bh < min_line_h or bh > max_line_h:
                    continue
                # Reject domain/URL promo banners & static video watermarks
                if _is_watermark_or_promo(ln.text):
                    continue
                # Reject already-Vietnamese lines (no CJK characters)
                if _is_likely_vietnamese_only(ln.text):
                    continue
                # Reject tiny fragmented Latin cover-art noise ("Ho u", "w o", "en")
                if _is_tiny_latin_noise(ln.text):
                    continue
                # Reject tiny side watermarks in extreme lower corners (e.g., "AI生成", logo tags)
                if (
                    bw < w_img * 0.16
                    and (cx < w_img * 0.18 or cx > w_img * 0.82)
                    and len(ln.text.strip()) <= 5
                ):
                    continue
                if use_crop:
                    ny1 = _map_y(float(y))
                    ny2 = _map_y(float(y2))
                    if not (ny1 >= 0.52 and ny2 <= 0.99):
                        continue
                else:
                    # Restrict strictly to lower subtitle band (never touch top promo banners / player chrome)
                    if not (y >= h_img * 0.58 and y2 <= h_img * 0.96):
                        continue
                filtered.append(ln)
            lines = filtered
            if not lines:
                return [], ms
        elif skip_vietnamese:
            filtered_full: list[OcrLine] = []
            for ln in lines:
                if _is_non_translatable_ui_token(ln.text):
                    continue
                if source_lang == "auto" and _is_likely_vietnamese_only(ln.text):
                    continue
                filtered_full.append(ln)
            lines = filtered_full
            if not lines:
                return [], ms

        # Sort top-to-bottom, left-to-right
        lines.sort(key=lambda ln: (ln.bbox[1], ln.bbox[0]))

        # Group lines tightly: similar font height, small vertical gap, aligned horizontally
        groups: list[list[OcrLine]] = []
        for ln in lines:
            x, y, bw, bh = ln.bbox
            cx = x + bw * 0.5
            ln_cjk = bool(_CJK_RE.search(ln.text))
            ln_lat = bool(_LATIN_WORD_RE.search(ln.text))
            placed = False
            for grp in groups:
                gx1 = min(g.bbox[0] for g in grp)
                gy1 = min(g.bbox[1] for g in grp)
                gx2 = max(g.bbox[0] + g.bbox[2] for g in grp)
                gy2 = max(g.bbox[1] + g.bbox[3] for g in grp)
                gcx = (gx1 + gx2) * 0.5
                avg_h = sum(g.bbox[3] for g in grp) / len(grp)
                min_h = min(bh, avg_h)
                max_h = max(bh, avg_h)

                if subtitle_only:
                    # Do NOT merge a CJK line with a Latin-only line in the same group
                    # so _collapse_dual_language_blocks can merge their bbox and keep ONE language.
                    grp_cjk = any(_CJK_RE.search(g.text) for g in grp)
                    grp_lat = any(_LATIN_WORD_RE.search(g.text) for g in grp)
                    if (ln_cjk and not grp_cjk and grp_lat) or (grp_cjk and not ln_cjk and ln_lat):
                        continue
                    if max_h / max(1.0, min_h) > 1.55:
                        continue
                    v_gap = y - gy2
                    if not (-min_h * 0.35 <= v_gap <= min_h * 0.55):
                        continue
                    h_overlap = min(x + bw, gx2) - max(x, gx1)
                    if not (h_overlap > 0 or abs(cx - gcx) <= w_img * 0.22):
                        continue
                    new_total_nh = _map_h(float(max(gy2, y + bh) - min(gy1, y)))
                    if new_total_nh > (0.22 if use_crop else 0.18):
                        continue
                    grp.append(ln)
                    placed = True
                    break
                else:
                    v_gap = y - gy2
                    h_overlap = min(x + bw, gx2) - max(x, gx1)
                    same_row = abs(y - gy1) <= min_h * 0.55 and -min_h * 0.3 <= (x - gx2) <= max_h * 1.6
                    stacked_para = (
                        max_h / max(1.0, min_h) <= 1.65
                        and -min_h * 0.35 <= v_gap <= max_h * 0.65
                        and h_overlap > 0
                        and abs(x - gx1) <= max(w_img * 0.28, max_h * 4.5)
                    )
                    if same_row or stacked_para:
                        grp.append(ln)
                        placed = True
                        break
            if not placed:
                groups.append([ln])

        blocks: list[dict] = []
        block_idx = 0
        for grp in groups:
            grp.sort(key=lambda ln: (ln.bbox[1] // max(1, ln.bbox[3] // 2), ln.bbox[0]))
            x1 = min(g.bbox[0] for g in grp)
            y1 = min(g.bbox[1] for g in grp)
            x2 = max(g.bbox[0] + g.bbox[2] for g in grp)
            y2 = max(g.bbox[1] + g.bbox[3] for g in grp)
            bw = max(1, x2 - x1)
            bh = max(1, y2 - y1)
            nw = bw / max(1.0, float(w_img))
            nh = _map_h(float(bh))
            if subtitle_only and (nh > (0.22 if use_crop else 0.20) or (nw * nh) > (0.24 if use_crop else 0.22)):
                continue
            text = " ".join(g.text for g in grp).strip()
            if subtitle_only and _is_tiny_latin_noise(text):
                continue
            conf = round(sum(g.confidence for g in grp) / len(grp), 3)
            bg_color, text_color = sample_text_colors(bgr, (x1, y1, bw, bh), with_alpha=True)
            block_idx += 1
            blocks.append(
                {
                    "id": f"b{block_idx}",
                    "bbox": [x1, y1, bw, bh],
                    "bbox_norm": [
                        round(x1 / max(1.0, float(w_img)), 5),
                        round(_map_y(float(y1)), 5),
                        round(nw, 5),
                        round(nh, 5),
                    ],
                    "original": text,
                    "translated": "",
                    "bg_color": bg_color,
                    "text_color": text_color,
                    "confidence": conf,
                }
            )
        if subtitle_only and len(blocks) > 1:
            # Non-overlapping suppression (NMS): drop smaller/lower-confidence overlapping boxes
            blocks.sort(
                key=lambda b: (b["confidence"], b["bbox"][2] * b["bbox"][3]),
                reverse=True,
            )
            kept: list[dict] = []
            for cand in blocks:
                cx1, cy1, cw, ch = cand["bbox"]
                cx2, cy2 = cx1 + cw, cy1 + ch
                c_area = float(cw * ch)
                overlaps = False
                for ex in kept:
                    ex1, ey1, ew, eh = ex["bbox"]
                    ex2, ey2 = ex1 + ew, ey1 + eh
                    ix = max(0, min(cx2, ex2) - max(cx1, ex1))
                    iy = max(0, min(cy2, ey2) - max(cy1, ey1))
                    inter = float(ix * iy)
                    min_area = max(1.0, min(c_area, float(ew * eh)))
                    ratio = inter / min_area
                    if ratio <= 0.15:
                        continue
                    # Keep vertically stacked CJK + Latin dual-language pairs that only slightly
                    # overlap so _collapse_dual_language_blocks can merge their unified bbox.
                    c_txt = str(cand.get("original") or "")
                    e_txt = str(ex.get("original") or "")
                    c_cjk, c_lat = bool(_CJK_RE.search(c_txt)), bool(_LATIN_WORD_RE.search(c_txt))
                    e_cjk, e_lat = bool(_CJK_RE.search(e_txt)), bool(_LATIN_WORD_RE.search(e_txt))
                    is_dual_pair = (c_cjk and not e_cjk and e_lat) or (e_cjk and not c_cjk and c_lat)
                    if is_dual_pair:
                        c_cy = cy1 + ch * 0.5
                        e_cy = ey1 + eh * 0.5
                        if ratio < 0.55 and abs(c_cy - e_cy) >= min(ch, eh) * 0.45:
                            continue
                    overlaps = True
                    break
                if not overlaps:
                    kept.append(cand)
            # Collapse stacked CJK + EN dual-language hardsub pairs into 1 cover bbox & 1 source text
            kept.sort(key=lambda b: b["bbox"][1])
            kept = _collapse_dual_language_blocks(kept, source_lang=source_lang)
            # Keep at most 2 tight subtitle blocks, ordered top-to-bottom
            kept = kept[:2]
            for idx, b in enumerate(kept, start=1):
                b["id"] = f"b{idx}"
            blocks = kept
        return blocks, ms

    def recognize_manga_bubble(self, crop_bgr: np.ndarray, is_vertical: bool) -> tuple[str, int]:
        """OCR a single manga bubble crop with vertical RTL-TTB column sorting."""
        lines, ms = self.recognize(crop_bgr)
        if not lines:
            return "", ms
        if is_vertical:
            # Sort vertical Japanese/Chinese columns Right-to-Left, then Top-to-Bottom
            lines.sort(key=lambda ln: (-(ln.bbox[0] + ln.bbox[2] * 0.5), ln.bbox[1]))
            return "".join(ln.text for ln in lines).strip(), ms
        lines.sort(key=lambda ln: (ln.bbox[1], ln.bbox[0]))
        return " ".join(ln.text for ln in lines).strip(), ms
