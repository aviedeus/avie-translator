import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  screen,
  session,
  shell,
  webContents,
  type WebContents,
} from 'electron';
import { spawn, execFile, execFileSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';

// Local mirrors of PROTOCOL.md constants & minimal types so electron tsconfig stays isolated
const API_BASE = 'http://127.0.0.1:18765';
const WS_URL = 'ws://127.0.0.1:18765/ws';
const BACKEND_DIR = path.resolve('v:\\game\\translator\\backend');
const BACKEND_PYTHON = path.join(BACKEND_DIR, '.venv', 'Scripts', 'python.exe');
const WEBVIEW_PARTITION = 'persist:livesub-browser';

type BackendState = 'online' | 'loading' | 'offline';
type ManualRoi = [number, number, number, number] | null;

interface ConfigObject {
  autopilot_enabled: boolean;
  source_lang: string;
  target_lang: string;
  video_preset: string;
  manga_preset: string;
  translation_model: string;
  manga_translation_model: string;
  reverse_model: string;
  reverse_target_lang: string;
  web_bilingual_mode: boolean;
  uncensored_slang_mode: boolean;
  asr_engine: string;
  tamkun_style: string;
  inpaint_mode: string;
  external_overlay_mode: boolean;
  manual_roi: ManualRoi;
  bilingual_overlay: boolean;
  offline_locked: boolean;
}

const DEFAULT_CONFIG: ConfigObject = {
  autopilot_enabled: true,
  source_lang: 'auto',
  target_lang: 'vi',
  video_preset: 'livestream_fast',
  manga_preset: 'tamkun_pro',
  translation_model: 'hy-mt-1.8b',
  manga_translation_model: 'hy-mt-1.8b',
  reverse_model: 'qwen3-8b-abliterated',
  reverse_target_lang: 'auto',
  web_bilingual_mode: false,
  uncensored_slang_mode: true,
  asr_engine: 'sensevoice',
  tamkun_style: 'auto',
  inpaint_mode: 'smart_hybrid',
  external_overlay_mode: false,
  manual_roi: null,
  bilingual_overlay: false,
  offline_locked: true,
};

let mainWindow: BrowserWindow | null = null;
let overlayWindow: BrowserWindow | null = null;
let roiWindow: BrowserWindow | null = null;
let snipWindow: BrowserWindow | null = null;
let composerWindow: BrowserWindow | null = null;

let backendProc: ChildProcess | null = null;
let weSpawnedBackend = false;
let backendState: BackendState = 'offline';
let lastHealth: Record<string, unknown> | null = null;
let currentConfig: ConfigObject = { ...DEFAULT_CONFIG };
let wsClient: WebSocket | null = null;
let wsReconnectTimer: NodeJS.Timeout | null = null;
let wsPingTimer: NodeJS.Timeout | null = null;
let healthPollTimer: NodeJS.Timeout | null = null;
let isQuitting = false;

let overlayVisible = false;
let overlayLocked = true;
let overlayInteractive = false;
let externalActive = false;

const activeWebviews = new Set<number>();

function getRendererEntryUrl(hash = ''): string {
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    return `${devUrl}${hash ? `#${hash}` : ''}`;
  }
  const indexHtml = path.join(__dirname, '..', 'dist', 'index.html');
  return `file://${indexHtml.replace(/\\/g, '/')}${hash ? `#${hash}` : ''}`;
}

function getWebviewPreloadPath(): string {
  if (app.isPackaged) {
    const candidates = [
      path.join(process.resourcesPath, 'webview-preload.js'),
      path.join(process.resourcesPath, 'app.asar.unpacked', 'dist-electron', 'webview-preload.js'),
      path.join(__dirname, 'webview-preload.js'),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return candidates[0];
  }
  return path.join(__dirname, 'webview-preload.js');
}

function getAutopilotBundlePath(): string {
  const distPath = path.join(__dirname, '..', 'dist', 'autopilot.js');
  return distPath;
}

function getAutopilotScriptContent(): string | null {
  try {
    const p = getAutopilotBundlePath();
    if (!fs.existsSync(p)) return null;
    return fs.readFileSync(p, 'utf-8');
  } catch {
    return null;
  }
}

async function apiFetch<T>(
  apiPath: string,
  options: RequestInit = {},
  timeoutMs = 15000,
): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${API_BASE}${apiPath}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}: ${text || res.statusText}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

