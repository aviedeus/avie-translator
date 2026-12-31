import type {
  AudioDevicesResponse,
  AudioStartRequest,
  AudioStartResponse,
  AutopilotToggleRequest,
  ConfigObject,
  ExternalStartRequest,
  GlossaryData,
  HealthResponse,
  HistoryResponse,
  ManualRoi,
  ModelsDownloadResponse,
  ModelsStatusResponse,
  ReverseTranslateRequest,
  ReverseTranslateResponse,
  VideoOcrResponse,
  WsEvent,
} from './protocol';

export type BackendConnectionState = 'online' | 'loading' | 'offline';

export interface QuickSnipResult {
  rect: [number, number, number, number];
  response: VideoOcrResponse;
  error?: string;
}

export interface OverlayState {
  visible: boolean;
  locked: boolean;
  externalActive: boolean;
}

export interface LiveSubIpcApi {
  // Backend health & config
  getBackendState: () => Promise<{ state: BackendConnectionState; health: HealthResponse | null }>;
  getHealth: () => Promise<HealthResponse>;
  getConfig: () => Promise<ConfigObject>;
  updateConfig: (patch: Partial<ConfigObject>) => Promise<ConfigObject>;
  toggleAutopilot: (req: AutopilotToggleRequest) => Promise<ConfigObject>;

  // Reverse translation & Quick Composer (Alt+Space)
  translateReverse: (req: ReverseTranslateRequest) => Promise<ReverseTranslateResponse>;
  openComposer: () => Promise<void>;
  closeComposer: () => Promise<void>;
  pasteFromComposer: (text: string) => Promise<void>;

  // Audio
  getAudioDevices: () => Promise<AudioDevicesResponse>;
  startAudio: (req: AudioStartRequest) => Promise<AudioStartResponse>;
  stopAudio: () => Promise<{ status: string }>;

  // External overlay & capture
  startExternalOverlay: (req?: Partial<ExternalStartRequest>) => Promise<OverlayState>;
  stopExternalOverlay: () => Promise<OverlayState>;
  getOverlayState: () => Promise<OverlayState>;
  setOverlayLocked: (locked: boolean) => Promise<OverlayState>;
  setOverlayVisible: (visible: boolean) => Promise<OverlayState>;
  setOverlayInteractive: (interactive: boolean) => Promise<void>;

  // ROI & Quick Snip
  openRoiSelector: () => Promise<void>;
  confirmRoi: (roi: ManualRoi) => Promise<void>;
  cancelRoi: () => Promise<void>;
  openQuickSnip: () => Promise<void>;
  performQuickSnip: (rect: [number, number, number, number]) => Promise<QuickSnipResult>;
  closeQuickSnip: () => Promise<void>;

  // Glossary & Context
  getGlossary: () => Promise<GlossaryData>;
  saveGlossary: (data: GlossaryData) => Promise<GlossaryData>;
  deleteGlossaryProfile: (profileId: string) => Promise<GlossaryData>;
  clearContext: () => Promise<{ status: string }>;

  // History & Export
  getHistory: () => Promise<HistoryResponse>;
  exportHistory: (format: 'srt' | 'txt') => Promise<{ saved: boolean; path?: string }>;

  // Models
  getModelsStatus: () => Promise<ModelsStatusResponse>;
  downloadModels: (modelIds: string[]) => Promise<ModelsDownloadResponse>;

  // Webview autopilot helpers
  getAutopilotScriptPath: () => Promise<string>;
  getCurrentUrlState: () => Promise<{ url: string }>;
  writeClipboard: (text: string) => Promise<void>;

  // Events from Main Process
  onWsEvent: (cb: (event: WsEvent) => void) => () => void;
  onBackendState: (cb: (state: { state: BackendConnectionState; health: HealthResponse | null }) => void) => () => void;
  onConfigUpdated: (cb: (config: ConfigObject) => void) => () => void;
  onOverlayState: (cb: (state: OverlayState) => void) => () => void;
  onComposerOpened?: (cb: () => void) => () => void;
}

declare global {
  interface Window {
    livesub: LiveSubIpcApi;
  }
}
