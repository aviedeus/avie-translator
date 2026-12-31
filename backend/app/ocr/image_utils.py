"""Image decode/encode helpers and foreground/background color sampling."""

from __future__ import annotations

import base64
import io

import cv2
import numpy as np
from PIL import Image


def decode_base64_image(data: str) -> np.ndarray:
    """Decode raw base64 or data URL image into BGR uint8 numpy array."""
    s = (data or "").strip()
    if "," in s and s.startswith("data:"):
        s = s.split(",", 1)[1]
    raw = base64.b64decode(s)
    buf = np.frombuffer(raw, dtype=np.uint8)
    img = cv2.imdecode(buf, cv2.IMREAD_COLOR)
    if img is None:
        # Fallback through Pillow (handles some WebP/unusual headers)
        pil_img = Image.open(io.BytesIO(raw)).convert("RGB")
        img = cv2.cvtColor(np.array(pil_img), cv2.COLOR_RGB2BGR)
    return img


def encode_image_base64(bgr: np.ndarray, fmt: str = "jpeg", quality: int = 88) -> tuple[str, str]:
    """Encode BGR numpy array to raw base64 (without data URL prefix) and MIME type."""
    fmt_l = fmt.lower()
    if fmt_l == "webp":
        ok, enc = cv2.imencode(".webp", bgr, [cv2.IMWRITE_WEBP_QUALITY, quality])
        mime = "image/webp"
    elif fmt_l == "png":
        ok, enc = cv2.imencode(".png", bgr)
        mime = "image/png"
    else:
        ok, enc = cv2.imencode(".jpg", bgr, [cv2.IMWRITE_JPEG_QUALITY, quality])
        mime = "image/jpeg"
    if not ok:
        raise RuntimeError(f"Failed to encode image as {fmt}")
    return base64.b64encode(enc.tobytes()).decode("ascii"), mime


def sample_text_colors(
    bgr: np.ndarray,
    bbox: tuple[int, int, int, int],
    with_alpha: bool = True,
) -> tuple[list[int], list[int]]:
    """Sample (bg_color, text_color) around and inside a text bbox.

    Returns:
        bg_color: [r, g, b, a] if with_alpha else [r, g, b]
        text_color: [r, g, b]
    """
    h, w = bgr.shape[:2]
    x, y, bw, bh = bbox
    x1 = max(0, x)
    y1 = max(0, y)
    x2 = min(w, x + max(1, bw))
    y2 = min(h, y + max(1, bh))
    crop = bgr[y1:y2, x1:x2]
    if crop.size == 0:
        bg = [18, 18, 22, 220] if with_alpha else [255, 255, 255]
        return bg, [255, 255, 255] if with_alpha else [15, 15, 15]

    # Sample thin border ring outside crop for background estimate
    pad = max(2, min(6, min(crop.shape[0], crop.shape[1]) // 4))
    ox1 = max(0, x1 - pad)
    oy1 = max(0, y1 - pad)
    ox2 = min(w, x2 + pad)
    oy2 = min(h, y2 + pad)
    outer = bgr[oy1:oy2, ox1:ox2]
    mask = np.ones(outer.shape[:2], dtype=bool)
    mask[y1 - oy1 : y2 - oy1, x1 - ox1 : x2 - ox1] = False
    ring = outer[mask]
    if ring.size >= 3:
        bg_bgr = np.median(ring, axis=0)
    else:
        bg_bgr = np.median(crop.reshape(-1, 3), axis=0)

    # Foreground pixels = pixels farthest in color distance from background
    pixels = crop.reshape(-1, 3).astype(np.float32)
    dist = np.linalg.norm(pixels - bg_bgr.astype(np.float32), axis=1)
    thresh = np.percentile(dist, 80)
    fg_pixels = pixels[dist >= max(thresh, 20.0)]
    if fg_pixels.size >= 3:
        fg_bgr = np.median(fg_pixels, axis=0)
    else:
        luma = 0.114 * bg_bgr[0] + 0.587 * bg_bgr[1] + 0.299 * bg_bgr[2]
        fg_bgr = np.array([255, 255, 255] if luma < 128 else [15, 15, 15], dtype=np.float32)

    bg_rgb = [int(round(bg_bgr[2])), int(round(bg_bgr[1])), int(round(bg_bgr[0]))]
    fg_rgb = [int(round(fg_bgr[2])), int(round(fg_bgr[1])), int(round(fg_bgr[0]))]
    if with_alpha:
        return [*bg_rgb, 220], fg_rgb
    return bg_rgb, fg_rgb
