# LiveSub Local — API & WebSocket Protocol Contract (`PROTOCOL.md`)

> **IMMUTABLE CONTRACT**: Both `backend-ai` and `frontend-app` MUST adhere strictly to every port, endpoint, field name, type, and enum defined here. Do NOT modify this file without Coordinator approval.

---

## 1. Network Endpoints & Offline Guarantee

| Service | Address | Owner | Notes |
| :--- | :--- | :--- | :--- |
| Backend HTTP API | `http://127.0.0.1:18765` | `backend-ai` | FastAPI + Uvicorn |
| Backend WebSocket | `ws://127.0.0.1:18765/ws` | `backend-ai` | Realtime subtitles, telemetry, progress |
| Managed `llama-server.exe` | `http://127.0.0.1:18766` | `backend-ai` | Internal only; never called directly by frontend |

- **CORS Policy:** Allow `http://localhost:*`, `http://127.0.0.1:*`, `chrome-extension://*`, `file://*`, and `*` (strictly bound to loopback `127.0.0.1` so Smart Browser injected `autopilot.js` on any webpage can call the local engine).
- **Offline Guarantee:** When `offline_locked` is `true` (default after models are downloaded), backend enforces `HF_HUB_OFFLINE=1` and `TRANSFORMERS_OFFLINE=1` and makes **zero** outbound internet requests.
- **Directory Ownership:**
  - `backend-ai`: `backend/`, `models/`, `scripts/` (sole GPU owner: RTX 4060 Ti 8GB)
  - `frontend-app`: `desktop/`, `extension/` (NO GPU workloads)

---

## 2. Shared Enums & Config Object

```json
{
  "autopilot_enabled": true,
  "source_lang": "auto",
  "target_lang": "vi",
  "video_preset": "livestream_fast",
  "manga_preset": "tamkun_pro",
  "translation_model": "hy-mt-1.8b",
  "manga_translation_model": "qwen3-8b-abliterated",
  "reverse_model": "qwen3-8b-abliterated",
  "reverse_target_lang": "auto",
  "web_bilingual_mode": false,
  "uncensored_slang_mode": true,
  "asr_engine": "sensevoice",
  "tamkun_style": "auto",
  "inpaint_mode": "smart_hybrid",
  "external_overlay_mode": false,
  "manual_roi": null,
  "bilingual_overlay": false,
  "offline_locked": true
}
```

Valid enum values:
- `source_lang`: `"auto"` or any ISO-639-1 code (`"vi"`, `"en"`, `"zh"`, `"ja"`, `"ko"`, `"ru"`, `"fr"`, `"de"`, `"es"`, `"th"`, `"id"`, `"pt"`, `"it"`, `"ar"`, etc.)
- `target_lang`: `"vi"` (or any ISO-639-1 code when explicitly requested)
- `reverse_target_lang`: `"auto"` or any ISO-639-1 code (`"zh"`, `"ja"`, `"en"`, `"ko"`, `"ru"`, `"fr"`, `"de"`, `"es"`, `"th"`, `"id"`, `"pt"`, `"it"`, `"ar"`, etc.)
- `video_preset`: `"livestream_fast"` | `"cinema_pro"` | `"ultra_light"`
- `manga_preset`: `"tamkun_pro"` | `"precision_7b"` | `"fast_1.8b"`
- `translation_model`: `"hy-mt-1.8b"` | `"hy-mt-7b"` | `"qwen3-8b"` | `"qwen3-8b-abliterated"` | `"nllb-600m"`
- `manga_translation_model`: `"hy-mt-1.8b"` | `"hy-mt-7b"` | `"qwen3-8b"` | `"qwen3-8b-abliterated"` | `"nllb-600m"`
- `reverse_model`: `"hy-mt-1.8b"` | `"hy-mt-7b"` | `"qwen3-8b"` | `"qwen3-8b-abliterated"` | `"nllb-600m"`
- `asr_engine`: `"sensevoice"` | `"whisper-turbo"`
- `tamkun_style`: `"auto"` | `"manga_jp"` | `"manhua_hanviet"` | `"cinema_casual"`
- `inpaint_mode`: `"smart_hybrid"` | `"full_lama"` | `"fast_fill"`
- `manual_roi`: `null` | `[x, y, w, h]` (integers, screen pixels)

