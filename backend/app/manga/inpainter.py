"""Smart Hybrid Inpainting: median fill for solid bubbles, 512x512 LaMa crops for complex art."""

from __future__ import annotations

import threading
import time
from pathlib import Path

import cv2
import numpy as np

from ..config import MANGA_MODELS_DIR


class SmartHybridInpainter:
    """Erases text inside manga bubbles at full resolution (never shrinks whole page)."""

    def __init__(self, model_path: Path = MANGA_MODELS_DIR / "lama_fp32.onnx") -> None:
        self._model_path = model_path
        self._lock = threading.RLock()
        self._session = None

    def _load_lama(self) -> None:
        if self._session is not None:
            return
        if not self._model_path.exists():
            raise FileNotFoundError(f"lama_fp32.onnx missing: {self._model_path}")
        import onnxruntime as ort

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 8
        opts.inter_op_num_threads = 1
        self._session = ort.InferenceSession(
            str(self._model_path), sess_options=opts, providers=["CPUExecutionProvider"]
        )

    def _lama_inpaint_crop(self, crop_bgr: np.ndarray, crop_mask: np.ndarray) -> np.ndarray:
        """Run 512x512 LaMa ONNX on a crop and return the cleaned crop at its original size."""
        ch, cw = crop_bgr.shape[:2]
        # Pad or resize only if crop > 512 (crops are normally padded directly to 512x512)
        if ch <= 512 and cw <= 512:
            pad_b = 512 - ch
            pad_r = 512 - cw
            img_512 = cv2.copyMakeBorder(crop_bgr, 0, pad_b, 0, pad_r, cv2.BORDER_REFLECT_101)
            msk_512 = cv2.copyMakeBorder(crop_mask, 0, pad_b, 0, pad_r, cv2.BORDER_CONSTANT, value=0)
            downscaled = False
        else:
            img_512 = cv2.resize(crop_bgr, (512, 512), interpolation=cv2.INTER_AREA)
            msk_512 = cv2.resize(crop_mask, (512, 512), interpolation=cv2.INTER_NEAREST)
            downscaled = True

        rgb = cv2.cvtColor(img_512, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
        img_t = np.transpose(rgb, (2, 0, 1))[None, ...]
        msk_t = (msk_512 > 127).astype(np.float32)[None, None, ...]

        with self._lock:
            self._load_lama()
            assert self._session is not None
            inputs = {self._session.get_inputs()[0].name: img_t, self._session.get_inputs()[1].name: msk_t}
            out = self._session.run(None, inputs)[0]

        out_img = np.transpose(out[0], (1, 2, 0))
        if out_img.max() <= 1.5:
            out_img = out_img * 255.0
        out_u8 = np.clip(out_img, 0, 255).astype(np.uint8)
        out_bgr = cv2.cvtColor(out_u8, cv2.COLOR_RGB2BGR)

        if downscaled:
            return cv2.resize(out_bgr, (cw, ch), interpolation=cv2.INTER_CUBIC)
        return out_bgr[:ch, :cw]

    def inpaint_region(
        self,
        canvas_bgr: np.ndarray,
        page_mask: np.ndarray,
        bbox: tuple[int, int, int, int],
        mode: str = "smart_hybrid",
    ) -> tuple[bool, list[int], str]:
        """Inpaint a single bubble region in-place on canvas_bgr.

        Returns:
            (is_solid_bg, bg_rgb, inpaint_method) where inpaint_method is 'solid_fill' or 'lama'.
        """
        h, w = canvas_bgr.shape[:2]
        x, y, bw, bh = bbox
        pad = 6
        x1 = max(0, x - pad)
        y1 = max(0, y - pad)
        x2 = min(w, x + bw + pad)
        y2 = min(h, y + bh + pad)

        region_mask = page_mask[y1:y2, x1:x2].copy()
        if not np.any(region_mask):
            # Fallback to interior bbox mask with slight inset so bubble border stays intact
            region_mask = np.zeros((y2 - y1, x2 - x1), dtype=np.uint8)
            ix1 = min(region_mask.shape[1] - 1, max(0, pad))
            iy1 = min(region_mask.shape[0] - 1, max(0, pad))
            ix2 = max(ix1 + 1, region_mask.shape[1] - pad)
            iy2 = max(iy1 + 1, region_mask.shape[0] - pad)
            region_mask[iy1:iy2, ix1:ix2] = 255

        # Dilate mask slightly to catch anti-aliased text halos
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
        dilated = cv2.dilate(region_mask, kernel, iterations=1)

        # Border ring around the dilated text mask for background std-dev check
        outer = cv2.dilate(dilated, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)), iterations=1)
        ring_mask = (outer > 127) & (dilated <= 127)
        region_bgr = canvas_bgr[y1:y2, x1:x2]
        border_pixels = region_bgr[ring_mask]
        if border_pixels.size < 9:
            inv = dilated <= 127
            border_pixels = region_bgr[inv] if np.any(inv) else region_bgr.reshape(-1, 3)

        std_dev = float(np.std(border_pixels, axis=0).mean())
        med_bgr = np.median(border_pixels, axis=0).astype(np.uint8)
        is_solid = std_dev < 18.0
        bg_rgb = [int(med_bgr[2]), int(med_bgr[1]), int(med_bgr[0])]

        use_fill = mode == "fast_fill" or (mode == "smart_hybrid" and is_solid)
        if use_fill:
            region_bgr[dilated > 127] = med_bgr
            return True, bg_rgb, "solid_fill"

        # Extract a 512x512 padded crop centered on the bubble bbox (never shrinking the whole page)
        cx = (x1 + x2) // 2
        cy = (y1 + y2) // 2
        crop_w = max(512, (x2 - x1) + 48)
        crop_h = max(512, (y2 - y1) + 48)
        crop_w = min(w, crop_w)
        crop_h = min(h, crop_h)
        lx1 = max(0, min(w - crop_w, cx - crop_w // 2))
        ly1 = max(0, min(h - crop_h, cy - crop_h // 2))
        lx2 = lx1 + crop_w
        ly2 = ly1 + crop_h

        crop_bgr = canvas_bgr[ly1:ly2, lx1:lx2].copy()
        crop_mask = np.zeros((ly2 - ly1, lx2 - lx1), dtype=np.uint8)
        crop_mask[y1 - ly1 : y2 - ly1, x1 - lx1 : x2 - lx1] = dilated

        try:
            inpainted = self._lama_inpaint_crop(crop_bgr, crop_mask)
            blend = crop_mask > 127
            canvas_bgr[ly1:ly2, lx1:lx2][blend] = inpainted[blend]
            return is_solid, bg_rgb, "lama"
        except Exception:
            # Safe fallback if LaMa model isn't downloaded yet
            region_bgr[dilated > 127] = med_bgr
            return is_solid, bg_rgb, "solid_fill"
