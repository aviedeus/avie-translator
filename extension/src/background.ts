import {
  API_BASE,
  DEFAULT_CONFIG,
  WS_URL,
  type ConfigObject,
  type HealthResponse,
  type WsEvent,
} from '../../desktop/src/shared/protocol';

const STORAGE_KEY = 'livesub_config';
const API_TIMEOUT_MS = 45000;
const HEALTH_TIMEOUT_MS = 4000;
const IMAGE_TIMEOUT_MS = 20000;

let config: ConfigObject = { ...DEFAULT_CONFIG };
let health: HealthResponse | null = null;
let backendOnline = false;
let ws: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let lastTabStatus: Record<number, unknown> = {};
const streamPorts = new Set<chrome.runtime.Port>();

function postToStreamPorts(msg: unknown): void {
  for (const port of Array.from(streamPorts)) {
    try {
      port.postMessage(msg);
    } catch {
      streamPorts.delete(port);
    }
  }
}

function ensureKeepaliveAlarm(): void {
  try {
    chrome.alarms?.create?.('livesub-keepalive', { periodInMinutes: 0.5 });
  } catch {
    // ignore if alarms permission unavailable
  }
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = API_TIMEOUT_MS,
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(`Timeout sau ${Math.round(timeoutMs / 1000)}s khi gọi backend`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function loadStoredConfig(): Promise<void> {
  try {
    const data = await chrome.storage.local.get(STORAGE_KEY);
    if (data?.[STORAGE_KEY]) {
      config = { ...DEFAULT_CONFIG, ...(data[STORAGE_KEY] as Partial<ConfigObject>) };
    }
  } catch {
    // ignore
  }
}

async function persistConfig(): Promise<void> {
  try {
    await chrome.storage.local.set({ [STORAGE_KEY]: config });
  } catch {
    // ignore
  }
}

async function broadcastToTabs(msg: unknown): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (tab.id !== undefined) {
        chrome.tabs.sendMessage(tab.id, msg).catch(() => {});
      }
    }
  } catch {
    // ignore
  }
}

async function syncBackendHealth(): Promise<void> {
  try {
    const res = await fetchWithTimeout(`${API_BASE}/api/health`, {}, HEALTH_TIMEOUT_MS);
    if (res.ok) {
      health = (await res.json()) as HealthResponse;
      backendOnline = true;
      connectWs();
      return;
    }
  } catch {
    // offline
  }
  backendOnline = false;
  health = null;
}

function connectWs(): void {
  if (ws) return;
  try {
    ws = new WebSocket(WS_URL);
    ws.onopen = () => {
      backendOnline = true;
    };
    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(String(evt.data)) as WsEvent;
        if (msg.type === 'subtitle_audio') {
          const out = { type: 'WS_SUBTITLE_AUDIO', payload: msg.payload };
          postToStreamPorts(out);
          void broadcastToTabs(out);
        } else if (msg.type === 'autopilot_state') {
          if (typeof msg.payload.enabled === 'boolean') {
            config = { ...config, autopilot_enabled: msg.payload.enabled };
            void persistConfig();
          }
          const out = { type: 'WS_AUTOPILOT_STATE', payload: msg.payload };
          postToStreamPorts(out);
          void broadcastToTabs(out);
        } else if (msg.type === 'telemetry') {
          if (health) {
            health = {
              ...health,
              vram_used_mb: msg.payload.vram_used_mb,
              vram_total_mb: msg.payload.vram_total_mb,
              active_llm: msg.payload.active_llm,
              active_asr: msg.payload.active_asr,
              last_error: msg.payload.last_error ?? null,
              fallback_active: Boolean(msg.payload.fallback_active),
            };
          }
        }
      } catch {
        // ignore
      }
    };
    ws.onclose = () => {
      ws = null;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void syncBackendHealth();
      }, 3000);
    };
    ws.onerror = () => {
      // onclose triggers reconnect
    };
  } catch {
    ws = null;
  }
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const b64 = btoa(binary);
  return `data:${blob.type || 'image/jpeg'};base64,${b64}`;
}

chrome.runtime.onInstalled.addListener(() => {
  ensureKeepaliveAlarm();
  void loadStoredConfig().then(() => syncBackendHealth());
});

chrome.runtime.onStartup.addListener(() => {
  ensureKeepaliveAlarm();
  void loadStoredConfig().then(() => syncBackendHealth());
});