---

## 3. REST Endpoints (`http://127.0.0.1:18765`)

### 3.1 `GET /api/health`
Response `200`:
```json
{
  "status": "ok",
  "offline_locked": true,
  "active_llm": "hy-mt-1.8b",
  "active_asr": "sensevoice",
  "autopilot_enabled": true,
  "vram_used_mb": 2150,
  "vram_total_mb": 8188
}
```

### 3.2 `GET /api/config` & `POST /api/config`
- `GET` returns the full Config Object above.
- `POST` accepts a partial or full Config Object, applies updates (including hot-swapping LLM/ASR engines if changed), persists to `backend/config_state.json`, broadcasts `autopilot_state` if relevant, and returns the updated full Config Object.

### 3.3 `POST /api/autopilot/toggle`
Request:
```json
{
  "enabled": true,
  "context_hint": "browser"
}
```
(`context_hint`: `"browser"` | `"external_app"`)
Response `200`: Updated full Config Object.

### 3.4 Audio Endpoints
- `GET /api/audio/devices`
Response `200`:
```json
{
  "devices": [
    {
      "index": 12,
      "name": "Speakers (Realtek Audio) [Loopback]",
      "is_default": true,
      "is_loopback": true
    }
  ]
}
```
- `POST /api/audio/start`
Request:
```json
{
  "device_index": null,
  "asr_engine": null
}
```
Response `200`: `{"status": "started", "device_index": 12, "asr_engine": "sensevoice"}`
- `POST /api/audio/stop`
Response `200`: `{"status": "stopped"}`

### 3.5 `POST /api/video/ocr`
Frame OCR + translation for browser `<video>` frames (or captured manual regions).
Request:
```json
{
  "image_base64": "<data URL or raw base64 PNG/JPEG/WebP>",
  "source_lang": "auto",
  "frame_id": "f-123",
  "video_id": "v-1",
  "translate": true
}
```
Response `200`:
```json
{
  "frame_id": "f-123",
  "changed": true,
  "source_lang": "zh",
  "blocks": [
    {
      "id": "b1",
      "bbox": [120, 620, 480, 56],
      "bbox_norm": [0.09375, 0.8611, 0.375, 0.0778],
      "original": "你好世界",
      "translated": "Xin chào thế giới",
      "bg_color": [18, 18, 22, 220],
      "text_color": [255, 255, 255],
      "confidence": 0.96,
      "hashtags_orig": []
    }
  ],
  "latency_ms": {
    "ocr": 38,
    "translate": 95,
    "total": 133
  }
}
```
Notes:
- `bbox` is `[x, y, w, h]` in source image pixels.
- `bbox_norm` is `[nx, ny, nw, nh]` normalized `0.0–1.0` relative to source image width/height so overlays scale effortlessly to any video display size.
- `bg_color` is `[r, g, b, a]` (0–255); `text_color` is `[r, g, b]` (0–255).
- If frame text did not meaningfully change (fuzzy ratio >= 88%), returns `"changed": false` with the current cached `blocks` (or empty if no text).

### 3.6 External Desktop App Video Overlay
- `POST /api/video/external/start`
Request:
```json
{
  "auto_motion_detect": true,
  "roi": null,
  "enable_audio": true,
  "enable_ocr": true
}
```
Response `200`: `{"status": "started", "auto_motion_detect": true, "roi": null}`
- `POST /api/video/external/stop`
Response `200`: `{"status": "stopped"}`

