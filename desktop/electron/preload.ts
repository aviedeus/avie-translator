import { contextBridge, ipcRenderer } from 'electron';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('livesub', {
  getBackendState: () => ipcRenderer.invoke('livesub:get-backend-state'),
  getHealth: () => ipcRenderer.invoke('livesub:get-health'),
  getConfig: () => ipcRenderer.invoke('livesub:get-config'),
  updateConfig: (patch: unknown) => ipcRenderer.invoke('livesub:update-config', patch),
  toggleAutopilot: (req: unknown) => ipcRenderer.invoke('livesub:toggle-autopilot', req),

  translateReverse: (req: unknown) => ipcRenderer.invoke('livesub:translate-reverse', req),
  openComposer: () => ipcRenderer.invoke('livesub:composer-open'),
  closeComposer: () => ipcRenderer.invoke('livesub:composer-close'),
  pasteFromComposer: (text: string) => ipcRenderer.invoke('livesub:composer-paste', text),

  getAudioDevices: () => ipcRenderer.invoke('livesub:audio-devices'),
  startAudio: (req: unknown) => ipcRenderer.invoke('livesub:audio-start', req),
  stopAudio: () => ipcRenderer.invoke('livesub:audio-stop'),

  startExternalOverlay: (req?: unknown) => ipcRenderer.invoke('livesub:external-start', req),
  stopExternalOverlay: () => ipcRenderer.invoke('livesub:external-stop'),
  getOverlayState: () => ipcRenderer.invoke('livesub:overlay-state'),
  setOverlayLocked: (locked: boolean) => ipcRenderer.invoke('livesub:overlay-lock', locked),
  setOverlayVisible: (visible: boolean) => ipcRenderer.invoke('livesub:overlay-visible', visible),
  setOverlayInteractive: (interactive: boolean) => ipcRenderer.invoke('livesub:overlay-interactive', interactive),

  openRoiSelector: () => ipcRenderer.invoke('livesub:roi-open'),
  confirmRoi: (roi: unknown) => ipcRenderer.invoke('livesub:roi-confirm', roi),
  cancelRoi: () => ipcRenderer.invoke('livesub:roi-cancel'),
  openQuickSnip: () => ipcRenderer.invoke('livesub:snip-open'),
  performQuickSnip: (rect: unknown) => ipcRenderer.invoke('livesub:snip-perform', rect),
  closeQuickSnip: () => ipcRenderer.invoke('livesub:snip-close'),

  getGlossary: () => ipcRenderer.invoke('livesub:glossary-get'),
  saveGlossary: (data: unknown) => ipcRenderer.invoke('livesub:glossary-save', data),
  deleteGlossaryProfile: (profileId: string) => ipcRenderer.invoke('livesub:glossary-delete', profileId),
  clearContext: () => ipcRenderer.invoke('livesub:context-clear'),

  getHistory: () => ipcRenderer.invoke('livesub:history-get'),
  exportHistory: (format: 'srt' | 'txt') => ipcRenderer.invoke('livesub:history-export', format),

  getModelsStatus: () => ipcRenderer.invoke('livesub:models-status'),
  downloadModels: (modelIds: string[]) => ipcRenderer.invoke('livesub:models-download', modelIds),

  getAutopilotScriptPath: () => ipcRenderer.invoke('livesub:autopilot-script-path'),
  getCurrentUrlState: () => ipcRenderer.invoke('livesub:current-url-state'),
  writeClipboard: (text: string) => ipcRenderer.invoke('livesub:clipboard-write', text),

  onWsEvent: (cb: (event: unknown) => void) => subscribe('livesub:ws-event', cb),
  onBackendState: (cb: (state: unknown) => void) => subscribe('livesub:backend-state', cb),
  onConfigUpdated: (cb: (config: unknown) => void) => subscribe('livesub:config-updated', cb),
  onOverlayState: (cb: (state: unknown) => void) => subscribe('livesub:overlay-state', cb),
  onComposerOpened: (cb: () => void) => subscribe('livesub:composer-opened', cb),
});
