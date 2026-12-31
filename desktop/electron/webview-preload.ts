import { contextBridge, ipcRenderer } from 'electron';

interface BridgeResult<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

contextBridge.exposeInMainWorld('__LIVESUB_BRIDGE__', {
  apiGetJson: async <T>(apiPath: string, timeoutMs = 15000): Promise<T> => {
    const res = (await ipcRenderer.invoke(
      'livesub:webview-api-get',
      apiPath,
      timeoutMs,
    )) as BridgeResult<T>;
    if (!res?.ok) {
      throw new Error(res?.error || `IPC GET failed: ${apiPath}`);
    }
    return res.data as T;
  },
  apiPostJson: async <T>(apiPath: string, body: unknown, timeoutMs = 45000): Promise<T> => {
    const res = (await ipcRenderer.invoke(
      'livesub:webview-api-post',
      apiPath,
      body,
      timeoutMs,
    )) as BridgeResult<T>;
    if (!res?.ok) {
      throw new Error(res?.error || `IPC request failed: ${apiPath}`);
    }
    return res.data as T;
  },
  fetchImageAsDataUrl: async (url: string, referer?: string): Promise<string> => {
    const res = (await ipcRenderer.invoke(
      'livesub:webview-fetch-image',
      url,
      referer || '',
    )) as BridgeResult<string>;
    if (!res?.ok || !res.data) {
      throw new Error(res?.error || 'IPC image fetch failed');
    }
    return res.data;
  },
});
