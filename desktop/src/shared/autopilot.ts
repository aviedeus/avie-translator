import {
  API_BASE,
  DEFAULT_CONFIG,
  WS_URL,
  extractHashtags,
  type ActiveMode,
  type AutopilotStatePayload,
  type ConfigObject,
  type MangaBubble,
  type MangaTranslateResponse,
  type OcrBlock,
  type ReverseMode,
  type ReverseTranslateResponse,
  type SubtitleAudioPayload,
  type VideoOcrResponse,
  type WebTranslateBatchResponse,
  type WsEvent,
} from './protocol';

declare const chrome:
  | {
      runtime?: {
        id?: string;
        sendMessage?: (msg: unknown, cb?: (res: unknown) => void) => void;
        connect?: (connectInfo?: { name?: string }) => {
          postMessage: (msg: unknown) => void;
          disconnect: () => void;
          onMessage: { addListener: (fn: (msg: unknown) => void) => void };
          onDisconnect: { addListener: (fn: () => void) => void };
        };
        lastError?: { message?: string };
      };
    }
  | undefined;

interface AutopilotStatus {
  enabled: boolean;
  activeMode: ActiveMode;
  videoCount: number;
  mangaTranslatedCount: number;
  mangaPendingCount: number;
  webTranslatedCount: number;
  corsAudioFallback: boolean;
  backendConnected: boolean;
  peeking: boolean;
  lastError: string | null;
}

interface AutopilotHandle {
  enable: () => void;
  disable: () => void;
  toggle: () => boolean;
  setEnabled: (enabled: boolean) => void;
  updateConfig: (patch: Partial<ConfigObject>) => void;
  pushAudioSubtitle: (payload: SubtitleAudioPayload) => void;
  pushAutopilotState: (payload: AutopilotStatePayload) => void;
  rescan: () => void;
  getStatus: () => AutopilotStatus;
  destroy: () => void;
  onStatusChange: (cb: (status: AutopilotStatus) => void) => () => void;
}

declare global {
  interface Window {
    __LIVESUB_AUTOPILOT__?: AutopilotHandle;
    __LIVESUB_HOST__?: 'electron-webview' | 'extension' | 'standalone';
    __LIVESUB_BRIDGE__?: {
      apiGetJson?: <T>(path: string, timeoutMs?: number) => Promise<T>;
      apiPostJson: <T>(path: string, body: unknown, timeoutMs?: number) => Promise<T>;
      fetchImageAsDataUrl: (url: string, referer?: string) => Promise<string>;
    };
  }
}

interface VideoEntry {
  id: string;
  el: HTMLVideoElement;
  container: HTMLDivElement;
  ocrLayer: HTMLDivElement;
  audioLayer: HTMLDivElement;
  tainted: boolean;
  inFlight: boolean;
  lastCaptureAt: number;
  lastHardsubAt: number;
  lastStripSentAt: number;
  playingSince: number;
  emptyOcrStreak: number;
  videoFrameDirty: boolean;
  blocks: OcrBlock[];
  frameCounter: number;
  captureCanvas: HTMLCanvasElement | OffscreenCanvas | null;
  diffCanvas: HTMLCanvasElement | null;
  lastStripSig: Uint8Array | null;
  lastRectKey: string;
}

interface MangaEntry {
  id: string;
  img: HTMLImageElement;
  src: string;
  state: 'queued' | 'loading' | 'done' | 'error';
  priority: 0 | 1;
  container: HTMLDivElement | null;
  canvas: HTMLCanvasElement | null;
  badge: HTMLButtonElement | null;
  hoverPeek: boolean;
  lastRectKey: string;
  response: MangaTranslateResponse | null;
  inpaintedImg: HTMLImageElement | null;
  errorMsg?: string;
}

interface TextRecord {
  span: HTMLSpanElement;
  origEl: HTMLSpanElement;
  transEl: HTMLSpanElement;
  original: string;
  translated: string;
  hashtags: string[];
  hoverPeek: boolean;
}

const EXCLUDED_WEB_TAGS = new Set([
  'FOOTER',
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'CODE',
  'PRE',
  'TEXTAREA',
  'INPUT',
  'SELECT',
  'OPTION',
  'SVG',
  'CANVAS',
  'VIDEO',
  'AUDIO',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'META',
  'LINK',
  'HEAD',
  'TITLE',
]);

const EXCLUDED_MANGA_ANCESTORS = 'header, nav, footer, aside, [role="banner"], [role="navigation"]';
const AD_CLASS_RE =
  /(^|[-_\s/])(ad|ads|advert|advertisement|banner|sponsor|sponsored|logo|icon|avatar|thumb|thumbnail|emoji|badge|button|promo|sidebar|widget|popup|tracking|pixel|gravatar|favicon|reaction|sticker)([-_\s/]|$)/i;
const LAZY_ATTRS = ['data-src', 'data-original', 'data-lazy-src', 'data-echo', 'data-url', 'data-full-src', 'data-image'];
const VIETNAMESE_DIACRITIC_RE = /[ăâđêôơưàáạảãầấậẩẫằắặẳẵèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ]/gi;
const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
const LATIN_WORD_RE = /[a-zA-Z]{2,}/;
const URL_ONLY_RE = /^(https?:\/\/\S+|www\.\S+|[\w.-]+\.[a-z]{2,}\S*)$/i;
const COMIC_FONT_STACK =
  '"Be Vietnam Pro", "Nunito", "Segoe UI Variable", "Segoe UI Semibold", "Arial Rounded MT Bold", "Noto Sans", system-ui, sans-serif';
const SUB_FONT_STACK = '"Inter", "Segoe UI Variable", "Segoe UI", "Noto Sans", system-ui, sans-serif';