### 3.7 `POST /api/manga/translate`
Full Koharu-style Smart Hybrid Manga Page Translation.
Request:
```json
{
  "image_base64": "<data URL or raw base64 PNG/JPEG/WebP>",
  "page_id": "p-01",
  "source_lang": "auto",
  "tamkun_style": null,
  "priority": 0,
  "slice_webtoon": true
}
```
(`priority`: `0` = currently visible viewport, `1` = lookahead pre-translation page)
Response `200`:
```json
{
  "page_id": "p-01",
  "width": 1000,
  "height": 1450,
  "inpainted_image_base64": "<raw base64 JPEG/WebP without data URL prefix>",
  "inpainted_mime": "image/jpeg",
  "bubbles": [
    {
      "id": "m1",
      "bbox": [620, 120, 160, 280],
      "orientation": "vertical",
      "original": "お前はもう死んでいる",
      "translated": "Ngươi đã chết rồi.",
      "is_solid_bg": true,
      "bg_color": [255, 255, 255],
      "text_color": [15, 15, 15],
      "inpaint_method": "solid_fill"
    }
  ],
  "latency_ms": {
    "detect": 42,
    "ocr": 85,
    "inpaint": 110,
    "translate": 260,
    "total": 497
  }
}
```
Notes:
- `orientation`: `"vertical"` | `"horizontal"`
- `inpaint_method`: `"solid_fill"` | `"lama"`
- `inpainted_image_base64`: cleaned image at original `width × height` with source text erased inside bubbles/SFX.

### 3.8 `POST /api/web/translate_batch`
Batch translation for static web text nodes (in-place replacement).
Request:
```json
{
  "items": [
    { "id": "n1", "text": "Chapter 42: The Awakening" }
  ],
  "source_lang": "auto",
  "tamkun_style": null
}
```
Response `200`:
```json
{
  "items": [
    {
      "id": "n1",
      "original": "Chapter 42: The Awakening #action",
      "translated": "Chương 42: Thức Tỉnh #hànhđộng",
      "detected_lang": "en",
      "hashtags_orig": ["#action"]
    }
  ],
  "latency_ms": 140
}
```

### 3.8b `POST /api/translate/reverse`
Reverse / bidirectional native slang & uncensored localization (e.g., `VI → ZH / JA / EN / KO / RU / ...`) for chat, search queries, and `#hashtags`.
Request:
```json
{
  "text": "hóng biến",
  "source_lang": "vi",
  "target_lang": "zh",
  "mode": "chat",
  "bilingual": false,
  "include_variants": true,
  "page_context": null
}
```
(`mode`: `"chat"` | `"search"` | `"hashtag"` | `"general"`; `target_lang`: `"auto"` or any ISO-639-1 code)
Response `200`:
```json
{
  "original": "hóng biến",
  "target_lang": "zh",
  "mode": "chat",
  "primary": "吃瓜",
  "bilingual_text": "hóng biến\n吃瓜",
  "variants": [
    { "text": "吃瓜", "note": "slang mạng thông dụng nhất" },
    { "text": "看热闹", "note": "đời thường, xem náo nhiệt" },
    { "text": "蹲瓜", "note": "hóng tin mới" }
  ],
  "model_used": "qwen3-8b-abliterated",
  "latency_ms": 280
}
```

### 3.9 Glossary & Context Endpoints
- `GET /api/glossary`
Response `200`:
```json
{
  "active_profile": "default",
  "profiles": {
    "default": [
      { "source": "师兄", "target": "sư huynh", "note": "xưng hô tu tiên" }
    ]
  }
}
```
- `POST /api/glossary`
Request: same schema as `GET /api/glossary` (saves/replaces active profile and/or entries). Also accepts `{"active_profile": str, "profile_id": str, "entries": [...]}`? No — keep it strict: always accept the full object `{"active_profile": str, "profiles": { ... }}` so UI & backend stay 100% deterministic. Returns saved object.
- `DELETE /api/glossary/{profile_id}`
Response `200`: updated glossary object.
- `POST /api/context/clear`
Response `200`: `{"status": "cleared"}`

