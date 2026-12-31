"""Full Koharu-style Manga / Webtoon translation pipeline."""

from __future__ import annotations

import time
from typing import Any

import numpy as np

from ..ocr.image_utils import decode_base64_image, encode_image_base64, sample_text_colors
from ..ocr.rapid_engine import RapidOcrEngine
from ..translate.router import TranslationRouter
from .detector import ComicTextDetector, DetectedBubble
from .inpainter import SmartHybridInpainter


def _compute_slices(height: int, width: int, slice_webtoon: bool) -> list[tuple[int, int]]:
    """Slice tall webtoon strips (height > 2.5 * width) into overlapping vertical chunks."""
    if not slice_webtoon or height <= int(width * 2.5):
        return [(0, height)]
    slice_h = max(width, min(1400, int(width * 1.6)))
    overlap = max(120, slice_h // 6)
    step = slice_h - overlap
    slices: list[tuple[int, int]] = []
    y = 0
    while y < height:
        y2 = min(height, y + slice_h)
        slices.append((y, y2))
        if y2 >= height:
            break
        y += step
    return slices


def _dedupe_bubbles(bubbles: list[DetectedBubble], iou_thr: float = 0.45) -> list[DetectedBubble]:
    if len(bubbles) <= 1:
        return bubbles
    sorted_b = sorted(bubbles, key=lambda b: b.confidence, reverse=True)
    kept: list[DetectedBubble] = []
    for cand in sorted_b:
        cx, cy, cw, ch = cand.bbox
        dup = False
        for k in kept:
            kx, ky, kw, kh = k.bbox
            xx1 = max(cx, kx)
            yy1 = max(cy, ky)
            xx2 = min(cx + cw, kx + kw)
            yy2 = min(cy + ch, ky + kh)
            inter = max(0, xx2 - xx1) * max(0, yy2 - yy1)
            union = cw * ch + kw * kh - inter + 1e-6
            if inter / union > iou_thr:
                dup = True
                break
        if not dup:
            kept.append(cand)
    return kept


class MangaPipeline:
    """Orchestrates webtoon slicing, detection, OCR, smart hybrid inpainting, and MT."""

    def __init__(
        self,
        detector: ComicTextDetector,
        inpainter: SmartHybridInpainter,
        ocr: RapidOcrEngine,
        translator: TranslationRouter,
    ) -> None:
        self.detector = detector
        self.inpainter = inpainter
        self.ocr = ocr
        self.translator = translator

    async def process_page(
        self,
        image_base64: str,
        page_id: str,
        source_lang: str,
        model_id: str,
        tamkun_style: str,
        inpaint_mode: str = "smart_hybrid",
        slice_webtoon: bool = True,
        uncensored_slang: bool = True,
    ) -> dict[str, Any]:
        t_start = time.perf_counter()
        bgr = decode_base64_image(image_base64)
        height, width = bgr.shape[:2]
        cleaned = bgr.copy()
        full_mask = np.zeros((height, width), dtype=np.uint8)

        # 1. Detect bubbles & text mask across slices
        slices = _compute_slices(height, width, slice_webtoon)
        all_bubbles: list[DetectedBubble] = []
        detect_ms = 0
        for y1, y2 in slices:
            strip = bgr[y1:y2, :]
            s_bubbles, s_mask, d_ms = self.detector.detect(strip)
            detect_ms += d_ms
            full_mask[y1:y2, :] = np.maximum(full_mask[y1:y2, :], s_mask)
            for b in s_bubbles:
                bx, by, bw, bh = b.bbox
                all_bubbles.append(
                    DetectedBubble(
                        bbox=(bx, by + y1, bw, bh),
                        confidence=b.confidence,
                        is_vertical=b.is_vertical,
                    )
                )

        bubbles = _dedupe_bubbles(all_bubbles)
        # Reading order: manga top-to-bottom, right-to-left
        bubbles.sort(key=lambda b: (b.bbox[1] // 180, -(b.bbox[0] + b.bbox[2] // 2)))

        # 2. OCR each bubble (with vertical RTL-TTB column sorting for vertical bubbles)
        ocr_ms = 0
        bubble_meta: list[dict[str, Any]] = []
        for idx, b in enumerate(bubbles, start=1):
            bx, by, bw, bh = b.bbox
            pad = 16
            cx1 = max(0, bx - pad)
            cy1 = max(0, by - pad)
            cx2 = min(width, bx + bw + pad)
            cy2 = min(height, by + bh + pad)
            crop = bgr[cy1:cy2, cx1:cx2]
            # Extra reflect/replicate margin so RapidOCR detector fires reliably on tight crops
            if crop.shape[0] < 96 or crop.shape[1] < 96:
                import cv2
                pb = max(12, (96 - crop.shape[0]) // 2) if crop.shape[0] < 96 else 8
                pr = max(12, (96 - crop.shape[1]) // 2) if crop.shape[1] < 96 else 8
                crop = cv2.copyMakeBorder(crop, pb, pb, pr, pr, cv2.BORDER_REPLICATE)
            text, ms = self.ocr.recognize_manga_bubble(crop, is_vertical=b.is_vertical)
            ocr_ms += ms
            if not text.strip():
                continue
            _, text_color = sample_text_colors(bgr, (bx, by, bw, bh), with_alpha=False)
            bubble_meta.append(
                {
                    "id": f"m{idx}",
                    "bbox": [bx, by, bw, bh],
                    "orientation": "vertical" if b.is_vertical else "horizontal",
                    "original": text,
                    "translated": "",
                    "is_solid_bg": True,
                    "bg_color": [255, 255, 255],
                    "text_color": text_color,
                    "inpaint_method": "solid_fill",
                }
            )

        # 3. Smart Hybrid Inpainting (solid fill vs 512x512 LaMa crop blended at full res)
        t_inp = time.perf_counter()
        for meta in bubble_meta:
            x, y, bw, bh = meta["bbox"]
            is_solid, bg_rgb, method = self.inpainter.inpaint_region(
                cleaned, full_mask, (x, y, bw, bh), mode=inpaint_mode
            )
            meta["is_solid_bg"] = is_solid
            meta["bg_color"] = bg_rgb
            meta["inpaint_method"] = method
        inpaint_ms = int(round((time.perf_counter() - t_inp) * 1000))

        # 4. Translate all detected bubbles using manga model & tamkun style
        originals = [m["original"] for m in bubble_meta]
        translations, _, translate_ms = await self.translator.translate_batch(
            originals,
            model_id=model_id,
            source_lang=source_lang,
            tamkun_style=tamkun_style,
            is_manga=True,
            uncensored_slang=uncensored_slang,
            update_context=True,
        )
        for meta, tr in zip(bubble_meta, translations):
            meta["translated"] = tr

        inpainted_b64, inpainted_mime = encode_image_base64(cleaned, fmt="jpeg", quality=88)
        total_ms = int(round((time.perf_counter() - t_start) * 1000))
        return {
            "page_id": page_id,
            "width": width,
            "height": height,
            "inpainted_image_base64": inpainted_b64,
            "inpainted_mime": inpainted_mime,
            "bubbles": bubble_meta,
            "latency_ms": {
                "detect": detect_ms,
                "ocr": ocr_ms,
                "inpaint": inpaint_ms,
                "translate": translate_ms,
                "total": total_ms,
            },
        }