function broadcastToWindows(channel: string, payload: unknown): void {
  const wins = [mainWindow, overlayWindow, roiWindow, snipWindow, composerWindow];
  for (const w of wins) {
    if (w && !w.isDestroyed() && !w.webContents.isDestroyed()) {
      w.webContents.send(channel, payload);
    }
  }
}

function getOverlayStatePayload() {
  return {
    visible: overlayVisible,
    locked: overlayLocked,
    externalActive,
  };
}

function broadcastOverlayState(): void {
  broadcastToWindows('livesub:overlay-state', getOverlayStatePayload());
}

function broadcastBackendState(): void {
  broadcastToWindows('livesub:backend-state', {
    state: backendState,
    health: lastHealth,
  });
}

function broadcastConfig(): void {
  broadcastToWindows('livesub:config-updated', currentConfig);
  const safeJson = JSON.stringify(currentConfig);
  pushJsToWebviews(`window.__LIVESUB_AUTOPILOT__?.updateConfig(${safeJson});`);
}

function pushJsToWebviews(code: string): void {
  for (const id of Array.from(activeWebviews)) {
    const wc = webContents.fromId(id);
    if (!wc || wc.isDestroyed()) {
      activeWebviews.delete(id);
      continue;
    }
    wc.executeJavaScript(code, true).catch(() => {});
  }
}

async function injectAutopilotIntoWebview(wc: WebContents): Promise<void> {
  if (wc.isDestroyed()) return;
  const script = getAutopilotScriptContent();
  if (!script) return;
  const cfgJson = JSON.stringify(currentConfig);
  const payload = `
    window.__LIVESUB_HOST__ = 'electron-webview';
    if (!window.__LIVESUB_AUTOPILOT__) {
      ${script}
    }
    if (window.__LIVESUB_AUTOPILOT__) {
      window.__LIVESUB_AUTOPILOT__.updateConfig(${cfgJson});
      window.__LIVESUB_AUTOPILOT__.rescan();
    }
  `;
  try {
    await wc.executeJavaScript(payload, true);
  } catch {
    // Page may have navigated or blocked script execution (chrome:// etc.)
  }
}

// --- Backend Process Management ---
async function checkHealth(): Promise<boolean> {
  try {
    const health = await apiFetch<Record<string, unknown>>('/api/health', {}, 4000);
    lastHealth = health;
    if (backendState !== 'online') {
      backendState = 'online';
      broadcastBackendState();
      // Sync initial config once backend is online
      apiFetch<ConfigObject>('/api/config')
        .then((cfg) => {
          currentConfig = cfg;
          broadcastConfig();
        })
        .catch(() => {});
      connectBackendWs();
    } else {
      broadcastBackendState();
    }
    return true;
  } catch {
    lastHealth = null;
    if (weSpawnedBackend && backendProc && !backendProc.killed) {
      if (backendState !== 'loading') {
        backendState = 'loading';
        broadcastBackendState();
      }
    } else if (backendState !== 'offline') {
      backendState = 'offline';
      broadcastBackendState();
    }
    return false;
  }
}