### 3.10 History & Export Endpoints
- `GET /api/history`
Response `200`:
```json
{
  "entries": [
    {
      "id": "h1",
      "ts": 1735560000.12,
      "end_ts": 1735560002.85,
      "mode": "audio",
      "source_lang": "en",
      "original": "Hello everyone",
      "translated": "Xin chào mọi người",
      "hashtags_orig": []
    }
  ]
}
```
(`mode`: `"audio"` | `"video_ocr"` | `"manga"` | `"web"`)
- `GET /api/history/export?format=srt` (or `format=txt`)
Response `200`: `text/plain; charset=utf-8` attachment (`livesub_export.srt` or `livesub_export.txt`).

### 3.11 Model Manager Endpoints
- `GET /api/models/status`
Response `200`:
```json
{
  "offline_locked": true,
  "models_dir": "v:\\game\\translator\\models",
  "models": [
    {
      "id": "hy-mt-1.8b",
      "name": "HY-MT1.5-1.8B (Q8_0)",
      "category": "translation",
      "size_mb": 1950,
      "downloaded": true,
      "path": "v:\\game\\translator\\models\\gguf\\HY-MT1.5-1.8B-Q8_0.gguf",
      "status": "ready"
    }
  ]
}
```
(`category`: `"runtime"` | `"translation"` | `"asr"` | `"ocr"` | `"manga"`)
(`status`: `"ready"` | `"missing"` | `"downloading"` | `"error"`)
- `POST /api/models/download`
Request: `{"model_ids": ["hy-mt-7b"]}` (empty list `[]` downloads all missing models)
Response `200`: `{"status": "queued", "model_ids": ["hy-mt-7b"]}` (progress streamed via WS `download_progress`).

---

## 4. WebSocket Protocol (`ws://127.0.0.1:18765/ws`)

All server → client messages follow this envelope:
```json
{
  "type": "<event_type>",
  "payload": {},
  "ts": 1735560000.123
}
```

### Server → Client Events
1. **`subtitle_audio`**
```json
{
  "id": "a-42",
  "status": "interim",
  "source_lang": "ja",
  "original": "みなさんこんにちは",
  "translated": "Xin chào mọi người",
  "latency_ms": { "asr": 78, "translate": 95 }
}
```
(`status`: `"interim"` | `"final"`)

2. **`subtitle_video_ocr`**
```json
{
  "video_rect": [100, 80, 1280, 720],
  "blocks": [
    {
      "id": "b1",
      "bbox": [300, 620, 680, 56],
      "bbox_norm": [0.234, 0.861, 0.531, 0.077],
      "original": "大家好",
      "translated": "Chào mọi người",
      "bg_color": [18, 18, 22, 220],
      "text_color": [255, 255, 255],
      "confidence": 0.97
    }
  ],
  "latency_ms": { "ocr": 40, "translate": 90 }
}
```
(`video_rect`: `[x, y, w, h]` screen pixels or `null`)

3. **`motion_video_rect`**
```json
{
  "rect": [100, 80, 1280, 720],
  "confidence": 0.91
}
```
(`rect`: `[x, y, w, h]` screen pixels or `null` when no moving video is detected)

4. **`telemetry`** (emitted every ~2s)
```json
{
  "vram_used_mb": 2150,
  "vram_total_mb": 8188,
  "cpu_percent": 14.2,
  "ram_mb": 4200,
  "ocr_ms": 38,
  "asr_ms": 78,
  "mt_ms": 95,
  "active_llm": "hy-mt-1.8b",
  "active_asr": "sensevoice",
  "offline_locked": true
}
```

5. **`download_progress`**
```json
{
  "model_id": "qwen3-8b",
  "downloaded_bytes": 120000000,
  "total_bytes": 5027782656,
  "percent": 2.38,
  "status": "downloading",
  "error": null
}
```
(`status`: `"downloading"` | `"done"` | `"error"`)

6. **`autopilot_state`**
```json
{
  "enabled": true,
  "active_mode": "video_audio"
}
```
(`active_mode`: `"idle"` | `"video_ocr"` | `"video_audio"` | `"manga"` | `"external_overlay"`)

### Client → Server Messages
- `{"type": "ping"}` → server replies `{"type": "pong", "payload": {}, "ts": ...}`
- `{"type": "config_patch", "payload": { ...partial Config Object... }}`