const ROOT_ID = 'livesub-autopilot-root';
const SHADOW_CSS = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  pointer-events: none;
  z-index: 2147483640;
  overflow: hidden;
  font-family: ${SUB_FONT_STACK};
}
.lsap-stage {
  position: fixed;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
}
.lsap-video-box {
  position: fixed;
  top: 0;
  left: 0;
  pointer-events: none;
  overflow: hidden;
  transform-origin: top left;
  will-change: transform;
}
.lsap-ocr-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.lsap-ocr-mask {
  position: absolute;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 3px 8px;
  border-radius: 5px;
  box-sizing: border-box;
  background: rgba(10, 14, 22, 0.84);
  color: #ffffff;
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4);
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.9);
  line-height: 1.2;
  font-weight: 600;
  overflow: hidden;
  word-break: break-word;
  pointer-events: auto;
  cursor: grab;
  border: 1px solid transparent;
  transition: opacity 0.14s ease, border-color 0.12s ease;
}
.lsap-ocr-mask:hover {
  border-color: rgba(45, 212, 191, 0.72);
}
.lsap-ocr-mask:active {
  cursor: grabbing;
}
.lsap-ocr-orig {
  font-size: 0.68em;
  font-weight: 400;
  opacity: 0.78;
  margin-top: 1px;
  line-height: 1.15;
}
.lsap-audio-layer {
  position: absolute;
  left: 6%;
  right: 6%;
  bottom: 7%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  pointer-events: none;
  transition: opacity 0.14s ease;
}
.lsap-audio-pill {
  max-width: 92%;
  padding: 6px 14px;
  border-radius: 8px;
  background: rgba(10, 14, 21, 0.82);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: 0 4px 18px rgba(0, 0, 0, 0.45);
  text-align: center;
  color: #f8fafc;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85);
  line-height: 1.3;
  pointer-events: auto;
  cursor: grab;
  transition: border-color 0.12s ease;
}
.lsap-audio-pill:hover {
  border-color: rgba(45, 212, 191, 0.72);
}
.lsap-audio-pill:active {
  cursor: grabbing;
}
.lsap-custom-sub {
  position: fixed;
  top: 0;
  left: 0;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 10px 16px;
  border-radius: 10px;
  background: rgba(10, 14, 22, 0.88);
  border: 1px solid rgba(45, 212, 191, 0.35);
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.52);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  color: #ffffff;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.9);
  line-height: 1.32;
  font-weight: 600;
  pointer-events: auto;
  cursor: grab;
  user-select: none;
  z-index: 2147483644;
  transition: opacity 0.14s ease, border-color 0.12s ease;
}
.lsap-custom-sub:hover,
.lsap-custom-sub.dragging {
  border-color: rgba(45, 212, 191, 0.85);
}
.lsap-custom-sub.dragging {
  cursor: grabbing;
}
.lsap-custom-sub.interim {
  font-style: italic;
  font-weight: 400;
  color: rgba(241, 245, 249, 0.9);
  border-color: rgba(245, 158, 11, 0.45);
}
.lsap-custom-sub-body {
  width: 100%;
  max-height: 100%;
  overflow-y: auto;
  word-break: break-word;
}
.lsap-sub-controls {
  position: absolute;
  top: -30px;
  right: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 6px;
  border-radius: 7px;
  background: rgba(11, 16, 26, 0.94);
  border: 1px solid rgba(51, 66, 92, 0.9);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.45);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.14s ease;
}
.lsap-custom-sub:hover .lsap-sub-controls,
.lsap-custom-sub.dragging .lsap-sub-controls {
  opacity: 1;
  pointer-events: auto;
}
.lsap-sub-ctrl-btn {
  appearance: none;
  border: 1px solid rgba(71, 85, 105, 0.65);
  background: rgba(30, 41, 59, 0.85);
  color: #e2e8f0;
  border-radius: 5px;
  padding: 2px 6px;
  font-family: ${SUB_FONT_STACK};
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
  white-space: nowrap;
}
.lsap-sub-ctrl-btn:hover {
  border-color: rgba(45, 212, 191, 0.8);
  color: #5eead4;
  background: rgba(20, 184, 166, 0.18);
}
.lsap-resize-handle {
  position: absolute;
  right: 2px;
  bottom: 2px;
  width: 16px;
  height: 16px;
  cursor: nwse-resize;
  opacity: 0.45;
  display: flex;
  align-items: flex-end;
  justify-content: flex-end;
  padding: 2px;
  transition: opacity 0.12s ease;
}
.lsap-custom-sub:hover .lsap-resize-handle,
.lsap-custom-sub.dragging .lsap-resize-handle {
  opacity: 1;
}
.lsap-resize-handle::after {
  content: '';
  width: 9px;
  height: 9px;
  border-right: 2px solid #2dd4bf;
  border-bottom: 2px solid #2dd4bf;
  border-radius: 1px;
}
.lsap-img-hover-btn {
  position: fixed;
  top: 0;
  left: 0;
  pointer-events: auto;
  cursor: pointer;
  border: 1px solid rgba(45, 212, 191, 0.6);
  background: rgba(11, 15, 24, 0.9);
  color: #5eead4;
  font-family: ${SUB_FONT_STACK};
  font-size: 11px;
  font-weight: 600;
  padding: 4px 9px;
  border-radius: 999px;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  z-index: 2147483643;
  transition: background 0.12s ease, color 0.12s ease;
}
.lsap-img-hover-btn:hover {
  background: rgba(20, 184, 166, 0.95);
  color: #071014;
}
.lsap-audio-pill.interim {
  font-style: italic;
  font-weight: 400;
  color: rgba(241, 245, 249, 0.88);
  background: rgba(15, 20, 30, 0.7);
  border-color: rgba(245, 158, 11, 0.35);
}
.lsap-audio-pill.final {
  font-style: normal;
  font-weight: 600;
  color: #ffffff;
  border-color: rgba(45, 212, 191, 0.28);
}
.lsap-audio-orig {
  font-size: 0.74em;
  font-weight: 400;
  font-style: normal;
  opacity: 0.72;
  margin-top: 2px;
}
.lsap-manga-box {
  position: fixed;
  top: 0;
  left: 0;
  pointer-events: none;
  transform-origin: top left;
  will-change: transform;
}
.lsap-manga-canvas {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
  transition: opacity 0.15s ease;
}
.lsap-manga-badge {
  position: absolute;
  top: 8px;
  right: 8px;
  pointer-events: auto;
  cursor: pointer;
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: rgba(11, 14, 20, 0.78);
  color: #2dd4bf;
  font-family: ${SUB_FONT_STACK};
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  line-height: 1;
  padding: 4px 7px;
  border-radius: 999px;
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4);
  opacity: 0.72;
  transition: opacity 0.15s ease, transform 0.15s ease, background 0.15s ease;
  user-select: none;
}
.lsap-manga-badge:hover {
  opacity: 1;
  background: rgba(20, 184, 166, 0.92);
  color: #081014;
  transform: scale(1.04);
}
.lsap-manga-badge.loading {
  color: #f59e0b;
}
.lsap-manga-badge.error {
  color: #f87171;
}
.lsap-peeking {
  opacity: 0 !important;
}
.lsap-action-pill {
  position: fixed;
  top: 0;
  left: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  max-width: min(440px, 90vw);
  padding: 5px 7px;
  border-radius: 9px;
  background: rgba(13, 18, 28, 0.96);
  border: 1px solid rgba(51, 66, 92, 0.9);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.52);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  pointer-events: auto;
  z-index: 2147483645;
  font-family: ${SUB_FONT_STACK};
  font-size: 11px;
  color: #e2e8f0;
}
.lsap-chip-btn {
  appearance: none;
  border: 1px solid rgba(45, 212, 191, 0.35);
  background: rgba(20, 184, 166, 0.14);
  color: #5eead4;
  border-radius: 6px;
  padding: 2px 7px;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.35;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.lsap-chip-btn:hover {
  background: rgba(20, 184, 166, 0.28);
  border-color: rgba(45, 212, 191, 0.75);
}
.lsap-chip-btn.orig {
  border-color: rgba(100, 116, 139, 0.45);
  background: rgba(30, 41, 59, 0.8);
  color: #e2e8f0;
}
.lsap-chip-btn.orig:hover {
  background: rgba(51, 65, 85, 0.95);
  border-color: rgba(148, 163, 184, 0.7);
}
.lsap-chip-btn.copied {
  background: rgba(16, 185, 129, 0.28);
  border-color: rgba(52, 211, 153, 0.8);
  color: #a7f3d0;
}
.lsap-variant-bar {
  position: fixed;
  top: 0;
  left: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-width: min(480px, 92vw);
  padding: 7px 9px;
  border-radius: 10px;
  background: rgba(13, 18, 28, 0.97);
  border: 1px solid rgba(45, 212, 191, 0.45);
  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.58);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  pointer-events: auto;
  z-index: 2147483646;
  font-family: ${SUB_FONT_STACK};
  font-size: 11.5px;
  color: #e2e8f0;
}
.lsap-variant-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 10px;
  color: #94a3b8;
}
.lsap-variant-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.lsap-variant-chip {
  appearance: none;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  text-align: left;
  border: 1px solid rgba(51, 66, 92, 0.9);
  background: rgba(21, 28, 41, 0.95);
  color: #f8fafc;
  border-radius: 7px;
  padding: 4px 8px;
  cursor: pointer;
  transition: border-color 0.12s ease, background 0.12s ease;
}
.lsap-variant-chip:hover {
  border-color: rgba(45, 212, 191, 0.8);
  background: rgba(20, 184, 166, 0.16);
}
.lsap-variant-text {
  font-weight: 600;
  font-size: 12px;
  line-height: 1.25;
}
.lsap-variant-note {
  font-size: 10px;
  color: #94a3b8;
  line-height: 1.2;
}
.lsap-variant-close {
  appearance: none;
  border: none;
  background: transparent;
  color: #94a3b8;
  cursor: pointer;
  font-size: 12px;
  line-height: 1;
  padding: 0 2px;
}
.lsap-variant-close:hover {
  color: #f8fafc;
}
.lsap-variant-status {
  color: #2dd4bf;
  font-weight: 600;
}
.lsap-error-banner {
  position: fixed;
  bottom: 16px;
  left: 16px;
  max-width: min(440px, calc(100vw - 32px));
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 9px;
  background: rgba(28, 12, 16, 0.94);
  border: 1px solid rgba(248, 113, 113, 0.55);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  color: #fecaca;
  font-family: ${SUB_FONT_STACK};
  font-size: 11.5px;
  line-height: 1.35;
  pointer-events: auto;
  z-index: 2147483647;
}
.lsap-error-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #f87171;
  margin-top: 4px;
  flex-shrink: 0;
}
.lsap-error-text {
  flex: 1;
  min-width: 0;
  word-break: break-word;
}
.lsap-error-close {
  appearance: none;
  border: none;
  background: transparent;
  color: #fca5a5;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  padding: 0 2px;
  flex-shrink: 0;
}
.lsap-error-close:hover {
  color: #ffffff;
}
`;

function isExtensionContext(): boolean {
  return Boolean(typeof chrome !== 'undefined' && chrome?.runtime?.id && chrome.runtime.sendMessage);
}

function isSwWakeError(msg: string): boolean {
  return /receiving end does not exist|message port closed|context invalidated|could not establish connection/i.test(msg);
}

async function extensionSendMessage<T>(msg: unknown, retryCount = 1): Promise<T> {
  const sendOnce = (): Promise<T> =>
    new Promise((resolve, reject) => {
      if (!chrome?.runtime?.sendMessage) {
        reject(new Error('Extension runtime unavailable'));
        return;
      }
      chrome.runtime.sendMessage(msg, (response) => {
        const err = chrome.runtime?.lastError;
        if (err) {
          reject(new Error(err.message || 'Extension message failed'));
        } else {
          resolve(response as T);
        }
      });
    });

  try {
    return await sendOnce();
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    if (retryCount > 0 && isSwWakeError(m)) {
      await new Promise((r) => window.setTimeout(r, 180));
      return await extensionSendMessage<T>(msg, retryCount - 1);
    }
    throw err;
  }
}

async function apiGetJson<T>(path: string, timeoutMs = 10000): Promise<T> {
  if (window.__LIVESUB_BRIDGE__?.apiGetJson) {
    return await window.__LIVESUB_BRIDGE__.apiGetJson<T>(path, timeoutMs);
  }

  if (isExtensionContext()) {
    const res = await extensionSendMessage<{ ok: boolean; status: number; data?: T; error?: string }>({
      type: 'API_REQUEST',
      method: 'GET',
      path,
      timeoutMs,
    });
    if (!res?.ok) {
      throw new Error(res?.error || `HTTP ${res?.status ?? 0}`);
    }
    return res.data as T;
  }

  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      method: 'GET',
      signal: ctrl.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    window.clearTimeout(timer);
  }
}

async function apiPostJson<T>(path: string, body: unknown, timeoutMs = 45000): Promise<T> {
  // Electron <webview> IPC bridge — immune to site CSP, Mixed Content, and Private Network Access blocks
  if (window.__LIVESUB_BRIDGE__?.apiPostJson) {
    return await window.__LIVESUB_BRIDGE__.apiPostJson<T>(path, body, timeoutMs);
  }

  if (isExtensionContext()) {
    const res = await extensionSendMessage<{ ok: boolean; status: number; data?: T; error?: string }>({
      type: 'API_REQUEST',
      method: 'POST',
      path,
      body,
      timeoutMs,
    });
    if (!res?.ok) {
      throw new Error(res?.error || `HTTP ${res?.status ?? 0}`);
    }
    return res.data as T;
  }

  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    window.clearTimeout(timer);
  }
}

async function fetchImageAsDataUrl(img: HTMLImageElement, src: string): Promise<string> {
  // Fast path: draw directly onto canvas if same-origin or CORS-enabled
  if (img.complete && img.naturalWidth > 0) {
    try {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0);
        return c.toDataURL('image/jpeg', 0.9);
      }
    } catch {
      // Canvas tainted -> fall through to extension/fetch fallback
    }
  }

  if (src.startsWith('data:image/')) {
    return src;
  }

  // Electron <webview> IPC bridge — bypasses CORS & tainted canvas
  if (window.__LIVESUB_BRIDGE__?.fetchImageAsDataUrl && /^https?:\/\//i.test(src)) {
    return await window.__LIVESUB_BRIDGE__.fetchImageAsDataUrl(src, window.location.href);
  }

  // Extension MV3 path: background worker fetches using host permissions
  if (isExtensionContext()) {
    const res = await extensionSendMessage<{ ok: boolean; dataUrl?: string; error?: string }>({
      type: 'FETCH_IMAGE_BASE64',
      url: src,
    });
    if (res?.ok && res.dataUrl) {
      return res.dataUrl;
    }
    throw new Error(res?.error || 'Failed to fetch image via extension');
  }

  // Direct fetch fallback (works when server sends CORS headers or inside relaxed partitions)
  const resp = await fetch(src, { credentials: 'include' });
  if (!resp.ok) {
    throw new Error(`Image fetch HTTP ${resp.status}`);
  }
  const blob = await resp.blob();
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('FileReader failed'));
    reader.readAsDataURL(blob);
  });
}

function getEffectiveImageSrc(img: HTMLImageElement): string {
  const cur = img.currentSrc || img.getAttribute('src') || '';
  if (cur && !cur.startsWith('data:image/svg') && !/spacer|blank|placeholder|loading\.(gif|png|webp)/i.test(cur)) {
    return cur;
  }
  for (const attr of LAZY_ATTRS) {
    const val = img.getAttribute(attr);
    if (val && val.trim() && !val.startsWith('data:image/svg')) {
      return val.trim();
    }
  }
  return '';
}

function triggerLazyLoad(img: HTMLImageElement): void {
  const hasRealSrc =
    img.getAttribute('src') &&
    !/spacer|blank|placeholder|loading\.(gif|png|webp)/i.test(img.getAttribute('src') || '') &&
    !String(img.getAttribute('src')).startsWith('data:image/svg');

  if (!hasRealSrc) {
    for (const attr of LAZY_ATTRS) {
      const val = img.getAttribute(attr);
      if (val && val.trim()) {
        img.setAttribute('src', val.trim());
        break;
      }
    }
  }
  if (img.getAttribute('loading') === 'lazy') {
    img.setAttribute('loading', 'eager');
  }
  img.loading = 'eager';
  img.decoding = 'sync';
}

function isLikelyAdOrChrome(img: HTMLImageElement): boolean {
  if (img.closest(EXCLUDED_MANGA_ANCESTORS)) return true;
  if (img.closest(`[id="${ROOT_ID}"], [data-livesub-skip]`)) return true;
  const meta = `${img.className || ''} ${img.id || ''} ${img.alt || ''} ${img.getAttribute('data-role') || ''}`;
  if (AD_CLASS_RE.test(meta)) return true;
  const parent = img.parentElement;
  if (parent) {
    const pMeta = `${parent.className || ''} ${parent.id || ''}`;
    if (AD_CLASS_RE.test(pMeta)) return true;
  }
  return false;
}

function classifyMangaImage(img: HTMLImageElement): boolean {
  if (isLikelyAdOrChrome(img)) return false;
  const src = getEffectiveImageSrc(img);
  if (!src) return false;
  if (/\.svg(\?|$)/i.test(src) || src.startsWith('data:image/svg')) return false;

  const rect = img.getBoundingClientRect();
  const rw = rect.width;
  const rh = rect.height;
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;

  // Reject poster/ad thumbnails wrapped in clickable links unless genuine full-size manga page
  if (img.closest('a[href]')) {
    if (rw < 520 || rh < 650) return false;
  }

  // Require real manga page size (or tall webtoon strip)
  const isRealPage = (w: number, h: number): boolean => {
    const isTallStrip = w >= 380 && h >= w * 1.25;
    return (w >= 450 && h >= 550) || isTallStrip;
  };

  if (nw > 0 && nh > 0) {
    if (!isRealPage(nw, nh)) return false;
    const natAspect = nw / nh;
    if (natAspect > 4 || natAspect < 0.05) return false;
  } else {
    // Not loaded yet: only accept if rendered size or explicit width/height suggests a comic page
    const attrW = Number(img.getAttribute('width') || 0);
    const attrH = Number(img.getAttribute('height') || 0);
    const estW = Math.max(rw, attrW);
    const estH = Math.max(rh, attrH);
    if (!isRealPage(estW, estH)) return false;
    const estAspect = estW / estH;
    if (estAspect > 4 || estAspect < 0.05) return false;
  }

  // Rendered check when visible in layout
  if (rw > 0 && rh > 0) {
    if (!isRealPage(rw, rh)) return false;
    const renAspect = rw / rh;
    if (renAspect > 4 || renAspect < 0.05) return false;
  }

  return true;
}

function shouldSkipTextNode(textNode: Text, sourceLang: string, mangaImgs: Set<HTMLImageElement>): boolean {
  const parent = textNode.parentElement;
  if (!parent) return true;
  if (EXCLUDED_WEB_TAGS.has(parent.tagName)) return true;
  if (parent.closest(`#${ROOT_ID}, [data-livesub-skip], [data-livesub-orig], .livesub-text-node, [contenteditable="true"], code, pre, script, style, textarea, input, select, svg, video, audio`)) {
    return true;
  }
  // Skip inside any container wrapping classified manga images
  for (const mImg of mangaImgs) {
    if (parent.contains(mImg)) return true;
  }

  const raw = textNode.nodeValue || '';
  const trimmed = raw.trim();
  const hasCjk = CJK_RE.test(trimmed);
  const minLen = hasCjk ? 2 : 3;
  if (trimmed.length < minLen || trimmed.length > 1800) return true;
  if (URL_ONLY_RE.test(trimmed)) return true;
  if (!hasCjk && !LATIN_WORD_RE.test(trimmed)) return true;

  // Skip already-Vietnamese text in auto mode
  if (sourceLang === 'auto' && !CJK_RE.test(trimmed)) {
    const vnMatches = trimmed.match(VIETNAMESE_DIACRITIC_RE);
    const letters = (trimmed.match(/[a-zA-Z\u00C0-\u024F\u1E00-\u1EFF]/g) || []).length;
    if (vnMatches && letters > 0 && vnMatches.length / letters >= 0.08) {
      return true;
    }
  }

  // Skip hidden elements
  const style = window.getComputedStyle(parent);
  if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
    return true;
  }
  return false;
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  const words = cleaned.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) {
        lines.push(current);
        current = word;
      } else {
        // Hard-break a single overly long word
        let chunk = '';
        for (const ch of word) {
          if (ctx.measureText(chunk + ch).width > maxWidth && chunk) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        current = chunk;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

function chooseLuminanceColor(rgb: [number, number, number]): string {
  const lum = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
  return lum > 140 ? '#111318' : '#f8fafc';
}

function renderMangaBubbleText(
  ctx: CanvasRenderingContext2D,
  bubble: MangaBubble,
  scaleX: number,
  scaleY: number,
): void {
  const text = (bubble.translated || '').trim();
  if (!text) return;

  const [bx, by, bw, bh] = bubble.bbox;
  const x = bx * scaleX;
  const y = by * scaleY;
  const w = bw * scaleX;
  const h = bh * scaleY;
  if (w < 12 || h < 12) return;

  const isVertical = bubble.orientation === 'vertical' || h > w * 1.45;
  const padX = Math.max(4, w * (isVertical ? 0.06 : 0.08));
  const padY = Math.max(4, h * (isVertical ? 0.06 : 0.08));
  const innerW = Math.max(10, w - padX * 2);
  const innerH = Math.max(10, h - padY * 2);

  // Subtle fill safety for solid bubbles so edges look razor-clean
  if (bubble.is_solid_bg && bubble.inpaint_method === 'solid_fill') {
    const [r, g, b] = bubble.bg_color;
    ctx.save();
    ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
    const radius = Math.min(w, h) * 0.16;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    ctx.fill();
    ctx.restore();
  }

  const maxFont = Math.min(30, Math.max(11, Math.min(innerW, innerH) * 0.34, h * 0.26));
  const minFont = 8.5;
  let bestFont = minFont;
  let bestLines: string[] = [text];
  const lineHeightFactor = 1.18;

  // Binary search best font size that fits cleanly inside the bubble
  let lo = minFont;
  let hi = maxFont;
  for (let i = 0; i < 10; i++) {
    const mid = (lo + hi) / 2;
    ctx.font = `700 ${mid.toFixed(1)}px ${COMIC_FONT_STACK}`;
    const lines = wrapLines(ctx, text, innerW);
    const totalH = lines.length * mid * lineHeightFactor;
    const widest = lines.reduce((m, ln) => Math.max(m, ctx.measureText(ln).width), 0);
    if (totalH <= innerH && widest <= innerW * 1.02) {
      bestFont = mid;
      bestLines = lines;
      lo = mid;
    } else {
      hi = mid;
    }
  }

  // Final pass with chosen font
  ctx.save();
  ctx.font = `700 ${bestFont.toFixed(1)}px ${COMIC_FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const lineH = bestFont * lineHeightFactor;
  const totalH = bestLines.length * lineH;
  const cx = x + w / 2;
  const startY = y + h / 2 - totalH / 2 + lineH / 2;

  const [tr, tg, tb] = bubble.text_color ?? [15, 15, 15];
  const fillStyle =
    bubble.text_color && bubble.text_color.length === 3
      ? `rgb(${tr}, ${tg}, ${tb})`
      : chooseLuminanceColor(bubble.bg_color ?? [255, 255, 255]);

  // Add subtle outline halo on complex/LaMa artwork so typography pops crisply
  const needsHalo = !bubble.is_solid_bg || bubble.inpaint_method === 'lama';
  if (needsHalo) {
    const lum = 0.299 * tr + 0.587 * tg + 0.114 * tb;
    ctx.strokeStyle = lum > 140 ? 'rgba(10, 12, 18, 0.92)' : 'rgba(255, 255, 255, 0.92)';
    ctx.lineWidth = Math.max(2.2, bestFont * 0.18);
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
  }

  ctx.fillStyle = fillStyle;
  for (let i = 0; i < bestLines.length; i++) {
    const ly = startY + i * lineH;
    if (needsHalo) {
      ctx.strokeText(bestLines[i], cx, ly, innerW + 2);
    }
    ctx.fillText(bestLines[i], cx, ly, innerW + 2);
  }
  ctx.restore();
}

function createAutopilot(): AutopilotHandle {
  // Clean up any prior instance if re-injected
  if (window.__LIVESUB_AUTOPILOT__) {
    try {
      window.__LIVESUB_AUTOPILOT__.destroy();
    } catch {
      // ignore
    }
  }

  let config: ConfigObject = { ...DEFAULT_CONFIG };
  let activeMode: ActiveMode = 'idle';
  let backendConnected = false;
  let lastError: string | null = null;
  let dismissedError: string | null = null;
  let hostProvidesWs = window.__LIVESUB_HOST__ === 'electron-webview' || isExtensionContext();
  let peeking = false;
  let destroyed = false;

  const statusListeners = new Set<(s: AutopilotStatus) => void>();
  const videos = new Map<HTMLVideoElement, VideoEntry>();
  const mangaEntries = new Map<HTMLImageElement, MangaEntry>();
  const mangaUrlCache = new Map<string, MangaTranslateResponse>();
  const mangaQueue: MangaEntry[] = [];
  let activeMangaWorkers = 0;
  let nextId = 1;

  const textRecords: TextRecord[] = [];
  const pendingTextNodes = new Set<Text>();
  let textFlushTimer: number | null = null;
  let textInFlight = false;
  let activeActionPill: HTMLDivElement | null = null;
  let pillHideTimer: number | null = null;
  let activeRecordForPill: TextRecord | null = null;
  let activeVariantBar: HTMLDivElement | null = null;
  let activeReverseTarget: HTMLElement | null = null;
  let lastReverseBilingual = false;
  let lastReverseInFlight = false;

  let lastAudioSub: SubtitleAudioPayload | null = null;
  let lastAudioAt = 0;
  let browserAudioActive = false;
  let lastAudioStartTryAt = 0;
  let noPlayingVideoSince = 0;
  let lastAudioPollAt = 0;
  let extPort: {
    postMessage: (msg: unknown) => void;
    disconnect: () => void;
    onMessage: { addListener: (fn: (msg: unknown) => void) => void };
    onDisconnect: { addListener: (fn: () => void) => void };
  } | null = null;
  let extPortPingTimer: number | null = null;
  let extPortReconnectTimer: number | null = null;
  let ws: WebSocket | null = null;
  let wsReconnectTimer: number | null = null;
  let wsAttempts = 0;

  let rafSyncId: number | null = null;
  let videoPollTimer: number | null = null;
  let scanDebounceTimer: number | null = null;

  // --- Draggable & Resizable Floating Subtitle Box (null = default in-place over original sub) ---
  interface CustomSubBox {
    x: number;
    y: number;
    w: number;
    h: number;
    fontScale: number;
  }
  const SUB_BOX_STORAGE_KEY = 'livesub_web_subbox_v1';
  let customSubBox: CustomSubBox | null = null;
  try {
    const rawSaved = window.localStorage.getItem(SUB_BOX_STORAGE_KEY);
    if (rawSaved) {
      const parsed = JSON.parse(rawSaved) as Partial<CustomSubBox>;
      if (
        typeof parsed.x === 'number' &&
        typeof parsed.y === 'number' &&
        typeof parsed.w === 'number' &&
        typeof parsed.h === 'number'
      ) {
        customSubBox = {
          x: Math.max(8, Math.min(window.innerWidth - 180, parsed.x)),
          y: Math.max(36, Math.min(window.innerHeight - 60, parsed.y)),
          w: Math.max(180, Math.min(window.innerWidth - 16, parsed.w)),
          h: Math.max(46, Math.min(window.innerHeight - 48, parsed.h)),
          fontScale: Math.max(0.65, Math.min(2.2, Number(parsed.fontScale) || 1)),
        };
      }
    }
  } catch {
    customSubBox = null;
  }

  function saveCustomSubBox(next: CustomSubBox | null): void {
    customSubBox = next;
    try {
      if (next) {
        window.localStorage.setItem(SUB_BOX_STORAGE_KEY, JSON.stringify(next));
      } else {
        window.localStorage.removeItem(SUB_BOX_STORAGE_KEY);
      }
    } catch {
      // ignore storage quota/sandbox errors
    }
  }

  let customSubEl: HTMLDivElement | null = null;
  let customSubBodyEl: HTMLDivElement | null = null;
  let customSubInteractMode: 'none' | 'drag' | 'resize' = 'none';
  let dragOrigin = { mx: 0, my: 0, x: 0, y: 0, w: 0, h: 0 };

  let hoverImgBtn: HTMLButtonElement | null = null;
  let hoverImgTarget: HTMLImageElement | null = null;
  let hoverImgHideTimer: number | null = null;

  // Create Shadow DOM isolated root
  const existingRoot = document.getElementById(ROOT_ID);
  if (existingRoot) existingRoot.remove();

  const rootHost = document.createElement('div');
  rootHost.id = ROOT_ID;
  rootHost.setAttribute('data-livesub-skip', 'true');
  const shadow = rootHost.attachShadow({ mode: 'open' });
  const styleEl = document.createElement('style');
  styleEl.textContent = SHADOW_CSS;
  const stage = document.createElement('div');
  stage.className = 'lsap-stage';
  shadow.appendChild(styleEl);
  shadow.appendChild(stage);
  document.documentElement.appendChild(rootHost);

  let errorBanner: HTMLDivElement | null = null;

  function renderErrorBanner(): void {
    if (!config.autopilot_enabled || !lastError || lastError === dismissedError) {
      errorBanner?.remove();
      errorBanner = null;
      return;
    }
    if (!errorBanner) {
      errorBanner = document.createElement('div');
      errorBanner.className = 'lsap-error-banner';
      const dot = document.createElement('span');
      dot.className = 'lsap-error-dot';
      const txt = document.createElement('span');
      txt.className = 'lsap-error-text';
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'lsap-error-close';
      closeBtn.textContent = '×';
      closeBtn.title = 'Ẩn thông báo lỗi';
      closeBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dismissedError = lastError;
        renderErrorBanner();
      });
      errorBanner.appendChild(dot);
      errorBanner.appendChild(txt);
      errorBanner.appendChild(closeBtn);
      stage.appendChild(errorBanner);
    }
    const textEl = errorBanner.querySelector('.lsap-error-text');
    if (textEl) textEl.textContent = `LiveSub lỗi: ${lastError}`;
  }

  function setLastError(msg: string | null): void {
    const clean = msg ? msg.trim().slice(0, 260) : null;
    if (clean === lastError) return;
    lastError = clean;
    if (!clean) dismissedError = null;
    renderErrorBanner();
    emitStatus();
  }

  const resizeObserver = new ResizeObserver(() => scheduleSync());
  const mutationObserver = new MutationObserver((mutations) => {
    if (destroyed) return;
    let relevant = false;
    for (const m of mutations) {
      if (m.target === rootHost || rootHost.contains(m.target)) continue;
      if (m.type === 'childList' && (m.addedNodes.length > 0 || m.removedNodes.length > 0)) {
        relevant = true;
        break;
      }
      if (m.type === 'characterData') {
        const parent = m.target.parentElement;
        if (!parent || !parent.closest('.livesub-text-node')) {
          relevant = true;
          break;
        }
      }
      if (m.type === 'attributes' && (m.attributeName === 'src' || m.attributeName === 'data-src')) {
        relevant = true;
        break;
      }
    }
    if (relevant) scheduleScan();
  });

  function emitStatus(): void {
    const status = getStatus();
    for (const cb of statusListeners) {
      try {
        cb(status);
      } catch {
        // ignore
      }
    }
    if (isExtensionContext()) {
      extensionSendMessage({ type: 'AUTOPILOT_TAB_STATUS', status }).catch(() => {});
    }
  }

  function recomputeActiveMode(): void {
    if (!config.autopilot_enabled) {
      activeMode = 'idle';
      return;
    }
    let hasPlayingVideo = false;
    let hasHardsub = false;
    const now = Date.now();
    for (const entry of videos.values()) {
      if (!entry.el.paused && !entry.el.ended && entry.el.readyState >= 2) {
        hasPlayingVideo = true;
        if (entry.blocks.length > 0 && now - entry.lastHardsubAt < 2500) {
          hasHardsub = true;
        }
      }
    }
    if (hasHardsub) {
      activeMode = 'video_ocr';
    } else if (hasPlayingVideo) {
      activeMode = 'video_audio';
    } else if (mangaEntries.size > 0) {
      activeMode = 'manga';
    } else {
      activeMode = 'idle';
    }
  }

  function getStatus(): AutopilotStatus {
    let mangaTranslatedCount = 0;
    let mangaPendingCount = 0;
    for (const e of mangaEntries.values()) {
      if (e.state === 'done') mangaTranslatedCount++;
      else if (e.state === 'queued' || e.state === 'loading') mangaPendingCount++;
    }
    let corsAudioFallback = false;
    for (const v of videos.values()) {
      if (v.tainted) {
        corsAudioFallback = true;
        break;
      }
    }
    return {
      enabled: config.autopilot_enabled,
      activeMode,
      videoCount: videos.size,
      mangaTranslatedCount,
      mangaPendingCount,
      webTranslatedCount: textRecords.length,
      corsAudioFallback,
      backendConnected,
      peeking,
      lastError,
    };
  }

  function updateFullscreenMount(): void {
    const fsEl = document.fullscreenElement as HTMLElement | null;
    const targetParent = fsEl || document.documentElement;
    if (rootHost.parentElement !== targetParent) {
      targetParent.appendChild(rootHost);
    }
    scheduleSync();
  }

  function setPeekState(next: boolean): void {
    if (peeking === next) return;
    peeking = next;
    // Update manga & video overlay visibility
    for (const m of mangaEntries.values()) {
      if (m.canvas) {
        m.canvas.classList.toggle('lsap-peeking', peeking || m.hoverPeek);
      }
    }
    for (const v of videos.values()) {
      v.ocrLayer.classList.toggle('lsap-peeking', peeking);
      v.audioLayer.classList.toggle('lsap-peeking', peeking);
    }
    if (customSubEl) {
      customSubEl.classList.toggle('lsap-peeking', peeking);
    }
    // Toggle static web text nodes between original, translated, and bilingual mode
    for (const rec of textRecords) {
      applyTextRecordRender(rec);
    }
    emitStatus();
  }

  async function copyToClipboard(text: string): Promise<boolean> {
    if (!text) return false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fallback below
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }

  function applyTextRecordRender(rec: TextRecord): void {
    if (!rec.span.isConnected) return;
    const isPeekingNow = peeking || rec.hoverPeek;
    if (isPeekingNow) {
      rec.span.style.cssText = 'display:inline;font:inherit;color:inherit;background:transparent;';
      rec.origEl.style.display = 'none';
      rec.transEl.style.display = 'inline';
      rec.transEl.textContent = rec.original;
      return;
    }

    if (config.web_bilingual_mode) {
      rec.span.style.cssText =
        'display:inline-flex;flex-direction:column;align-items:flex-start;gap:1px;vertical-align:baseline;font:inherit;color:inherit;background:transparent;';
      rec.origEl.style.display = 'block';
      rec.origEl.textContent = rec.original.trim();
      rec.transEl.style.display = 'block';
      rec.transEl.textContent = rec.translated.trim();
    } else {
      rec.span.style.cssText = 'display:inline;font:inherit;color:inherit;background:transparent;';
      rec.origEl.style.display = 'none';
      rec.transEl.style.display = 'inline';
      rec.transEl.textContent = rec.translated;
    }
  }

  function hideActionPill(immediate = false): void {
    if (pillHideTimer !== null) {
      window.clearTimeout(pillHideTimer);
      pillHideTimer = null;
    }
    if (immediate) {
      activeActionPill?.remove();
      activeActionPill = null;
      activeRecordForPill = null;
      return;
    }
    pillHideTimer = window.setTimeout(() => {
      pillHideTimer = null;
      activeActionPill?.remove();
      activeActionPill = null;
      activeRecordForPill = null;
    }, 240);
  }

  function showActionPillForRecord(rec: TextRecord): void {
    if (destroyed || !config.autopilot_enabled) return;
    if (pillHideTimer !== null) {
      window.clearTimeout(pillHideTimer);
      pillHideTimer = null;
    }
    if (activeRecordForPill === rec && activeActionPill) return;
    activeActionPill?.remove();
    activeRecordForPill = rec;

    const pill = document.createElement('div');
    pill.className = 'lsap-action-pill';
    pill.addEventListener('mouseenter', () => {
      if (pillHideTimer !== null) {
        window.clearTimeout(pillHideTimer);
        pillHideTimer = null;
      }
    });
    pill.addEventListener('mouseleave', () => {
      hideActionPill(false);
    });

    for (const tag of rec.hashtags.slice(0, 6)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lsap-chip-btn';
      btn.textContent = tag;
      btn.title = `Copy hashtag gốc: ${tag}`;
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        void copyToClipboard(tag).then((ok) => {
          if (ok) {
            btn.textContent = 'Đã copy!';
            btn.classList.add('copied');
            window.setTimeout(() => {
              btn.textContent = tag;
              btn.classList.remove('copied');
            }, 1100);
          }
        });
      });
      pill.appendChild(btn);
    }

    const origBtn = document.createElement('button');
    origBtn.type = 'button';
    origBtn.className = 'lsap-chip-btn orig';
    origBtn.textContent = 'Copy gốc';
    origBtn.title = rec.original.trim().slice(0, 200);
    origBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      void copyToClipboard(rec.original.trim()).then((ok) => {
        if (ok) {
          origBtn.textContent = 'Đã copy!';
          origBtn.classList.add('copied');
          window.setTimeout(() => {
            origBtn.textContent = 'Copy gốc';
            origBtn.classList.remove('copied');
          }, 1100);
        }
      });
    });
    pill.appendChild(origBtn);

    stage.appendChild(pill);
    activeActionPill = pill;

    const r = rec.span.getBoundingClientRect();
    const pillRect = pill.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - pillRect.width - 8, r.left));
    const top =
      r.top - pillRect.height - 6 >= 8
        ? r.top - pillRect.height - 6
        : Math.min(window.innerHeight - pillRect.height - 8, r.bottom + 6);
    pill.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  }

  // --- In-Input Reverse Translation (Alt+Enter / Alt+Shift+Enter) ---
  function isEditableElement(el: EventTarget | null): el is HTMLInputElement | HTMLTextAreaElement | HTMLElement {
    if (!(el instanceof HTMLElement)) return false;
    if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
    if (el instanceof HTMLInputElement) {
      const t = (el.type || 'text').toLowerCase();
      return ['text', 'search', 'url', ''].includes(t) && !el.readOnly && !el.disabled;
    }
    return el.isContentEditable;
  }

  function readEditableText(el: HTMLElement): string {
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      return el.value;
    }
    return el.innerText || el.textContent || '';
  }

  function writeEditableText(el: HTMLElement, text: string): void {
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (nativeSetter) {
        nativeSetter.call(el, text);
      } else {
        el.value = text;
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }

    // contenteditable (Telegram Web, Discord Web, YouTube comments, etc.)
    el.focus();
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
      const inserted = document.execCommand('insertText', false, text);
      if (!inserted) {
        el.textContent = text;
      }
    } else {
      el.textContent = text;
    }
    el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function detectReverseMode(el: HTMLElement, text: string): ReverseMode {
    if (text.trim().startsWith('#')) return 'hashtag';
    if (el instanceof HTMLInputElement && (el.type || '').toLowerCase() === 'search') return 'search';
    if (el.getAttribute('role') === 'searchbox') return 'search';
    if (el.closest('form[role="search"], [role="search"]')) return 'search';
    const meta = `${el.getAttribute('name') || ''} ${el.id || ''} ${el.getAttribute('placeholder') || ''} ${el.getAttribute('aria-label') || ''}`.toLowerCase();
    if (/(search|query|tim\s*kiem|tìm\s*kiếm|搜索|检索|検索|검색|q\b)/i.test(meta)) return 'search';
    return 'chat';
  }

  function detectPageTargetLang(): string {
    const cfgLang = config.reverse_target_lang;
    if (cfgLang && cfgLang !== 'auto') return cfgLang;
    const sample = `${document.title || ''} ${(document.body?.innerText || '').slice(0, 3000)}`;
    const kana = (sample.match(/[\u3040-\u30ff]/g) || []).length;
    const hangul = (sample.match(/[\uac00-\ud7af]/g) || []).length;
    const han = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
    const cyr = (sample.match(/[\u0400-\u04ff]/g) || []).length;
    const thai = (sample.match(/[\u0e00-\u0e7f]/g) || []).length;
    if (kana > 8) return 'ja';
    if (hangul > 8) return 'ko';
    if (han > 10) return 'zh';
    if (cyr > 15) return 'ru';
    if (thai > 15) return 'th';
    const htmlLang = (document.documentElement.lang || '').slice(0, 2).toLowerCase();
    if (htmlLang && htmlLang !== 'vi') return htmlLang;
    return 'en';
  }

  function hideVariantBar(): void {
    activeVariantBar?.remove();
    activeVariantBar = null;
    activeReverseTarget = null;
  }

  function showVariantBar(
    el: HTMLElement,
    res: ReverseTranslateResponse | null,
    statusText: string,
    bilingual: boolean,
  ): void {
    activeVariantBar?.remove();
    const bar = document.createElement('div');
    bar.className = 'lsap-variant-bar';

    const head = document.createElement('div');
    head.className = 'lsap-variant-head';
    const st = document.createElement('span');
    st.className = 'lsap-variant-status';
    st.textContent = statusText;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'lsap-variant-close';
    closeBtn.textContent = '×';
    closeBtn.title = 'Đóng (Esc)';
    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hideVariantBar();
    });
    head.appendChild(st);
    head.appendChild(closeBtn);
    bar.appendChild(head);

    if (res && res.variants && res.variants.length > 0) {
      const row = document.createElement('div');
      row.className = 'lsap-variant-row';
      for (const v of res.variants.slice(0, 3)) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'lsap-variant-chip';
        chip.title = v.note || 'Nhấn để thay thế';
        const txt = document.createElement('span');
        txt.className = 'lsap-variant-text';
        txt.textContent = v.text;
        chip.appendChild(txt);
        if (v.note) {
          const note = document.createElement('span');
          note.className = 'lsap-variant-note';
          note.textContent = v.note;
          chip.appendChild(note);
        }
        chip.addEventListener('mousedown', (e) => {
          // Keep focus from getting swallowed before swapping
          e.preventDefault();
        });
        chip.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const replacement = bilingual ? `${res.original}\n${v.text}` : v.text;
          writeEditableText(el, replacement);
          void copyToClipboard(replacement);
        });
        row.appendChild(chip);
      }
      bar.appendChild(row);
    }

    stage.appendChild(bar);
    activeVariantBar = bar;
    activeReverseTarget = el;

    const r = el.getBoundingClientRect();
    const barRect = bar.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - barRect.width - 8, r.left));
    const top =
      r.top - barRect.height - 8 >= 8
        ? r.top - barRect.height - 8
        : Math.min(window.innerHeight - barRect.height - 8, r.bottom + 8);
    bar.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  }

  async function triggerReverseInInput(el: HTMLElement, bilingual: boolean): Promise<void> {
    if (lastReverseInFlight) return;
    const raw = readEditableText(el).trim();
    if (!raw) return;

    const mode = detectReverseMode(el, raw);
    const targetLang = detectPageTargetLang();
    lastReverseInFlight = true;
    lastReverseBilingual = bilingual;
    showVariantBar(el, null, `Đang dịch ngược (${targetLang.toUpperCase()} · ${mode})...`, bilingual);

    try {
      const res = await apiPostJson<ReverseTranslateResponse>(
        '/api/translate/reverse',
        {
          text: raw,
          source_lang: 'vi',
          target_lang: targetLang,
          mode,
          bilingual,
          include_variants: true,
          page_context: document.title || null,
        },
        20000,
      );
      backendConnected = true;
      setLastError(null);
      const outText = bilingual ? res.bilingual_text : res.primary;
      writeEditableText(el, outText);
      showVariantBar(
        el,
        res,
        `${res.target_lang.toUpperCase()} · ${res.mode} · ${res.latency_ms}ms`,
        lastReverseBilingual,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLastError(`Dịch ngược: ${msg}`);
      showVariantBar(el, null, `Lỗi dịch ngược: ${msg}`, bilingual);
      window.setTimeout(() => {
        if (activeReverseTarget === el) hideVariantBar();
      }, 2800);
    } finally {
      lastReverseInFlight = false;
    }
  }

  function handlePointerDownGlobal(e: PointerEvent): void {
    if (!activeVariantBar) return;
    const path = e.composedPath();
    if (path.includes(activeVariantBar) || (activeReverseTarget && path.includes(activeReverseTarget))) {
      return;
    }
    hideVariantBar();
  }

  function handleKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape' && activeVariantBar) {
      hideVariantBar();
      return;
    }
    if (e.altKey && e.key === 'Enter' && isEditableElement(e.target)) {
      e.preventDefault();
      e.stopPropagation();
      void triggerReverseInInput(e.target, e.shiftKey);
      return;
    }
    if (e.key === 'Alt') {
      setPeekState(true);
    }
  }
  function handleKeyUp(e: KeyboardEvent): void {
    if (e.key === 'Alt') {
      setPeekState(false);
    }
  }
  function handleBlur(): void {
    if (peeking) setPeekState(false);
  }

  // --- Video Detection & Overlays ---
  function attachVideo(el: HTMLVideoElement): void {
    if (videos.has(el)) return;
    const id = `v-${nextId++}`;
    const container = document.createElement('div');
    container.className = 'lsap-video-box';
    const ocrLayer = document.createElement('div');
    ocrLayer.className = 'lsap-ocr-layer';
    const audioLayer = document.createElement('div');
    audioLayer.className = 'lsap-audio-layer';
    container.appendChild(ocrLayer);
    container.appendChild(audioLayer);
    stage.appendChild(container);

    let captureCanvas: HTMLCanvasElement | OffscreenCanvas | null = null;
    try {
      if (typeof OffscreenCanvas !== 'undefined') {
        captureCanvas = new OffscreenCanvas(640, 360);
      } else {
        captureCanvas = document.createElement('canvas');
      }
    } catch {
      captureCanvas = document.createElement('canvas');
    }

    let diffCanvas: HTMLCanvasElement | null = null;
    try {
      diffCanvas = document.createElement('canvas');
      diffCanvas.width = 64;
      diffCanvas.height = 16;
    } catch {
      diffCanvas = null;
    }

    const entry: VideoEntry = {
      id,
      el,
      container,
      ocrLayer,
      audioLayer,
      tainted: false,
      inFlight: false,
      lastCaptureAt: 0,
      lastHardsubAt: 0,
      lastStripSentAt: 0,
      playingSince: 0,
      emptyOcrStreak: 0,
      videoFrameDirty: true,
      blocks: [],
      frameCounter: 0,
      captureCanvas,
      diffCanvas,
      lastStripSig: null,
      lastRectKey: '',
    };
    const rVfc = (el as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
    }).requestVideoFrameCallback;
    if (typeof rVfc === 'function') {
      const markFrame = () => {
        if (destroyed || !videos.has(el)) return;
        entry.videoFrameDirty = true;
        try {
          rVfc.call(el, markFrame);
        } catch {
          // ignore if video detached
        }
      };
      try {
        rVfc.call(el, markFrame);
      } catch {
        // ignore
      }
    }
    videos.set(el, entry);
    resizeObserver.observe(el);
    renderVideoAudio(entry);
    syncVideoRect(entry);
    recomputeActiveMode();
    emitStatus();
  }

  function detachVideo(el: HTMLVideoElement): void {
    const entry = videos.get(el);
    if (!entry) return;
    resizeObserver.unobserve(el);
    entry.container.remove();
    videos.delete(el);
    recomputeActiveMode();
    emitStatus();
  }

  function syncVideoRect(entry: VideoEntry): void {
    const rect = entry.el.getBoundingClientRect();
    const visible =
      config.autopilot_enabled &&
      rect.width >= 160 &&
      rect.height >= 90 &&
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < window.innerHeight &&
      rect.left < window.innerWidth;

    const key = `${visible ? 1 : 0}:${Math.round(rect.left)}:${Math.round(rect.top)}:${Math.round(rect.width)}:${Math.round(rect.height)}`;
    if (key === entry.lastRectKey) return;
    entry.lastRectKey = key;

    if (!visible) {
      entry.container.style.display = 'none';
      return;
    }
    entry.container.style.display = 'block';
    entry.container.style.transform = `translate3d(${Math.round(rect.left)}px, ${Math.round(rect.top)}px, 0)`;
    entry.container.style.width = `${Math.round(rect.width)}px`;
    entry.container.style.height = `${Math.round(rect.height)}px`;

    if (entry.blocks.length > 0) {
      renderVideoOcrBlocks(entry, rect.width, rect.height);
    }
  }

  function getRenderedVideoRect(
    el: HTMLVideoElement,
    displayW: number,
    displayH: number,
  ): { offsetX: number; offsetY: number; contentW: number; contentH: number } {
    const vw = el.videoWidth || 0;
    const vh = el.videoHeight || 0;
    if (vw <= 0 || vh <= 0 || displayW <= 0 || displayH <= 0) {
      return { offsetX: 0, offsetY: 0, contentW: displayW, contentH: displayH };
    }
    const fit = (window.getComputedStyle(el).objectFit || 'contain').toLowerCase();
    if (fit === 'fill' || fit === 'none') {
      return { offsetX: 0, offsetY: 0, contentW: displayW, contentH: displayH };
    }
    const videoRatio = vw / vh;
    const boxRatio = displayW / displayH;
    let contentW = displayW;
    let contentH = displayH;
    if (fit === 'cover') {
      if (videoRatio > boxRatio) {
        contentH = displayH;
        contentW = displayH * videoRatio;
      } else {
        contentW = displayW;
        contentH = displayW / videoRatio;
      }
    } else {
      // contain / scale-down (default for YouTube, HTML5 players, vertical 9:16 shorts)
      if (videoRatio > boxRatio) {
        contentW = displayW;
        contentH = displayW / videoRatio;
      } else {
        contentH = displayH;
        contentW = displayH * videoRatio;
      }
    }
    return {
      offsetX: (displayW - contentW) / 2,
      offsetY: (displayH - contentH) / 2,
      contentW,
      contentH,
    };
  }

  function ensureCustomSubElement(): HTMLDivElement {
    if (customSubEl && customSubBodyEl) return customSubEl;
    const box = document.createElement('div');
    box.className = 'lsap-custom-sub';

    const ctrls = document.createElement('div');
    ctrls.className = 'lsap-sub-controls';

    const btnSmaller = document.createElement('button');
    btnSmaller.type = 'button';
    btnSmaller.className = 'lsap-sub-ctrl-btn';
    btnSmaller.textContent = 'A-';
    btnSmaller.title = 'Thu nhỏ cỡ chữ phụ đề';
    btnSmaller.addEventListener('pointerdown', (e) => e.stopPropagation());
    btnSmaller.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!customSubBox) return;
      saveCustomSubBox({
        ...customSubBox,
        fontScale: Math.max(0.65, Number((customSubBox.fontScale - 0.12).toFixed(2))),
      });
      renderCustomSubBox();
    });

    const btnLarger = document.createElement('button');
    btnLarger.type = 'button';
    btnLarger.className = 'lsap-sub-ctrl-btn';
    btnLarger.textContent = 'A+';
    btnLarger.title = 'Phóng to cỡ chữ phụ đề';
    btnLarger.addEventListener('pointerdown', (e) => e.stopPropagation());
    btnLarger.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!customSubBox) return;
      saveCustomSubBox({
        ...customSubBox,
        fontScale: Math.min(2.2, Number((customSubBox.fontScale + 0.12).toFixed(2))),
      });
      renderCustomSubBox();
    });

    const btnReset = document.createElement('button');
    btnReset.type = 'button';
    btnReset.className = 'lsap-sub-ctrl-btn';
    btnReset.textContent = '↺ Đè sub gốc';
    btnReset.title = 'Trả phụ đề về vị trí mặc định đè lên sub gốc';
    btnReset.addEventListener('pointerdown', (e) => e.stopPropagation());
    btnReset.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      saveCustomSubBox(null);
      if (customSubEl) customSubEl.style.display = 'none';
      for (const v of videos.values()) {
        const r = v.el.getBoundingClientRect();
        renderVideoOcrBlocks(v, r.width, r.height);
        renderVideoAudio(v);
      }
    });

    ctrls.appendChild(btnSmaller);
    ctrls.appendChild(btnLarger);
    ctrls.appendChild(btnReset);

    const body = document.createElement('div');
    body.className = 'lsap-custom-sub-body';

    const resizeHandle = document.createElement('div');
    resizeHandle.className = 'lsap-resize-handle';
    resizeHandle.title = 'Kéo để phóng to / thu nhỏ khung phụ đề';
    resizeHandle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !customSubBox) return;
      e.preventDefault();
      e.stopPropagation();
      customSubInteractMode = 'resize';
      dragOrigin = {
        mx: e.clientX,
        my: e.clientY,
        x: customSubBox.x,
        y: customSubBox.y,
        w: customSubBox.w,
        h: customSubBox.h,
      };
      box.classList.add('dragging');
    });

    box.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !customSubBox) return;
      e.preventDefault();
      e.stopPropagation();
      customSubInteractMode = 'drag';
      dragOrigin = {
        mx: e.clientX,
        my: e.clientY,
        x: customSubBox.x,
        y: customSubBox.y,
        w: customSubBox.w,
        h: customSubBox.h,
      };
      box.classList.add('dragging');
    });

    box.appendChild(ctrls);
    box.appendChild(body);
    box.appendChild(resizeHandle);
    stage.appendChild(box);
    customSubEl = box;
    customSubBodyEl = body;
    return box;
  }

  function startDetachDragFromElement(sourceEl: HTMLElement, e: PointerEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const r = sourceEl.getBoundingClientRect();
    const initW = Math.max(260, Math.min(window.innerWidth - 24, Math.round(r.width + 48)));
    const initH = Math.max(64, Math.min(260, Math.round(r.height + 24)));
    const initX = Math.max(8, Math.min(window.innerWidth - initW - 8, Math.round(r.left - 24)));
    const initY = Math.max(36, Math.min(window.innerHeight - initH - 8, Math.round(r.top - 10)));
    saveCustomSubBox({ x: initX, y: initY, w: initW, h: initH, fontScale: 1 });
    const box = ensureCustomSubElement();
    customSubInteractMode = 'drag';
    dragOrigin = { mx: e.clientX, my: e.clientY, x: initX, y: initY, w: initW, h: initH };
    box.classList.add('dragging');
    for (const v of videos.values()) {
      v.ocrLayer.textContent = '';
      v.audioLayer.textContent = '';
    }
    renderCustomSubBox();
  }

  function handleSubBoxPointerMove(e: PointerEvent): void {
    if (customSubInteractMode === 'none' || !customSubBox) return;
    const dx = e.clientX - dragOrigin.mx;
    const dy = e.clientY - dragOrigin.my;
    if (customSubInteractMode === 'drag') {
      const nx = Math.max(8, Math.min(window.innerWidth - customSubBox.w - 8, Math.round(dragOrigin.x + dx)));
      const ny = Math.max(36, Math.min(window.innerHeight - customSubBox.h - 8, Math.round(dragOrigin.y + dy)));
      customSubBox = { ...customSubBox, x: nx, y: ny };
    } else if (customSubInteractMode === 'resize') {
      const nw = Math.max(180, Math.min(window.innerWidth - customSubBox.x - 8, Math.round(dragOrigin.w + dx)));
      const nh = Math.max(48, Math.min(window.innerHeight - customSubBox.y - 8, Math.round(dragOrigin.h + dy)));
      customSubBox = { ...customSubBox, w: nw, h: nh };
    }
    renderCustomSubBox();
  }

  function handleSubBoxPointerUp(): void {
    if (customSubInteractMode === 'none') return;
    customSubInteractMode = 'none';
    customSubEl?.classList.remove('dragging');
    if (customSubBox) saveCustomSubBox(customSubBox);
  }

  function renderCustomSubBox(): void {
    if (!customSubBox || !config.autopilot_enabled) {
      if (customSubEl) customSubEl.style.display = 'none';
      return;
    }
    const now = Date.now();
    // Pick active OCR blocks from any playing/visible video, else fallback to fresh audio sub
    let activeBlocks: OcrBlock[] = [];
    for (const v of videos.values()) {
      if (v.blocks.length > 0 && now - v.lastHardsubAt < 2500 && !v.tainted) {
        activeBlocks = v.blocks;
        break;
      }
    }
    const audioFresh = Boolean(lastAudioSub && lastAudioSub.translated && now - lastAudioAt < 8000);
    if (activeBlocks.length === 0 && !audioFresh && customSubInteractMode === 'none') {
      if (customSubEl) customSubEl.style.display = 'none';
      return;
    }

    const box = ensureCustomSubElement();
    const body = customSubBodyEl!;
    box.style.display = 'flex';
    box.style.transform = `translate3d(${Math.round(customSubBox.x)}px, ${Math.round(customSubBox.y)}px, 0)`;
    box.style.width = `${Math.round(customSubBox.w)}px`;
    box.style.height = `${Math.round(customSubBox.h)}px`;

    const baseFont = Math.max(13, Math.min(34, (customSubBox.h * 0.24 + customSubBox.w * 0.015) * customSubBox.fontScale));
    box.style.fontSize = `${baseFont.toFixed(1)}px`;
    box.classList.toggle('interim', activeBlocks.length === 0 && Boolean(lastAudioSub?.status === 'interim'));
    box.classList.toggle('lsap-peeking', peeking);

    body.textContent = '';
    if (activeBlocks.length > 0) {
      for (const block of activeBlocks) {
        const text = (block.translated || block.original || '').trim();
        if (!text) continue;
        const line = document.createElement('div');
        line.textContent = text;
        body.appendChild(line);
        if (config.bilingual_overlay && block.original && block.translated && block.original !== block.translated) {
          const orig = document.createElement('div');
          orig.className = 'lsap-ocr-orig';
          orig.textContent = block.original;
          body.appendChild(orig);
        }
      }
    } else if (audioFresh && lastAudioSub) {
      const vi = document.createElement('div');
      vi.textContent = lastAudioSub.translated;
      body.appendChild(vi);
      if (config.bilingual_overlay && lastAudioSub.original && lastAudioSub.original !== lastAudioSub.translated) {
        const orig = document.createElement('div');
        orig.className = 'lsap-audio-orig';
        orig.textContent = lastAudioSub.original;
        body.appendChild(orig);
      }
    } else {
      const placeholder = document.createElement('div');
      placeholder.style.opacity = '0.6';
      placeholder.style.fontSize = '0.78em';
      placeholder.textContent = 'Khu vực hiển thị phụ đề';
      body.appendChild(placeholder);
    }
  }

  function renderVideoOcrBlocks(entry: VideoEntry, displayW: number, displayH: number): void {
    entry.ocrLayer.textContent = '';
    if (!config.autopilot_enabled || entry.blocks.length === 0) {
      if (customSubBox) renderCustomSubBox();
      return;
    }

    if (customSubBox) {
      renderCustomSubBox();
      return;
    }

    const { offsetX, offsetY, contentW, contentH } = getRenderedVideoRect(
      entry.el,
      displayW,
      displayH,
    );
    const maxFontCap = Math.max(11, Math.min(18, contentH * 0.036));
    const frag = document.createDocumentFragment();

    for (const block of entry.blocks.slice(0, 2)) {
      const [nx, ny, nw, nh] = block.bbox_norm;
      // Hard safety clamp: never cover a large chunk of the video frame
      if (nh > 0.18 || nw * nh > 0.2) continue;

      const text = (block.translated || block.original || '').trim();
      if (!text) continue;

      const mask = document.createElement('div');
      mask.className = 'lsap-ocr-mask';
      mask.title = 'Kéo để di chuyển khung phụ đề ra góc dễ đọc';
      mask.addEventListener('pointerdown', (e) => startDetachDragFromElement(mask, e));

      const pw = Math.min(contentW * 0.94, Math.max(60, nw * contentW));
      const ph = Math.min(contentH * 0.16, Math.max(20, nh * contentH));
      const rawLeft = offsetX + nx * contentW;
      const rawTop = offsetY + ny * contentH;
      const px = Math.max(offsetX, Math.min(offsetX + contentW - pw, rawLeft));
      const py = Math.max(offsetY, Math.min(offsetY + contentH - ph, rawTop));

      // Koharu-style auto-fit font size: fit cleanly in 1-2 lines with zero ballooning
      const areaEstimate = pw * Math.max(ph, 24);
      const fitByLen = Math.sqrt(areaEstimate / Math.max(6, text.length * 0.68));
      const fitByHeight = ph * 0.56;
      const fontSize = Math.max(11, Math.min(maxFontCap, fitByHeight, fitByLen));
      const maxHeight = Math.max(ph * 1.25, 44);

      mask.style.left = `${px}px`;
      mask.style.top = `${py}px`;
      mask.style.width = `${pw}px`;
      mask.style.maxWidth = `${Math.min(contentW * 0.94, pw)}px`;
      mask.style.minHeight = `${ph}px`;
      mask.style.maxHeight = `${maxHeight}px`;
      mask.style.background = 'rgba(10, 14, 22, 0.84)';
      mask.style.color = '#ffffff';
      mask.style.fontSize = `${fontSize.toFixed(1)}px`;

      const viEl = document.createElement('div');
      viEl.textContent = text;
      mask.appendChild(viEl);

      if (config.bilingual_overlay && block.original && block.translated && block.original !== block.translated) {
        const origEl = document.createElement('div');
        origEl.className = 'lsap-ocr-orig';
        origEl.textContent = block.original;
        mask.appendChild(origEl);
      }

      frag.appendChild(mask);
    }
    entry.ocrLayer.appendChild(frag);
    entry.ocrLayer.classList.toggle('lsap-peeking', peeking);
  }

  function renderVideoAudio(entry: VideoEntry): void {
    entry.audioLayer.textContent = '';
    if (!config.autopilot_enabled) {
      if (customSubBox) renderCustomSubBox();
      return;
    }

    if (customSubBox) {
      renderCustomSubBox();
      return;
    }

    const now = Date.now();
    const hardsubActive = entry.blocks.length > 0 && now - entry.lastHardsubAt < 1800 && !entry.tainted;
    if (hardsubActive) return;

    if (!lastAudioSub || !lastAudioSub.translated) return;
    if (now - lastAudioAt > 8000) return;

    const rect = entry.el.getBoundingClientRect();
    const fontSize = Math.max(13, Math.min(28, rect.height * 0.044));

    const pill = document.createElement('div');
    pill.className = `lsap-audio-pill ${lastAudioSub.status}`;
    pill.style.fontSize = `${fontSize.toFixed(1)}px`;
    pill.title = 'Kéo để di chuyển & phóng to/nhỏ khung phụ đề';
    pill.addEventListener('pointerdown', (e) => startDetachDragFromElement(pill, e));

    const viLine = document.createElement('div');
    viLine.textContent = lastAudioSub.translated;
    pill.appendChild(viLine);

    if (config.bilingual_overlay && lastAudioSub.original && lastAudioSub.original !== lastAudioSub.translated) {
      const origLine = document.createElement('div');
      origLine.className = 'lsap-audio-orig';
      origLine.textContent = lastAudioSub.original;
      pill.appendChild(origLine);
    }

    entry.audioLayer.appendChild(pill);
    entry.audioLayer.classList.toggle('lsap-peeking', peeking);
  }

  const STRIP_Y0 = 0.55;
  const STRIP_Y1 = 0.96;

  async function captureVideoSubtitleStrip(
    entry: VideoEntry,
  ): Promise<{ dataUrl: string | null; skipped: boolean }> {
    const v = entry.el;
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    if (vw < 120 || vh < 80) return { dataUrl: null, skipped: true };

    const sy = Math.floor(vh * STRIP_Y0);
    const sh = Math.max(24, Math.ceil(vh * (STRIP_Y1 - STRIP_Y0)));
    const maxW = 640;
    const scale = Math.min(1, maxW / vw);
    const tw = Math.max(1, Math.round(vw * scale));
    const th = Math.max(1, Math.round(sh * scale));

    try {
      // Lightweight 64x16 grayscale frame-diff to skip redundant OCR on static subtitle pixels
      if (entry.diffCanvas) {
        const dctx = entry.diffCanvas.getContext('2d', { willReadFrequently: true });
        if (dctx) {
          dctx.drawImage(v, 0, sy, vw, sh, 0, 0, 64, 16);
          const pixels = dctx.getImageData(0, 0, 64, 16).data;
          const sig = new Uint8Array(64 * 16);
          let mad = 0;
          const prev = entry.lastStripSig;
          for (let i = 0, p = 0; i < sig.length; i++, p += 4) {
            const luma = (pixels[p] * 77 + pixels[p + 1] * 150 + pixels[p + 2] * 29) >> 8;
            sig[i] = luma;
            if (prev) mad += Math.abs(luma - prev[i]);
          }
          const avgDiff = prev ? mad / sig.length : 999;
          const nowMs = Date.now();
          if (prev && avgDiff < 4.5 && nowMs - entry.lastStripSentAt < 1400) {
            return { dataUrl: null, skipped: true };
          }
          entry.lastStripSig = sig;
        }
      }

      if (typeof OffscreenCanvas !== 'undefined' && entry.captureCanvas instanceof OffscreenCanvas) {
        if (entry.captureCanvas.width !== tw || entry.captureCanvas.height !== th) {
          entry.captureCanvas.width = tw;
          entry.captureCanvas.height = th;
        }
        const ctx = entry.captureCanvas.getContext('2d');
        if (!ctx) return { dataUrl: null, skipped: true };
        ctx.drawImage(v, 0, sy, vw, sh, 0, 0, tw, th);
        const blob = await entry.captureCanvas.convertToBlob({ type: 'image/jpeg', quality: 0.78 });
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error('Blob read failed'));
          reader.readAsDataURL(blob);
        });
        entry.lastStripSentAt = Date.now();
        return { dataUrl, skipped: false };
      }

      const canvas = (entry.captureCanvas as HTMLCanvasElement) || document.createElement('canvas');
      entry.captureCanvas = canvas;
      if (canvas.width !== tw || canvas.height !== th) {
        canvas.width = tw;
        canvas.height = th;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return { dataUrl: null, skipped: true };
      ctx.drawImage(v, 0, sy, vw, sh, 0, 0, tw, th);
      entry.lastStripSentAt = Date.now();
      return { dataUrl: canvas.toDataURL('image/jpeg', 0.78), skipped: false };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/taint|security|cross-origin/i.test(msg)) {
        entry.tainted = true;
        entry.blocks = [];
        entry.ocrLayer.textContent = '';
        renderVideoAudio(entry);
        recomputeActiveMode();
        emitStatus();
      }
      return { dataUrl: null, skipped: true };
    }
  }

  function anyVideoOcrInFlight(): boolean {
    for (const v of videos.values()) {
      if (v.inFlight) return true;
    }
    return false;
  }

  function getVideoPollIntervalMs(): number {
    if (config.video_preset === 'ultra_light') return 550;
    if (config.video_preset === 'cinema_pro') return 320;
    return 220;
  }

  async function ensureBrowserAudioStarted(now: number): Promise<void> {
    if (browserAudioActive || now - lastAudioStartTryAt < 6000) return;
    lastAudioStartTryAt = now;
    try {
      await apiPostJson('/api/audio/start', { device_index: null, asr_engine: null }, 15000);
      browserAudioActive = true;
      backendConnected = true;
      emitStatus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLastError(`Audio ASR: ${msg}`);
    }
  }

  async function stopBrowserAudioIfIdle(): Promise<void> {
    if (!browserAudioActive) return;
    browserAudioActive = false;
    try {
      await apiPostJson('/api/audio/stop?source=browser', {}, 10000);
    } catch {
      // ignore stop errors
    }
  }

  async function pollAudioFallbackIfNeeded(now: number, hardsubActive: boolean): Promise<void> {
    if (!browserAudioActive || hardsubActive) return;
    if (now - lastAudioAt < 1200 || now - lastAudioPollAt < 1100) return;
    lastAudioPollAt = now;
    try {
      const res = await apiGetJson<{
        running: boolean;
        asr_engine: string;
        last_error: string | null;
        subtitle: SubtitleAudioPayload | null;
      }>('/api/audio/latest', 6000);
      if (res && typeof res.running === 'boolean') {
        browserAudioActive = res.running;
      }
      if (res?.subtitle && res.subtitle.translated) {
        if (!lastAudioSub || lastAudioSub.id !== res.subtitle.id || lastAudioSub.status !== res.subtitle.status || lastAudioSub.translated !== res.subtitle.translated) {
          pushAudioSubtitle(res.subtitle);
        }
      }
    } catch {
      // keep silent; WS reconnect handles recovery
    }
  }

  async function tickVideos(): Promise<void> {
    if (destroyed || !config.autopilot_enabled) {
      if (browserAudioActive) {
        void stopBrowserAudioIfIdle();
      }
      return;
    }
    const now = Date.now();
    const interval = getVideoPollIntervalMs();
    let anyPlayingWithAudio = false;
    let needsAudioFallback = false;
    let anyHardsubActive = false;

    for (const [el, entry] of Array.from(videos.entries())) {
      if (!el.isConnected) {
        detachVideo(el);
        continue;
      }
      syncVideoRect(entry);

      const isPlaying = !el.paused && !el.ended && el.readyState >= 2;
      if (!isPlaying) {
        entry.playingSince = 0;
        renderVideoAudio(entry);
        continue;
      }
      if (entry.playingSince === 0) entry.playingSince = now;

      const hasSound = !el.muted && el.volume > 0;
      if (hasSound) anyPlayingWithAudio = true;

      const hardsubActive = entry.blocks.length > 0 && now - entry.lastHardsubAt < 1800 && !entry.tainted;
      if (hardsubActive) anyHardsubActive = true;

      if (entry.tainted) {
        if (hasSound) needsAudioFallback = true;
        renderVideoAudio(entry);
        continue;
      }

      if (
        hasSound &&
        entry.blocks.length === 0 &&
        now - entry.lastHardsubAt > 1800 &&
        (entry.emptyOcrStreak >= 2 || now - entry.playingSince > 1500)
      ) {
        needsAudioFallback = true;
      }

      if (entry.inFlight || now - entry.lastCaptureAt < interval) {
        renderVideoAudio(entry);
        continue;
      }

      entry.lastCaptureAt = now;
      entry.inFlight = true;
      const frameId = `f-${entry.id}-${++entry.frameCounter}`;

      try {
        const { dataUrl, skipped } = await captureVideoSubtitleStrip(entry);
        if (skipped || !dataUrl || destroyed || !config.autopilot_enabled) {
          continue;
        }
        entry.videoFrameDirty = false;
        const res = await apiPostJson<VideoOcrResponse>(
          '/api/video/ocr',
          {
            image_base64: dataUrl,
            source_lang: config.source_lang,
            frame_id: frameId,
            video_id: entry.id,
            translate: true,
            crop_y_range: [STRIP_Y0, STRIP_Y1],
          },
          45000,
        );
        backendConnected = true;
        setLastError(null);

        if (res.blocks && res.blocks.length > 0) {
          entry.blocks = res.blocks;
          entry.emptyOcrStreak = 0;
          entry.lastHardsubAt = Date.now();
          anyHardsubActive = true;
          const rect = el.getBoundingClientRect();
          renderVideoOcrBlocks(entry, rect.width, rect.height);
        } else {
          entry.emptyOcrStreak++;
          if (entry.emptyOcrStreak >= 2 || Date.now() - entry.lastHardsubAt > 750) {
            entry.blocks = [];
            entry.ocrLayer.textContent = '';
            if (customSubBox) renderCustomSubBox();
          }
        }
      } catch (err) {
        backendConnected = false;
        const msg = err instanceof Error ? err.message : String(err);
        setLastError(`Video OCR: ${msg}`);
      } finally {
        entry.inFlight = false;
        renderVideoAudio(entry);
        recomputeActiveMode();
      }
    }

    if (anyPlayingWithAudio) {
      noPlayingVideoSince = 0;
      if (needsAudioFallback) {
        void ensureBrowserAudioStarted(now);
      }
      void pollAudioFallbackIfNeeded(now, anyHardsubActive);
    } else if (browserAudioActive) {
      if (noPlayingVideoSince === 0) noPlayingVideoSince = now;
      if (now - noPlayingVideoSince > 5000) {
        void stopBrowserAudioIfIdle();
      }
    }
  }

  // --- Manga Classifier & Lookahead Pre-Translator ---
  function ensureMangaOverlay(entry: MangaEntry): void {
    if (entry.container) return;
    const container = document.createElement('div');
    container.className = 'lsap-manga-box';

    const canvas = document.createElement('canvas');
    canvas.className = 'lsap-manga-canvas';

    const badge = document.createElement('button');
    badge.type = 'button';
    badge.className = 'lsap-manga-badge loading';
    badge.textContent = '...';
    badge.title = 'Di chuột hoặc giữ Alt để xem ảnh gốc';

    badge.addEventListener('mouseenter', () => {
      entry.hoverPeek = true;
      canvas.classList.add('lsap-peeking');
    });
    badge.addEventListener('mouseleave', () => {
      entry.hoverPeek = false;
      canvas.classList.toggle('lsap-peeking', peeking);
    });
    badge.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (entry.state === 'error') {
        mangaUrlCache.delete(entry.src);
        entry.state = 'queued';
        badge.className = 'lsap-manga-badge loading';
        badge.textContent = '...';
        enqueueManga(entry, 0);
      } else {
        entry.hoverPeek = !entry.hoverPeek;
        canvas.classList.toggle('lsap-peeking', peeking || entry.hoverPeek);
      }
    });

    container.appendChild(canvas);
    container.appendChild(badge);
    stage.appendChild(container);
    entry.container = container;
    entry.canvas = canvas;
    entry.badge = badge;
  }

  function syncMangaRect(entry: MangaEntry): void {
    if (!entry.container || !entry.img.isConnected) return;
    const rect = entry.img.getBoundingClientRect();
    const visible =
      config.autopilot_enabled &&
      rect.width >= 200 &&
      rect.height >= 200 &&
      rect.bottom > -400 &&
      rect.top < window.innerHeight + 400 &&
      rect.right > 0 &&
      rect.left < window.innerWidth;

    const key = `${visible ? 1 : 0}:${Math.round(rect.left)}:${Math.round(rect.top)}:${Math.round(rect.width)}:${Math.round(rect.height)}`;
    if (key === entry.lastRectKey) return;
    const prevSize = entry.lastRectKey.split(':').slice(3).join(':');
    const nextSize = `${Math.round(rect.width)}:${Math.round(rect.height)}`;
    entry.lastRectKey = key;

    if (!visible) {
      entry.container.style.display = 'none';
      return;
    }
    entry.container.style.display = 'block';
    entry.container.style.transform = `translate3d(${Math.round(rect.left)}px, ${Math.round(rect.top)}px, 0)`;
    entry.container.style.width = `${Math.round(rect.width)}px`;
    entry.container.style.height = `${Math.round(rect.height)}px`;

    if (prevSize !== nextSize && entry.response && entry.inpaintedImg) {
      drawMangaCanvas(entry);
    }
  }

  function drawMangaCanvas(entry: MangaEntry): void {
    const res = entry.response;
    const canvas = entry.canvas;
    const inpainted = entry.inpaintedImg;
    if (!res || !canvas || !inpainted) return;

    const rect = entry.img.getBoundingClientRect();
    const displayW = Math.max(1, Math.round(rect.width || entry.img.naturalWidth || res.width));
    const displayH = Math.max(1, Math.round(rect.height || entry.img.naturalHeight || res.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    canvas.width = Math.round(displayW * dpr);
    canvas.height = Math.round(displayH * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, displayW, displayH);
    ctx.drawImage(inpainted, 0, 0, displayW, displayH);

    const scaleX = displayW / Math.max(1, res.width);
    const scaleY = displayH / Math.max(1, res.height);

    for (const bubble of res.bubbles || []) {
      renderMangaBubbleText(ctx, bubble, scaleX, scaleY);
    }
    canvas.classList.toggle('lsap-peeking', peeking || entry.hoverPeek);
  }

  function applyMangaResponse(entry: MangaEntry, res: MangaTranslateResponse): void {
    entry.response = res;
    ensureMangaOverlay(entry);

    const imgEl = new Image();
    imgEl.onload = () => {
      if (destroyed) return;
      entry.inpaintedImg = imgEl;
      entry.state = 'done';
      if (entry.badge) {
        entry.badge.className = 'lsap-manga-badge';
        entry.badge.textContent = res.bubbles?.length ? `VI · ${res.bubbles.length}` : 'VI';
        entry.badge.title = `Đã dịch ${res.bubbles?.length ?? 0} bóng thoại (giữ Alt hoặc di chuột để xem gốc)`;
      }
      syncMangaRect(entry);
      drawMangaCanvas(entry);
      recomputeActiveMode();
      emitStatus();
    };
    imgEl.onerror = () => {
      entry.state = 'error';
      if (entry.badge) {
        entry.badge.className = 'lsap-manga-badge error';
        entry.badge.textContent = '!';
        entry.badge.title = 'Không tải được ảnh đã xóa chữ. Nhấn để thử lại.';
      }
      emitStatus();
    };
    const mime = res.inpainted_mime || 'image/jpeg';
    imgEl.src = `data:${mime};base64,${res.inpainted_image_base64}`;
  }

  function enqueueManga(entry: MangaEntry, priority: 0 | 1): void {
    entry.priority = Math.min(entry.priority, priority) as 0 | 1;
    if (entry.state === 'done' || entry.state === 'loading') return;
    if (!mangaQueue.includes(entry)) {
      mangaQueue.push(entry);
    }
    mangaQueue.sort((a, b) => a.priority - b.priority);
    pumpMangaQueue();
  }

  function pumpMangaQueue(): void {
    if (destroyed || !config.autopilot_enabled) return;
    while (activeMangaWorkers < 2 && mangaQueue.length > 0) {
      const entry = mangaQueue.shift()!;
      if (!entry.img.isConnected || entry.state === 'done' || entry.state === 'loading') continue;
      activeMangaWorkers++;
      void processMangaEntry(entry).finally(() => {
        activeMangaWorkers--;
        pumpMangaQueue();
      });
    }
  }

  async function processMangaEntry(entry: MangaEntry): Promise<void> {
    entry.state = 'loading';
    ensureMangaOverlay(entry);
    if (entry.badge) {
      entry.badge.className = 'lsap-manga-badge loading';
      entry.badge.textContent = '...';
    }
    syncMangaRect(entry);
    emitStatus();

    const cached = mangaUrlCache.get(entry.src);
    if (cached) {
      applyMangaResponse(entry, cached);
      return;
    }

    try {
      const dataUrl = await fetchImageAsDataUrl(entry.img, entry.src);
      if (destroyed || !config.autopilot_enabled) {
        entry.state = 'queued';
        return;
      }
      const res = await apiPostJson<MangaTranslateResponse>(
        '/api/manga/translate',
        {
          image_base64: dataUrl,
          page_id: entry.id,
          source_lang: config.source_lang,
          tamkun_style: config.tamkun_style,
          priority: entry.priority,
          slice_webtoon: true,
        },
        45000,
      );
      backendConnected = true;
      setLastError(null);
      mangaUrlCache.set(entry.src, res);
      applyMangaResponse(entry, res);
    } catch (err) {
      entry.state = 'error';
      entry.errorMsg = err instanceof Error ? err.message : String(err);
      setLastError(`Manga: ${entry.errorMsg}`);
      if (entry.badge) {
        entry.badge.className = 'lsap-manga-badge error';
        entry.badge.textContent = '↻';
        entry.badge.title = `Lỗi dịch trang (${entry.errorMsg}). Nhấn để thử lại.`;
      }
      emitStatus();
    }
  }

  function triggerImageTranslateOnDemand(img: HTMLImageElement): void {
    const src = getEffectiveImageSrc(img);
    if (!src) return;
    triggerLazyLoad(img);
    let entry = mangaEntries.get(img);
    if (!entry || entry.src !== src) {
      if (entry?.container) entry.container.remove();
      entry = {
        id: `p-${nextId++}`,
        img,
        src,
        state: 'queued',
        priority: 0,
        container: null,
        canvas: null,
        badge: null,
        hoverPeek: false,
        lastRectKey: '',
        response: null,
        inpaintedImg: null,
      };
      mangaEntries.set(img, entry);
      resizeObserver.observe(img);
    }
    if (entry.state === 'error') {
      mangaUrlCache.delete(entry.src);
      entry.state = 'queued';
    }
    enqueueManga(entry, 0);
  }

  function hideHoverImgBtn(immediate = false): void {
    if (hoverImgHideTimer !== null) {
      window.clearTimeout(hoverImgHideTimer);
      hoverImgHideTimer = null;
    }
    if (immediate) {
      hoverImgBtn?.remove();
      hoverImgBtn = null;
      hoverImgTarget = null;
      return;
    }
    hoverImgHideTimer = window.setTimeout(() => {
      hoverImgHideTimer = null;
      hoverImgBtn?.remove();
      hoverImgBtn = null;
      hoverImgTarget = null;
    }, 260);
  }

  function handlePointerOverImage(e: MouseEvent): void {
    if (destroyed || !config.autopilot_enabled) return;
    const target = e.target;
    if (!(target instanceof HTMLImageElement)) return;
    if (mangaEntries.has(target)) return;
    if (isLikelyAdOrChrome(target)) return;
    const src = getEffectiveImageSrc(target);
    if (!src || /\.svg(\?|$)/i.test(src) || src.startsWith('data:image/svg')) return;
    const rect = target.getBoundingClientRect();
    if (rect.width < 150 || rect.height < 110) return;

    if (hoverImgHideTimer !== null) {
      window.clearTimeout(hoverImgHideTimer);
      hoverImgHideTimer = null;
    }
    if (hoverImgTarget === target && hoverImgBtn) return;

    hoverImgBtn?.remove();
    hoverImgTarget = target;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lsap-img-hover-btn';
    btn.textContent = 'Dịch ảnh';
    btn.title = 'Dịch chữ trực tiếp trên ảnh này';
    btn.addEventListener('mouseenter', () => {
      if (hoverImgHideTimer !== null) {
        window.clearTimeout(hoverImgHideTimer);
        hoverImgHideTimer = null;
      }
    });
    btn.addEventListener('mouseleave', () => hideHoverImgBtn(false));
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const imgRef = hoverImgTarget;
      hideHoverImgBtn(true);
      if (imgRef && imgRef.isConnected) {
        triggerImageTranslateOnDemand(imgRef);
      }
    });
    stage.appendChild(btn);
    hoverImgBtn = btn;
    const left = Math.max(8, Math.min(window.innerWidth - 96, rect.right - 84));
    const top = Math.max(8, Math.min(window.innerHeight - 36, rect.top + 8));
    btn.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;

    const onLeave = () => {
      target.removeEventListener('mouseleave', onLeave);
      hideHoverImgBtn(false);
    };
    target.addEventListener('mouseleave', onLeave);
  }

  function scanMangaImages(): Set<HTMLImageElement> {
    const classifiedSet = new Set<HTMLImageElement>();
    // Skip auto Manga AI only when a large primary <video> player is visible (not tiny preview/ad GIFs)
    for (const v of videos.values()) {
      const vr = v.el.getBoundingClientRect();
      if (vr.width >= 480 && vr.height >= 270 && vr.bottom > 0 && vr.top < window.innerHeight) {
        return classifiedSet;
      }
    }

    const imgs = Array.from(document.querySelectorAll('img'));
    const candidates: { img: HTMLImageElement; rect: DOMRect; src: string }[] = [];

    for (const img of imgs) {
      if (!classifyMangaImage(img)) continue;
      const src = getEffectiveImageSrc(img);
      if (!src) continue;
      const rect = img.getBoundingClientRect();
      candidates.push({ img, rect, src });
      classifiedSet.add(img);
    }

    // Sort top-to-bottom for lookahead order
    candidates.sort((a, b) => a.rect.top - b.rect.top);

    const vh = window.innerHeight;
    let lookaheadCount = 0;

    for (const { img, rect, src } of candidates) {
      const inViewport = rect.bottom > -120 && rect.top < vh + 120;
      const isUpcoming = rect.top >= vh + 120;

      if (inViewport) {
        triggerLazyLoad(img);
        let entry = mangaEntries.get(img);
        if (!entry || entry.src !== src) {
          if (entry?.container) entry.container.remove();
          entry = {
            id: `p-${nextId++}`,
            img,
            src,
            state: 'queued',
            priority: 0,
            container: null,
            canvas: null,
            badge: null,
            hoverPeek: false,
            lastRectKey: '',
            response: null,
            inpaintedImg: null,
          };
          mangaEntries.set(img, entry);
          resizeObserver.observe(img);
        }
        if (config.autopilot_enabled && entry.state === 'queued') {
          enqueueManga(entry, 0);
        }
      } else if (isUpcoming && lookaheadCount < 5) {
        lookaheadCount++;
        // Trigger lazy-load ahead of scroll
        triggerLazyLoad(img);
        let entry = mangaEntries.get(img);
        if (!entry || entry.src !== src) {
          if (entry?.container) entry.container.remove();
          entry = {
            id: `p-${nextId++}`,
            img,
            src,
            state: 'queued',
            priority: 1,
            container: null,
            canvas: null,
            badge: null,
            hoverPeek: false,
            lastRectKey: '',
            response: null,
            inpaintedImg: null,
          };
          mangaEntries.set(img, entry);
          resizeObserver.observe(img);
        }
        if (config.autopilot_enabled && entry.state === 'queued') {
          enqueueManga(entry, 1);
        }
      }
    }

    // Prune detached images
    for (const [img, entry] of Array.from(mangaEntries.entries())) {
      if (!img.isConnected) {
        resizeObserver.unobserve(img);
        entry.container?.remove();
        mangaEntries.delete(img);
      }
    }

    return classifiedSet;
  }

  // --- Google-Translate-Style Static Web Text DOM Replacer (Viewport-First + Shadow DOM) ---
  function collectTextNodesFromRoot(
    root: Node,
    mangaImgs: Set<HTMLImageElement>,
    out: { node: Text; priority: number; top: number }[],
    vh: number,
    maxCount: number,
  ): void {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let node: Node | null;
    while ((node = walker.nextNode()) && out.length < maxCount) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element;
        if (el.id === ROOT_ID || el.hasAttribute('data-livesub-skip')) continue;
        if (el.shadowRoot) {
          collectTextNodesFromRoot(el.shadowRoot, mangaImgs, out, vh, maxCount);
        }
        continue;
      }
      const textNode = node as Text;
      if (pendingTextNodes.has(textNode)) continue;
      if (shouldSkipTextNode(textNode, config.source_lang, mangaImgs)) continue;

      const parent = textNode.parentElement;
      if (!parent) continue;
      const rect = parent.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.bottom < -250 || rect.top > vh + 1400) continue;

      const inViewport = rect.bottom >= 0 && rect.top <= vh;
      out.push({ node: textNode, priority: inViewport ? 0 : 1, top: rect.top });
    }
  }

  function scanStaticTextNodes(mangaImgs: Set<HTMLImageElement>): void {
    if (!config.autopilot_enabled || !document.body) return;
    const vh = window.innerHeight;
    const found: { node: Text; priority: number; top: number }[] = [];
    collectTextNodesFromRoot(document.body, mangaImgs, found, vh, 200);

    // Prioritize visible viewport text top-to-bottom first, just like Google Translate
    found.sort((a, b) => (a.priority !== b.priority ? a.priority - b.priority : a.top - b.top));
    for (const item of found) {
      pendingTextNodes.add(item.node);
    }

    if (pendingTextNodes.size > 0 && textFlushTimer === null) {
      textFlushTimer = window.setTimeout(() => {
        textFlushTimer = null;
        void flushTextBatch();
      }, 180);
    }
  }

  async function flushTextBatch(): Promise<void> {
    if (destroyed || !config.autopilot_enabled || textInFlight || pendingTextNodes.size === 0) return;

    // Yield briefly ONLY while a realtime video OCR request is actively in flight
    if (anyVideoOcrInFlight()) {
      if (textFlushTimer === null) {
        textFlushTimer = window.setTimeout(() => {
          textFlushTimer = null;
          void flushTextBatch();
        }, 350);
      }
      return;
    }

    const batch: { id: string; node: Text; text: string }[] = [];
    for (const node of Array.from(pendingTextNodes)) {
      pendingTextNodes.delete(node);
      if (!node.isConnected) continue;
      const raw = node.nodeValue || '';
      const trimmed = raw.trim();
      const minLen = CJK_RE.test(trimmed) ? 2 : 3;
      if (trimmed.length < minLen) continue;
      batch.push({ id: `n-${nextId++}`, node, text: trimmed });
      if (batch.length >= 12) break;
    }

    if (batch.length === 0) return;
    textInFlight = true;

    try {
      const res = await apiPostJson<WebTranslateBatchResponse>(
        '/api/web/translate_batch',
        {
          items: batch.map((b) => ({ id: b.id, text: b.text })),
          source_lang: config.source_lang,
          tamkun_style: config.tamkun_style,
        },
        45000,
      );
      backendConnected = true;
      if (!res?.items || res.items.length === 0) {
        setLastError('Backend trả về kết quả dịch web rỗng');
        return;
      }
      setLastError(null);

      const byId = new Map(res.items.map((it) => [it.id, it]));
      for (const b of batch) {
        if (!b.node.isConnected || !b.node.parentElement) continue;
        const tr = byId.get(b.id);
        if (!tr || !tr.translated || tr.translated.trim() === b.text) continue;

        const origFull = b.node.nodeValue || b.text;
        const leading = origFull.match(/^\s*/)?.[0] || '';
        const trailing = origFull.match(/\s*$/)?.[0] || '';
        const transFull = `${leading}${tr.translated.trim()}${trailing}`;

        const span = document.createElement('span');
        span.className = 'livesub-text-node';
        span.setAttribute('data-livesub-orig', origFull);
        span.setAttribute('data-livesub-trans', transFull);
        span.title = `Gốc: ${b.text}`;

        const origEl = document.createElement('span');
        origEl.style.cssText =
          'display:none;font-size:0.78em;line-height:1.25;opacity:0.56;font-weight:400;';
        origEl.textContent = origFull.trim();

        const transEl = document.createElement('span');
        transEl.style.cssText = 'display:inline;font:inherit;color:inherit;';
        transEl.textContent = transFull;

        span.appendChild(origEl);
        span.appendChild(transEl);

        const hashtags =
          tr.hashtags_orig && tr.hashtags_orig.length > 0
            ? tr.hashtags_orig
            : extractHashtags(b.text);

        const rec: TextRecord = {
          span,
          origEl,
          transEl,
          original: origFull,
          translated: transFull,
          hashtags,
          hoverPeek: false,
        };
        applyTextRecordRender(rec);

        span.addEventListener('mouseenter', () => {
          if (peeking) {
            rec.hoverPeek = true;
            applyTextRecordRender(rec);
          }
          showActionPillForRecord(rec);
        });
        span.addEventListener('mouseleave', () => {
          rec.hoverPeek = false;
          applyTextRecordRender(rec);
          hideActionPill(false);
        });

        b.node.parentElement.replaceChild(span, b.node);
        textRecords.push(rec);
      }
      emitStatus();
    } catch (err) {
      backendConnected = false;
      const msg = err instanceof Error ? err.message : String(err);
      setLastError(`Dịch web: ${msg}`);
    } finally {
      textInFlight = false;
      if (pendingTextNodes.size > 0 && config.autopilot_enabled && !destroyed) {
        textFlushTimer = window.setTimeout(() => {
          textFlushTimer = null;
          void flushTextBatch();
        }, 120);
      }
    }
  }

  function restoreAllText(): void {
    for (const rec of textRecords) {
      if (rec.span.isConnected && rec.span.parentNode) {
        rec.span.parentNode.replaceChild(document.createTextNode(rec.original), rec.span);
      }
    }
    textRecords.length = 0;
    pendingTextNodes.clear();
  }

  // --- Full Page Scan & Sync Loop ---
  function runScan(): void {
    if (destroyed) return;
    // Detect videos
    const currentVideos = new Set(Array.from(document.querySelectorAll('video')));
    for (const el of currentVideos) {
      if (!videos.has(el)) attachVideo(el);
    }
    for (const el of Array.from(videos.keys())) {
      if (!currentVideos.has(el)) detachVideo(el);
    }

    if (!config.autopilot_enabled) {
      recomputeActiveMode();
      emitStatus();
      return;
    }

    const mangaImgs = scanMangaImages();
    // Skip aggressive web text rewriting on video-heavy full players unless user scrolls text
    if (document.body) {
      scanStaticTextNodes(mangaImgs);
    }
    recomputeActiveMode();
    scheduleSync();
    emitStatus();
  }

  function scheduleScan(): void {
    if (scanDebounceTimer !== null) return;
    scanDebounceTimer = window.setTimeout(() => {
      scanDebounceTimer = null;
      runScan();
    }, 280);
  }

  function scheduleSync(): void {
    if (rafSyncId !== null || destroyed) return;
    rafSyncId = window.requestAnimationFrame(() => {
      rafSyncId = null;
      for (const v of videos.values()) syncVideoRect(v);
      for (const m of mangaEntries.values()) syncMangaRect(m);
    });
  }

  function handleScroll(): void {
    scheduleSync();
    scheduleScan();
  }

  // --- Standalone WebSocket fallback (only if host doesn't push WS events) ---
  function connectStandaloneWs(): void {
    if (destroyed || hostProvidesWs || ws) return;
    try {
      ws = new WebSocket(WS_URL);
      ws.onopen = () => {
        backendConnected = true;
        wsAttempts = 0;
        emitStatus();
      };
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data)) as WsEvent;
          if (msg.type === 'subtitle_audio') {
            pushAudioSubtitle(msg.payload);
          } else if (msg.type === 'autopilot_state') {
            pushAutopilotState(msg.payload);
          }
        } catch {
          // ignore
        }
      };
      ws.onclose = () => {
        ws = null;
        if (!destroyed && !hostProvidesWs) {
          const delay = Math.min(8000, 1000 * Math.pow(1.6, wsAttempts++));
          wsReconnectTimer = window.setTimeout(connectStandaloneWs, delay);
        }
      };
      ws.onerror = () => {
        // onclose handles reconnect
      };
    } catch {
      ws = null;
    }
  }

  function pushAudioSubtitle(payload: SubtitleAudioPayload): void {
    lastAudioSub = payload;
    lastAudioAt = Date.now();
    backendConnected = true;
    for (const entry of videos.values()) {
      renderVideoAudio(entry);
    }
    if (customSubBox) renderCustomSubBox();
    recomputeActiveMode();
  }

  function pushAutopilotState(payload: AutopilotStatePayload): void {
    if (typeof payload.enabled === 'boolean' && payload.enabled !== config.autopilot_enabled) {
      setEnabled(payload.enabled);
    }
    if (payload.active_mode) {
      activeMode = payload.active_mode;
    }
    emitStatus();
  }

  function setEnabled(enabled: boolean): void {
    config = { ...config, autopilot_enabled: enabled };
    rootHost.style.display = enabled ? 'block' : 'none';
    if (!enabled) {
      restoreAllText();
      mangaQueue.length = 0;
      if (browserAudioActive) {
        void stopBrowserAudioIfIdle();
      }
      for (const v of videos.values()) {
        v.ocrLayer.textContent = '';
        v.audioLayer.textContent = '';
      }
      if (customSubEl) customSubEl.style.display = 'none';
      hideHoverImgBtn(true);
      activeMode = 'idle';
    } else {
      scheduleScan();
      pumpMangaQueue();
    }
    emitStatus();
  }

  function updateConfig(patch: Partial<ConfigObject>): void {
    const prevLang = config.source_lang;
    const prevStyle = config.tamkun_style;
    const prevEnabled = config.autopilot_enabled;
    const prevWebBilingual = config.web_bilingual_mode;
    config = { ...config, ...patch };

    if (prevLang !== config.source_lang || prevStyle !== config.tamkun_style) {
      mangaUrlCache.clear();
    }
    if (typeof patch.autopilot_enabled === 'boolean' && patch.autopilot_enabled !== prevEnabled) {
      setEnabled(patch.autopilot_enabled);
      return;
    }
    if (typeof patch.web_bilingual_mode === 'boolean' && patch.web_bilingual_mode !== prevWebBilingual) {
      for (const rec of textRecords) {
        applyTextRecordRender(rec);
      }
    }
    for (const v of videos.values()) {
      const rect = v.el.getBoundingClientRect();
      if (v.blocks.length > 0) renderVideoOcrBlocks(v, rect.width, rect.height);
      renderVideoAudio(v);
    }
    if (customSubBox) renderCustomSubBox();
    emitStatus();
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    mutationObserver.disconnect();
    resizeObserver.disconnect();
    window.removeEventListener('scroll', handleScroll, true);
    window.removeEventListener('resize', scheduleSync);
    window.removeEventListener('keydown', handleKeyDown, true);
    window.removeEventListener('keyup', handleKeyUp, true);
    window.removeEventListener('blur', handleBlur);
    window.removeEventListener('pointerdown', handlePointerDownGlobal, true);
    window.removeEventListener('pointermove', handleSubBoxPointerMove, true);
    window.removeEventListener('pointerup', handleSubBoxPointerUp, true);
    document.removeEventListener('mouseover', handlePointerOverImage, true);
    document.removeEventListener('fullscreenchange', updateFullscreenMount);
    hideActionPill(true);
    hideVariantBar();
    hideHoverImgBtn(true);
    if (rafSyncId !== null) window.cancelAnimationFrame(rafSyncId);
    if (videoPollTimer !== null) window.clearInterval(videoPollTimer);
    if (scanDebounceTimer !== null) window.clearTimeout(scanDebounceTimer);
    if (textFlushTimer !== null) window.clearTimeout(textFlushTimer);
    if (wsReconnectTimer !== null) window.clearTimeout(wsReconnectTimer);
    if (extPortPingTimer !== null) window.clearInterval(extPortPingTimer);
    if (extPortReconnectTimer !== null) window.clearTimeout(extPortReconnectTimer);
    if (extPort) {
      try {
        extPort.disconnect();
      } catch {
        // ignore
      }
      extPort = null;
    }
    if (browserAudioActive) {
      void stopBrowserAudioIfIdle();
    }
    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore
      }
      ws = null;
    }
    restoreAllText();
    videos.clear();
    mangaEntries.clear();
    mangaQueue.length = 0;
    rootHost.remove();
    statusListeners.clear();
  }

  // Listen to Extension MV3 background pushes + long-lived keepalive stream port
  function connectExtensionStreamPort(): void {
    if (destroyed || !isExtensionContext() || !chrome?.runtime?.connect || extPort) return;
    try {
      const port = chrome.runtime.connect({ name: 'livesub-stream' });
      extPort = port;
      port.onMessage.addListener((raw: unknown) => {
        const msg = raw as { type?: string; payload?: unknown; backendOnline?: boolean };
        if (!msg?.type) return;
        if (msg.type === 'WS_SUBTITLE_AUDIO') {
          hostProvidesWs = true;
          pushAudioSubtitle(msg.payload as SubtitleAudioPayload);
        } else if (msg.type === 'WS_AUTOPILOT_STATE') {
          pushAutopilotState(msg.payload as AutopilotStatePayload);
        } else if (msg.type === 'CONFIG_UPDATE') {
          updateConfig(msg.payload as Partial<ConfigObject>);
        } else if (msg.type === 'PONG' && typeof msg.backendOnline === 'boolean') {
          backendConnected = msg.backendOnline;
        }
      });
      port.onDisconnect.addListener(() => {
        extPort = null;
        if (extPortPingTimer !== null) {
          window.clearInterval(extPortPingTimer);
          extPortPingTimer = null;
        }
        if (!destroyed) {
          extPortReconnectTimer = window.setTimeout(() => {
            extPortReconnectTimer = null;
            connectExtensionStreamPort();
          }, 1500);
        }
      });
      if (extPortPingTimer !== null) window.clearInterval(extPortPingTimer);
      extPortPingTimer = window.setInterval(() => {
        if (!destroyed && config.autopilot_enabled && extPort) {
          try {
            extPort.postMessage({ type: 'PING' });
          } catch {
            extPort = null;
          }
        }
      }, 18000);
    } catch {
      extPort = null;
    }
  }

  if (isExtensionContext() && typeof chrome !== 'undefined' && chrome?.runtime) {
    const rt = chrome.runtime as typeof chrome.runtime & {
      onMessage?: { addListener: (fn: (msg: unknown) => void) => void };
    };
    rt.onMessage?.addListener((raw: unknown) => {
      const msg = raw as { type?: string; payload?: unknown };
      if (!msg?.type) return;
      if (msg.type === 'WS_SUBTITLE_AUDIO') {
        hostProvidesWs = true;
        pushAudioSubtitle(msg.payload as SubtitleAudioPayload);
      } else if (msg.type === 'WS_AUTOPILOT_STATE') {
        pushAutopilotState(msg.payload as AutopilotStatePayload);
      } else if (msg.type === 'CONFIG_UPDATE') {
        updateConfig(msg.payload as Partial<ConfigObject>);
      } else if (msg.type === 'RESCAN') {
        runScan();
      }
    });
    connectExtensionStreamPort();
    // Sync initial config from extension background
    extensionSendMessage<{ config?: Partial<ConfigObject> }>({ type: 'GET_STATE' })
      .then((res) => {
        if (res?.config) updateConfig(res.config);
      })
      .catch(() => {});
  } else if (!hostProvidesWs) {
    connectStandaloneWs();
  }

  // Wire DOM observers & listeners
  if (document.body) {
    mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['src', 'data-src', 'data-original', 'data-lazy-src'],
    });
  }
  window.addEventListener('scroll', handleScroll, { capture: true, passive: true });
  window.addEventListener('resize', scheduleSync, { passive: true });
  window.addEventListener('keydown', handleKeyDown, true);
  window.addEventListener('keyup', handleKeyUp, true);
  window.addEventListener('blur', handleBlur);
  window.addEventListener('pointerdown', handlePointerDownGlobal, true);
  window.addEventListener('pointermove', handleSubBoxPointerMove, true);
  window.addEventListener('pointerup', handleSubBoxPointerUp, true);
  document.addEventListener('mouseover', handlePointerOverImage, true);
  document.addEventListener('fullscreenchange', updateFullscreenMount);
  videoPollTimer = window.setInterval(() => void tickVideos(), 180);

  runScan();

  const handle: AutopilotHandle = {
    enable: () => setEnabled(true),
    disable: () => setEnabled(false),
    toggle: () => {
      const next = !config.autopilot_enabled;
      setEnabled(next);
      return next;
    },
    setEnabled,
    updateConfig,
    pushAudioSubtitle,
    pushAutopilotState,
    rescan: runScan,
    getStatus,
    destroy,
    onStatusChange: (cb) => {
      statusListeners.add(cb);
      return () => statusListeners.delete(cb);
    },
  };

  window.__LIVESUB_AUTOPILOT__ = handle;
  return handle;
}

// Auto-initialize once DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => createAutopilot(), { once: true });
} else {
  createAutopilot();
}