function maybeSpawnBackend(): void {
  if (backendProc || isQuitting) return;
  if (!fs.existsSync(BACKEND_PYTHON)) {
    backendState = 'offline';
    broadcastBackendState();
    return;
  }

  backendState = 'loading';
  broadcastBackendState();
  weSpawnedBackend = true;

  try {
    backendProc = spawn(
      BACKEND_PYTHON,
      ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '18765'],
      {
        cwd: BACKEND_DIR,
        env: {
          ...process.env,
          HF_HUB_OFFLINE: '1',
          TRANSFORMERS_OFFLINE: '1',
          PYTHONUNBUFFERED: '1',
        },
        windowsHide: true,
        stdio: 'ignore',
      },
    );

    backendProc.on('exit', () => {
      backendProc = null;
      weSpawnedBackend = false;
      if (!isQuitting) {
        backendState = 'offline';
        broadcastBackendState();
      }
    });
    backendProc.on('error', () => {
      backendProc = null;
      weSpawnedBackend = false;
      if (!isQuitting) {
        backendState = 'offline';
        broadcastBackendState();
      }
    });
  } catch {
    backendProc = null;
    weSpawnedBackend = false;
    backendState = 'offline';
    broadcastBackendState();
  }
}

function killSpawnedBackend(): void {
  if (!backendProc || !weSpawnedBackend) return;
  const pid = backendProc.pid;
  backendProc = null;
  weSpawnedBackend = false;
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 3000,
      });
    } catch {
      // ignore
    }
  } else {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // ignore
    }
  }
}

// --- WebSocket Relay ---
function connectBackendWs(): void {
  if (isQuitting || wsClient) return;
  try {
    const ws = new WebSocket(WS_URL);
    wsClient = ws;

    ws.on('open', () => {
      if (wsPingTimer) clearInterval(wsPingTimer);
      wsPingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 15000);
    });

    ws.on('message', (data) => {
      try {
        const event = JSON.parse(data.toString()) as { type: string; payload: Record<string, unknown>; ts: number };
        if (event.type === 'pong') return;

        broadcastToWindows('livesub:ws-event', event);

        if (event.type === 'subtitle_audio') {
          const safe = JSON.stringify(event.payload);
          pushJsToWebviews(`window.__LIVESUB_AUTOPILOT__?.pushAudioSubtitle(${safe});`);
        } else if (event.type === 'autopilot_state') {
          const safe = JSON.stringify(event.payload);
          if (typeof event.payload?.enabled === 'boolean') {
            currentConfig = { ...currentConfig, autopilot_enabled: event.payload.enabled };
            broadcastToWindows('livesub:config-updated', currentConfig);
          }
          pushJsToWebviews(`window.__LIVESUB_AUTOPILOT__?.pushAutopilotState(${safe});`);
        }
      } catch {
        // ignore malformed packet
      }
    });

    ws.on('close', () => {
      wsClient = null;
      if (wsPingTimer) {
        clearInterval(wsPingTimer);
        wsPingTimer = null;
      }
      if (!isQuitting) {
        if (wsReconnectTimer) clearTimeout(wsReconnectTimer);
        wsReconnectTimer = setTimeout(() => {
          wsReconnectTimer = null;
          if (backendState === 'online') connectBackendWs();
        }, 2000);
      }
    });

    ws.on('error', () => {
      // close event handles reconnect
    });
  } catch {
    wsClient = null;
  }
}

function getAppIconPath(): string | undefined {
  const icoPath = path.join(__dirname, '..', 'assets', 'icon.ico');
  if (fs.existsSync(icoPath)) return icoPath;
  const pngPath = path.join(__dirname, '..', 'assets', 'icon.png');
  if (fs.existsSync(pngPath)) return pngPath;
  return undefined;
}

// --- Windows ---
function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 860,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: '#0b0e14',
    title: 'LiveSub Local',
    icon: getAppIconPath(),
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#0e131d',
      symbolColor: '#cbd5e1',
      height: 36,
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });

  mainWindow.webContents.on('will-attach-webview', (_event, webPreferences) => {
    webPreferences.preload = getWebviewPreloadPath();
    webPreferences.contextIsolation = true;
    webPreferences.nodeIntegration = false;
  });

  mainWindow.loadURL(getRendererEntryUrl(''));

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.close();
    if (roiWindow && !roiWindow.isDestroyed()) roiWindow.close();
    if (snipWindow && !snipWindow.isDestroyed()) snipWindow.close();
    if (composerWindow && !composerWindow.isDestroyed()) composerWindow.close();
  });
}