chrome.alarms?.onAlarm?.addListener((alarm) => {
  if (alarm.name === 'livesub-keepalive') {
    void syncBackendHealth();
    connectWs();
  }
});

chrome.runtime.onConnect?.addListener((port) => {
  if (port.name !== 'livesub-stream') return;
  streamPorts.add(port);
  connectWs();
  port.onMessage.addListener((raw) => {
    const msg = raw as { type?: string };
    if (msg?.type === 'PING') {
      connectWs();
      try {
        port.postMessage({ type: 'PONG', backendOnline });
      } catch {
        streamPorts.delete(port);
      }
    }
  });
  port.onDisconnect.addListener(() => {
    streamPorts.delete(port);
  });
});

ensureKeepaliveAlarm();
void loadStoredConfig().then(() => syncBackendHealth());

chrome.runtime.onMessage.addListener((raw, sender, sendResponse) => {
  const msg = raw as {
    type?: string;
    method?: string;
    path?: string;
    body?: unknown;
    url?: string;
    patch?: Partial<ConfigObject>;
    status?: unknown;
    timeoutMs?: number;
  };

  if (msg.type === 'GET_STATE') {
    void syncBackendHealth().then(() => {
      sendResponse({
        ok: true,
        backendOnline,
        health,
        config,
        tabStatus: sender.tab?.id !== undefined ? lastTabStatus[sender.tab.id] : null,
      });
    });
    return true;
  }

  if (msg.type === 'GET_TAB_STATUS') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const id = tabs[0]?.id;
      sendResponse({ ok: true, status: id !== undefined ? lastTabStatus[id] ?? null : null });
    });
    return true;
  }

  if (msg.type === 'AUTOPILOT_TAB_STATUS') {
    if (sender.tab?.id !== undefined && msg.status) {
      lastTabStatus[sender.tab.id] = msg.status;
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'UPDATE_CONFIG' && msg.patch) {
    config = { ...config, ...msg.patch };
    void persistConfig();
    void broadcastToTabs({ type: 'CONFIG_UPDATE', payload: msg.patch });
    fetchWithTimeout(
      `${API_BASE}/api/config`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(msg.patch),
      },
      API_TIMEOUT_MS,
    )
      .then(async (r) => {
        if (r.ok) {
          config = (await r.json()) as ConfigObject;
          await persistConfig();
          backendOnline = true;
        }
        sendResponse({ ok: true, config, backendOnline });
      })
      .catch(() => {
        sendResponse({ ok: true, config, backendOnline: false });
      });
    return true;
  }

  if (msg.type === 'RESCAN_ACTIVE_TAB') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const id = tabs[0]?.id;
      if (id !== undefined) {
        chrome.tabs.sendMessage(id, { type: 'RESCAN' }).catch(() => {});
      }
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === 'API_REQUEST' && msg.path) {
    const timeoutMs = Math.max(API_TIMEOUT_MS, Number(msg.timeoutMs) || API_TIMEOUT_MS);
    if (msg.path.startsWith('/api/audio/start') || msg.path.startsWith('/api/video/ocr')) {
      connectWs();
    }
    fetchWithTimeout(
      `${API_BASE}${msg.path}`,
      {
        method: msg.method || 'GET',
        headers: { 'Content-Type': 'application/json' },
        body: msg.body !== undefined ? JSON.stringify(msg.body) : undefined,
      },
      timeoutMs,
    )
      .then(async (res) => {
        const text = await res.text();
        let data: unknown = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = text;
        }
        if (!res.ok) {
          const detail =
            data && typeof data === 'object' && 'detail' in data
              ? String((data as { detail: unknown }).detail)
              : typeof data === 'string' && data
                ? data.slice(0, 180)
                : res.statusText;
          sendResponse({ ok: false, status: res.status, data, error: `HTTP ${res.status}: ${detail}` });
          return;
        }
        backendOnline = true;
        sendResponse({ ok: true, status: res.status, data });
      })
      .catch((err) => {
        backendOnline = false;
        sendResponse({ ok: false, status: 0, error: err instanceof Error ? err.message : String(err) });
      });
    return true;
  }

  if (msg.type === 'FETCH_IMAGE_BASE64' && msg.url) {
    fetchWithTimeout(msg.url, {}, IMAGE_TIMEOUT_MS)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const dataUrl = await blobToDataUrl(blob);
        sendResponse({ ok: true, dataUrl });
      })
      .catch((err) => {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      });
    return true;
  }

  return false;
});
