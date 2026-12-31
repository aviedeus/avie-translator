# Avie Translator (LiveSub Local)

Offline-first local AI translator for Windows featuring:

- **Google-Translate-style Web DOM Translation** — extracts & replaces text directly in the DOM (viewport-first, Shadow DOM & SPA support, bilingual reading mode) without screen-capturing web pages.
- **Realtime Video & Image Translation** — hardsub OCR (`RapidOCR` PP-OCRv5), WASAPI system audio ASR (`SenseVoice` / `Whisper large-v3-turbo`), manga/webtoon bubble detection + LaMa inpainting, and on-hover image translation.
- **External App Overlay (`Phủ App Ngoài`)** — transparent click-through Electron overlay with `WDA_EXCLUDEFROMCAPTURE`, manual ROI mode for static desktop apps (Telegram, Discord, games, visual novels), auto-motion video tracking, and Quick Snip (`Alt+Q`).
- **Draggable & Resizable Subtitle Area** — overlays original subtitles by default; drag any subtitle to move it to any corner, resize freely, adjust font scale (`A-` / `A+`), or snap back (`↺ Đè sub gốc`).
- **Reverse Native Slang Translation** — `Alt+Space` global composer and `Alt+Enter` in-input translation (`Qwen3-8B-abliterated` / `HY-MT1.5` / `NLLB-600M` fallback).

## Project Structure

- `backend/` — FastAPI + WebSocket local inference server (`127.0.0.1:18765`), OCR, ASR, Manga pipeline, and LLM translation router.
- `desktop/` — Electron + React + Vite + Tailwind desktop app (built-in smart browser, external overlay, ROI selector, quick composer).
- `extension/` — Chrome/Brave MV3 browser extension sharing the unified `autopilot.ts` engine.
- `scripts/` — Setup (`setup.ps1`) and launch (`start.ps1`) scripts for Windows.
- `PROTOCOL.md` — Backend REST & WebSocket API specification.

## Quick Setup (Windows)

```powershell
# 1. Create Python venv, install backend deps & download local models
.\scripts\setup.ps1

# 2. Build desktop app & browser extension
cd desktop
npm install
npm run build
npm run package:win

cd ..\extension
npm install
npm run build

# 3. Launch
cd ..
.\scripts\start.ps1
```