function getOrCreateComposerWindow(): BrowserWindow {
  if (composerWindow && !composerWindow.isDestroyed()) return composerWindow;

  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const width = 660;
  const height = 270;
  const x = Math.round(display.workArea.x + (display.workArea.width - width) / 2);
  const y = Math.round(display.workArea.y + display.workArea.height * 0.22);

  composerWindow = new BrowserWindow({
    x,
    y,
    width,
    height,
    transparent: true,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    icon: getAppIconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  composerWindow.setAlwaysOnTop(true, 'screen-saver');
  composerWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  composerWindow.loadURL(getRendererEntryUrl('/composer'));

  composerWindow.on('closed', () => {
    composerWindow = null;
  });

  return composerWindow;
}

function openComposerWindow(): void {
  const win = getOrCreateComposerWindow();
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const [width] = win.getSize();
  const x = Math.round(display.workArea.x + (display.workArea.width - width) / 2);
  const y = Math.round(display.workArea.y + display.workArea.height * 0.22);
  win.setPosition(x, y);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.show();
  win.focus();
  win.webContents.send('livesub:composer-opened');
}

function hideComposerAndPaste(text: string): void {
  if (text) {
    clipboard.writeText(text);
  }
  if (composerWindow && !composerWindow.isDestroyed()) {
    composerWindow.hide();
  }
  if (!text) return;

  if (process.platform === 'win32') {
    setTimeout(() => {
      try {
        execFile(
          'powershell.exe',
          [
            '-NoProfile',
            '-WindowStyle',
            'Hidden',
            '-Command',
            "$ws = New-Object -ComObject WScript.Shell; $ws.SendKeys('^v')",
          ],
          { windowsHide: true },
          () => {},
        );
      } catch {
        // ignore paste fallback errors
      }
    }, 80);
  }
}

function createOverlayWindow(): BrowserWindow {
  if (overlayWindow && !overlayWindow.isDestroyed()) return overlayWindow;

  const display = screen.getPrimaryDisplay();
  const { x, y, width, height } = display.bounds;

  overlayWindow = new BrowserWindow({
    x,
    y,
    width,
    height,
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlayWindow.setContentProtection(true);
  overlayWindow.setIgnoreMouseEvents(overlayLocked && !overlayInteractive, { forward: true });
  overlayWindow.loadURL(getRendererEntryUrl('/overlay'));

  overlayWindow.on('closed', () => {
    overlayWindow = null;
    overlayVisible = false;
    broadcastOverlayState();
  });

  return overlayWindow;
}

function setOverlayVisible(visible: boolean): void {
  const win = createOverlayWindow();
  overlayVisible = visible;
  if (visible) {
    win.showInactive();
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setContentProtection(true);
    win.setIgnoreMouseEvents(overlayLocked && !overlayInteractive, { forward: true });
  } else {
    overlayInteractive = false;
    win.hide();
  }
  broadcastOverlayState();
}

function setOverlayLocked(locked: boolean): void {
  overlayLocked = locked;
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.setIgnoreMouseEvents(locked && !overlayInteractive, { forward: true });
    overlayWindow.setFocusable(!locked);
  }
  broadcastOverlayState();
}

function openRoiSelector(): void {
  if (roiWindow && !roiWindow.isDestroyed()) {
    roiWindow.focus();
    return;
  }
  const display = screen.getPrimaryDisplay();
  roiWindow = new BrowserWindow({
    ...display.bounds,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  roiWindow.setAlwaysOnTop(true, 'screen-saver');
  roiWindow.loadURL(getRendererEntryUrl('/roi'));
  roiWindow.on('closed', () => {
    roiWindow = null;
  });
}

function openQuickSnip(): void {
  if (snipWindow && !snipWindow.isDestroyed()) {
    snipWindow.focus();
    return;
  }
  const display = screen.getPrimaryDisplay();
  snipWindow = new BrowserWindow({
    ...display.bounds,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  snipWindow.setAlwaysOnTop(true, 'screen-saver');
  snipWindow.loadURL(getRendererEntryUrl('/snip'));
  snipWindow.on('closed', () => {
    snipWindow = null;
  });
}

async function captureAndOcrRegion(rect: [number, number, number, number]) {
  const [rx, ry, rw, rh] = rect;
  const display = screen.getPrimaryDisplay();
  const scale = display.scaleFactor || 1;
  const targetSize = {
    width: Math.round(display.bounds.width * scale),
    height: Math.round(display.bounds.height * scale),
  };

  // Temporarily hide snip window briefly for clean frame capture
  if (snipWindow && !snipWindow.isDestroyed()) {
    snipWindow.setOpacity(0);
    await new Promise((r) => setTimeout(r, 80));
  }

  let dataUrl = '';
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: targetSize,
    });
    const src = sources[0];
    if (!src) throw new Error('No screen capture source available');

    const img = src.thumbnail;
    const imgSize = img.getSize();
    const sx = Math.max(0, Math.min(imgSize.width - 1, Math.round(rx * scale)));
    const sy = Math.max(0, Math.min(imgSize.height - 1, Math.round(ry * scale)));
    const sw = Math.max(1, Math.min(imgSize.width - sx, Math.round(rw * scale)));
    const sh = Math.max(1, Math.min(imgSize.height - sy, Math.round(rh * scale)));

    const cropped = img.crop({ x: sx, y: sy, width: sw, height: sh });
    dataUrl = `data:image/jpeg;base64,${cropped.toJPEG(88).toString('base64')}`;
  } finally {
    if (snipWindow && !snipWindow.isDestroyed()) {
      snipWindow.setOpacity(1);
    }
  }

  try {
    const response = await apiFetch<Record<string, unknown>>('/api/video/ocr', {
      method: 'POST',
      body: JSON.stringify({
        image_base64: dataUrl,
        source_lang: currentConfig.source_lang,
        frame_id: `snip-${Date.now()}`,
        video_id: 'quick-snip',
        translate: true,
        subtitle_only: false,
      }),
    });
    return { rect, response };
  } catch (err) {
    return {
      rect,
      response: {
        frame_id: `snip-${Date.now()}`,
        changed: false,
        source_lang: currentConfig.source_lang,
        blocks: [],
        latency_ms: { ocr: 0, translate: 0, total: 0 },
      },
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// --- Global Hotkeys ---
function registerGlobalHotkeys(): void {
  globalShortcut.register('Alt+S', async () => {
    const nextEnabled = !currentConfig.autopilot_enabled;
    currentConfig = { ...currentConfig, autopilot_enabled: nextEnabled };
    broadcastConfig();
    try {
      const updated = await apiFetch<ConfigObject>('/api/autopilot/toggle', {
        method: 'POST',
        body: JSON.stringify({
          enabled: nextEnabled,
          context_hint: externalActive ? 'external_app' : 'browser',
        }),
      });
      currentConfig = updated;
      broadcastConfig();
    } catch {
      // keep optimistic toggle locally if backend is momentarily offline
    }
  });

  globalShortcut.register('Alt+Q', () => {
    openQuickSnip();
  });

  globalShortcut.register('Alt+L', () => {
    if (!overlayVisible) setOverlayVisible(true);
    setOverlayLocked(!overlayLocked);
  });

  globalShortcut.register('Alt+H', () => {
    setOverlayVisible(!overlayVisible);
  });

  globalShortcut.register('Alt+Space', () => {
    if (composerWindow && !composerWindow.isDestroyed() && composerWindow.isVisible()) {
      composerWindow.hide();
    } else {
      openComposerWindow();
    }
  });
}

// --- IPC Handlers ---
function registerIpcHandlers(): void {
  ipcMain.handle('livesub:get-backend-state', () => ({
    state: backendState,
    health: lastHealth,
  }));

  ipcMain.handle('livesub:get-health', () => apiFetch('/api/health'));

  ipcMain.handle('livesub:get-config', async () => {
    try {
      const cfg = await apiFetch<ConfigObject>('/api/config');
      currentConfig = cfg;
      broadcastConfig();
      return cfg;
    } catch {
      return currentConfig;
    }
  });

  ipcMain.handle('livesub:update-config', async (_e, patch: Partial<ConfigObject>) => {
    currentConfig = { ...currentConfig, ...patch };
    broadcastConfig();
    try {
      const cfg = await apiFetch<ConfigObject>('/api/config', {
        method: 'POST',
        body: JSON.stringify(patch),
      });
      currentConfig = cfg;
      broadcastConfig();
      return cfg;
    } catch {
      return currentConfig;
    }
  });

  ipcMain.handle('livesub:toggle-autopilot', async (_e, req: { enabled: boolean; context_hint: string }) => {
    currentConfig = { ...currentConfig, autopilot_enabled: req.enabled };
    broadcastConfig();
    try {
      const cfg = await apiFetch<ConfigObject>('/api/autopilot/toggle', {
        method: 'POST',
        body: JSON.stringify(req),
      });
      currentConfig = cfg;
      broadcastConfig();
      return cfg;
    } catch {
      return currentConfig;
    }
  });

  ipcMain.handle('livesub:translate-reverse', (_e, req) =>
    apiFetch('/api/translate/reverse', { method: 'POST', body: JSON.stringify(req) }, 25000),
  );
  ipcMain.handle('livesub:composer-open', () => {
    openComposerWindow();
  });
  ipcMain.handle('livesub:composer-close', () => {
    if (composerWindow && !composerWindow.isDestroyed()) {
      composerWindow.hide();
    }
  });
  ipcMain.handle('livesub:composer-paste', (_e, text: string) => {
    hideComposerAndPaste(text);
  });

  ipcMain.handle('livesub:audio-devices', () => apiFetch('/api/audio/devices'));
  ipcMain.handle('livesub:audio-start', (_e, req) =>
    apiFetch('/api/audio/start', { method: 'POST', body: JSON.stringify(req) }),
  );
  ipcMain.handle('livesub:audio-stop', () => apiFetch('/api/audio/stop', { method: 'POST' }));

  ipcMain.handle('livesub:external-start', async (_e, req: Record<string, unknown> = {}) => {
    externalActive = true;
    setOverlayVisible(true);
    setOverlayLocked(true);
    const scaleFactor = screen.getPrimaryDisplay().scaleFactor || 1;
    try {
      await apiFetch('/api/video/external/start', {
        method: 'POST',
        body: JSON.stringify({
          auto_motion_detect: currentConfig.manual_roi === null,
          roi: currentConfig.manual_roi,
          enable_audio: true,
          enable_ocr: true,
          scale_factor: scaleFactor,
          ...req,
        }),
      });
      currentConfig = { ...currentConfig, external_overlay_mode: true };
      broadcastConfig();
    } catch {
      // overlay still opens cleanly so user sees status
    }
    broadcastOverlayState();
    return getOverlayStatePayload();
  });

  ipcMain.handle('livesub:external-stop', async () => {
    externalActive = false;
    setOverlayVisible(false);
    try {
      await apiFetch('/api/video/external/stop', { method: 'POST' });
      currentConfig = { ...currentConfig, external_overlay_mode: false };
      broadcastConfig();
    } catch {
      // ignore
    }
    broadcastOverlayState();
    return getOverlayStatePayload();
  });

  ipcMain.handle('livesub:overlay-state', () => getOverlayStatePayload());
  ipcMain.handle('livesub:overlay-lock', (_e, locked: boolean) => {
    setOverlayLocked(locked);
    return getOverlayStatePayload();
  });
  ipcMain.handle('livesub:overlay-visible', (_e, visible: boolean) => {
    setOverlayVisible(visible);
    return getOverlayStatePayload();
  });
  ipcMain.handle('livesub:overlay-interactive', (_e, interactive: boolean) => {
    overlayInteractive = Boolean(interactive);
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.setIgnoreMouseEvents(overlayLocked && !overlayInteractive, { forward: true });
    }
  });

  ipcMain.handle('livesub:roi-open', () => {
    openRoiSelector();
  });
  ipcMain.handle('livesub:roi-confirm', async (_e, roi: ManualRoi) => {
    if (roiWindow && !roiWindow.isDestroyed()) roiWindow.close();
    currentConfig = { ...currentConfig, manual_roi: roi };
    const shouldActivateExternal = roi !== null || externalActive;
    if (roi !== null && !externalActive) {
      externalActive = true;
      setOverlayVisible(true);
      setOverlayLocked(true);
      currentConfig = { ...currentConfig, external_overlay_mode: true };
    }
    broadcastConfig();
    broadcastOverlayState();
    const scaleFactor = screen.getPrimaryDisplay().scaleFactor || 1;
    try {
      await apiFetch('/api/config', {
        method: 'POST',
        body: JSON.stringify({ manual_roi: roi }),
      });
      if (shouldActivateExternal) {
        await apiFetch('/api/video/external/start', {
          method: 'POST',
          body: JSON.stringify({
            auto_motion_detect: roi === null,
            roi,
            enable_audio: true,
            enable_ocr: true,
            scale_factor: scaleFactor,
          }),
        });
      }
    } catch {
      // ignore
    }
  });
  ipcMain.handle('livesub:roi-cancel', () => {
    if (roiWindow && !roiWindow.isDestroyed()) roiWindow.close();
  });

  ipcMain.handle('livesub:snip-open', () => {
    openQuickSnip();
  });
  ipcMain.handle('livesub:snip-perform', (_e, rect: [number, number, number, number]) =>
    captureAndOcrRegion(rect),
  );
  ipcMain.handle('livesub:snip-close', () => {
    if (snipWindow && !snipWindow.isDestroyed()) snipWindow.close();
  });

  ipcMain.handle('livesub:glossary-get', () => apiFetch('/api/glossary'));
  ipcMain.handle('livesub:glossary-save', (_e, data) =>
    apiFetch('/api/glossary', { method: 'POST', body: JSON.stringify(data) }),
  );
  ipcMain.handle('livesub:glossary-delete', (_e, profileId: string) =>
    apiFetch(`/api/glossary/${encodeURIComponent(profileId)}`, { method: 'DELETE' }),
  );
  ipcMain.handle('livesub:context-clear', () => apiFetch('/api/context/clear', { method: 'POST' }));

  ipcMain.handle('livesub:history-get', () => apiFetch('/api/history'));
  ipcMain.handle('livesub:history-export', async (_e, format: 'srt' | 'txt') => {
    const res = await fetch(`${API_BASE}/api/history/export?format=${format}`);
    if (!res.ok) throw new Error(`Export HTTP ${res.status}`);
    const content = await res.text();
    const save = await dialog.showSaveDialog({
      title: `Xuất phụ đề (.${format})`,
      defaultPath: `livesub_export.${format}`,
      filters: [{ name: format.toUpperCase(), extensions: [format] }],
    });
    if (save.canceled || !save.filePath) {
      return { saved: false };
    }
    fs.writeFileSync(save.filePath, content, 'utf-8');
    return { saved: true, path: save.filePath };
  });

  ipcMain.handle('livesub:models-status', () => apiFetch('/api/models/status'));
  ipcMain.handle('livesub:models-download', (_e, modelIds: string[]) =>
    apiFetch('/api/models/download', {
      method: 'POST',
      body: JSON.stringify({ model_ids: modelIds }),
    }),
  );

  ipcMain.handle('livesub:autopilot-script-path', () => getAutopilotBundlePath());
  ipcMain.handle('livesub:current-url-state', () => ({ url: '' }));
  ipcMain.handle('livesub:clipboard-write', (_e, text: string) => {
    clipboard.writeText(text);
  });

  ipcMain.handle(
    'livesub:webview-api-get',
    async (_e, apiPath: string, timeoutMs = 15000) => {
      try {
        if (typeof apiPath !== 'string' || !apiPath.startsWith('/api/')) {
          return { ok: false, error: `Invalid API path: ${String(apiPath)}` };
        }
        const data = await apiFetch(
          apiPath,
          { method: 'GET' },
          Math.max(3000, Math.min(60000, Number(timeoutMs) || 15000)),
        );
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  );

  ipcMain.handle(
    'livesub:webview-api-post',
    async (_e, apiPath: string, body: unknown, timeoutMs = 45000) => {
      try {
        if (typeof apiPath !== 'string' || !apiPath.startsWith('/api/')) {
          return { ok: false, error: `Invalid API path: ${String(apiPath)}` };
        }
        const data = await apiFetch(
          apiPath,
          { method: 'POST', body: JSON.stringify(body ?? {}) },
          Math.max(5000, Math.min(120000, Number(timeoutMs) || 45000)),
        );
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  );

  ipcMain.handle(
    'livesub:webview-fetch-image',
    async (_e, url: string, referer = '') => {
      try {
        if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
          return { ok: false, error: 'Invalid image URL' };
        }
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 20000);
        try {
          const headers: Record<string, string> = {};
          if (referer && /^https?:\/\//i.test(referer)) {
            headers.Referer = referer;
          }
          const resp = await fetch(url, { headers, signal: ctrl.signal });
          if (!resp.ok) {
            return { ok: false, error: `HTTP ${resp.status}` };
          }
          const mime = resp.headers.get('content-type') || 'image/jpeg';
          const buf = Buffer.from(await resp.arrayBuffer());
          return { ok: true, data: `data:${mime.split(';')[0]};base64,${buf.toString('base64')}` };
        } finally {
          clearTimeout(timer);
        }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  );
}

// --- App Lifecycle ---
if (process.platform === 'win32') {
  app.setAppUserModelId('com.livesub.local');
}

app.whenReady().then(async () => {
  // Ensure persistent Smart Browser partition exists inside userData
  const browserSession = session.fromPartition(WEBVIEW_PARTITION);
  browserSession.setPermissionCheckHandler(() => true);

  // Auto-inject shared autopilot.js into every <webview> guest on navigation
  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview') return;
    activeWebviews.add(contents.id);

    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) {
        contents.loadURL(url).catch(() => {});
      }
      return { action: 'deny' };
    });

    contents.on('dom-ready', () => {
      void injectAutopilotIntoWebview(contents);
    });
    contents.on('did-finish-load', () => {
      void injectAutopilotIntoWebview(contents);
    });
    contents.on('did-navigate-in-page', () => {
      void injectAutopilotIntoWebview(contents);
    });
    contents.on('destroyed', () => {
      activeWebviews.delete(contents.id);
    });
  });

  registerIpcHandlers();
  registerGlobalHotkeys();
  createMainWindow();

  // Check backend health first; retry once if busy before spawning local uvicorn
  let healthy = await checkHealth();
  if (!healthy) {
    await new Promise((r) => setTimeout(r, 600));
    healthy = await checkHealth();
  }
  if (!healthy) {
    maybeSpawnBackend();
  }
  healthPollTimer = setInterval(() => {
    void checkHealth();
  }, 2500);
});

app.on('will-quit', () => {
  isQuitting = true;
  globalShortcut.unregisterAll();
  if (healthPollTimer) clearInterval(healthPollTimer);
  if (wsPingTimer) clearInterval(wsPingTimer);
  if (wsReconnectTimer) clearTimeout(wsReconnectTimer);
  if (wsClient) {
    try {
      wsClient.close();
    } catch {
      // ignore
    }
    wsClient = null;
  }
  killSpawnedBackend();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
