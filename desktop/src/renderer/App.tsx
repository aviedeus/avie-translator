import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  RotateCw,
  Home,
  Settings,
  Lock,
  Layers,
  Sparkles,
  Globe,
  Play,
  BookOpen,
  Radio,
  Tv,
  Scissors,
  Crop,
  Languages,
} from 'lucide-react';
import {
  DEFAULT_CONFIG,
  type ActiveMode,
  type ConfigObject,
  type DownloadProgressPayload,
  type HealthResponse,
  type TelemetryPayload,
} from '../shared/protocol';
import type { BackendConnectionState, OverlayState } from '../shared/ipc';
import { SettingsDrawer } from './components/SettingsDrawer';
import { ExternalOverlay } from './components/ExternalOverlay';
import { RegionSelector } from './components/RegionSelector';
import { QuickComposer } from './components/QuickComposer';

interface WebviewElement extends HTMLElement {
  src: string;
  canGoBack: () => boolean;
  canGoForward: () => boolean;
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  loadURL: (url: string) => Promise<void>;
  getURL: () => string;
}

const BOOKMARKS = [
  { label: 'YouTube', url: 'https://www.youtube.com', desc: 'Video & Livestream', icon: Play },
  { label: 'Bilibili', url: 'https://www.bilibili.com', desc: 'Anime & Hardsub', icon: Tv },
  { label: 'Twitch', url: 'https://www.twitch.tv', desc: 'Live Audio ASR', icon: Radio },
  { label: 'MangaDex', url: 'https://mangadex.org', desc: 'Manga & Webtoon', icon: BookOpen },
  { label: 'WEBTOON', url: 'https://www.webtoons.com', desc: 'Truyện tranh dọc', icon: BookOpen },
  { label: 'Wikipedia', url: 'https://en.wikipedia.org', desc: 'Dịch bài web', icon: Globe },
];

function normalizeInputToUrl(raw: string): string {
  const input = raw.trim();
  if (!input) return '';
  if (/^https?:\/\//i.test(input)) return input;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(input) && !input.includes(' ')) {
    return `https://${input}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(input)}`;
}

const MODE_BADGE: Record<ActiveMode, string> = {
  idle: 'Sẵn sàng',
  video_ocr: 'Video OCR',
  video_audio: 'Audio Live',
  manga: 'Manga AI',
  external_overlay: 'Phủ App Ngoài',
};

const MainBrowserApp: React.FC = () => {
  const webviewRef = useRef<WebviewElement | null>(null);

  const [config, setConfig] = useState<ConfigObject>(DEFAULT_CONFIG);
  const [backendState, setBackendState] = useState<BackendConnectionState>('offline');
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetryPayload | null>(null);
  const [activeMode, setActiveMode] = useState<ActiveMode>('idle');
  const [downloads, setDownloads] = useState<Record<string, DownloadProgressPayload>>({});
  const [overlayState, setOverlayState] = useState<OverlayState>({
    visible: false,
    locked: true,
    externalActive: false,
  });

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const [currentUrl, setCurrentUrl] = useState('');
  const [addressInput, setAddressInput] = useState('');
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [isLoadingPage, setIsLoadingPage] = useState(false);

  useEffect(() => {
    window.livesub
      .getBackendState()
      .then((res) => {
        setBackendState(res.state);
        setHealth(res.health);
      })
      .catch(() => {});

    window.livesub.getConfig().then(setConfig).catch(() => {});
    window.livesub.getOverlayState().then(setOverlayState).catch(() => {});

    const unsubBackend = window.livesub.onBackendState((s) => {
      setBackendState(s.state);
      setHealth(s.health);
    });
    const unsubCfg = window.livesub.onConfigUpdated(setConfig);
    const unsubOverlay = window.livesub.onOverlayState(setOverlayState);
    const unsubWs = window.livesub.onWsEvent((evt) => {
      if (evt.type === 'telemetry') {
        setTelemetry(evt.payload);
      } else if (evt.type === 'download_progress') {
        setDownloads((prev) => ({ ...prev, [evt.payload.model_id]: evt.payload }));
      } else if (evt.type === 'autopilot_state') {
        setActiveMode(evt.payload.active_mode);
      }
    });

    return () => {
      unsubBackend();
      unsubCfg();
      unsubOverlay();
      unsubWs();
    };
  }, []);

  // Wire <webview> lifecycle listeners whenever a page is loaded
  useEffect(() => {
    const wv = webviewRef.current;
    if (!wv || !currentUrl) return;

    const syncNav = () => {
      try {
        const u = wv.getURL();
        if (u) setAddressInput(u);
        setCanGoBack(wv.canGoBack());
        setCanGoForward(wv.canGoForward());
      } catch {
        // webview might not be attached yet
      }
    };

    const onStart = () => setIsLoadingPage(true);
    const onStop = () => {
      setIsLoadingPage(false);
      syncNav();
    };

    wv.addEventListener('did-start-loading', onStart);
    wv.addEventListener('did-stop-loading', onStop);
    wv.addEventListener('did-navigate', syncNav);
    wv.addEventListener('did-navigate-in-page', syncNav);

    return () => {
      wv.removeEventListener('did-start-loading', onStart);
      wv.removeEventListener('did-stop-loading', onStop);
      wv.removeEventListener('did-navigate', syncNav);
      wv.removeEventListener('did-navigate-in-page', syncNav);
    };
  }, [currentUrl]);

  const navigateTo = (raw: string) => {
    const url = normalizeInputToUrl(raw);
    if (!url) return;
    setAddressInput(url);
    if (!currentUrl) {
      setCurrentUrl(url);
    } else if (webviewRef.current) {
      void webviewRef.current.loadURL(url);
    }
  };

  const handleUpdateConfig = async (patch: Partial<ConfigObject>) => {
    setConfig((prev) => ({ ...prev, ...patch }));
    const updated = await window.livesub.updateConfig(patch);
    setConfig(updated);
  };

  const handleToggleAutopilot = async () => {
    const next = !config.autopilot_enabled;
    setConfig((prev) => ({ ...prev, autopilot_enabled: next }));
    const updated = await window.livesub.toggleAutopilot({
      enabled: next,
      context_hint: overlayState.externalActive ? 'external_app' : 'browser',
    });
    setConfig(updated);
  };

  const handleToggleExternalOverlay = async () => {
    if (overlayState.externalActive) {
      const next = await window.livesub.stopExternalOverlay();
      setOverlayState(next);
    } else {
      const next = await window.livesub.startExternalOverlay({
        auto_motion_detect: config.manual_roi === null,
        roi: config.manual_roi,
        enable_audio: true,
        enable_ocr: true,
      });
      setOverlayState(next);
    }
  };

  const vramUsedMb = telemetry?.vram_used_mb ?? health?.vram_used_mb ?? 0;
  const vramTotalMb = telemetry?.vram_total_mb ?? health?.vram_total_mb ?? 8188;
  const vramText =
    backendState === 'online'
      ? `${(vramUsedMb / 1024).toFixed(1)}/${(vramTotalMb / 1024).toFixed(1)}G`
      : '--';

  const fallbackActive = Boolean(telemetry?.fallback_active ?? health?.fallback_active);
  const backendError = (telemetry?.last_error ?? health?.last_error) || null;
  const activeLlmLabel = telemetry?.active_llm || health?.active_llm || config.translation_model;
  const showErrorBanner = Boolean(backendError && backendError !== dismissedError);

  const statusDotClass =
    backendState === 'online'
      ? backendError || fallbackActive
        ? 'bg-amber-400'
        : 'bg-jade-400'
      : backendState === 'loading'
        ? 'bg-amber-400'
        : 'bg-red-500';

  const statusTitle =
    backendState === 'online'
      ? fallbackActive
        ? `Dự phòng NLLB (${activeLlmLabel})${backendError ? ` — ${backendError}` : ''}`
        : backendError
          ? `Cảnh báo: ${backendError}`
          : `Backend sẵn sàng (${activeLlmLabel})`
      : backendState === 'loading'
        ? 'Đang khởi động engine local...'
        : 'Backend chưa chạy (127.0.0.1:18765)';

  return (
    <div className="w-screen h-screen bg-[#0b0e14] text-[#eef2f7] flex flex-col overflow-hidden select-none">
      {/* Slim Windows Title Bar Strip */}
      <div className="h-9 bg-[#0e131d] border-b border-obsidian-800 flex items-center px-3.5 pr-36 shrink-0 app-drag">
        <div className="flex items-center gap-2 app-no-drag">
          <svg
            width="18"
            height="18"
            viewBox="0 0 64 64"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className="shrink-0"
            aria-hidden="true"
          >
            <rect x="2" y="2" width="60" height="60" rx="14" fill="#121b2d" stroke="#10b981" strokeWidth="2.5" />
            <rect x="9" y="10" width="27" height="26" rx="6" fill="#334155" stroke="#94a3b8" strokeWidth="1.5" />
            <text x="22.5" y="29" textAnchor="middle" fill="#f1f5f9" fontSize="16" fontWeight="700" fontFamily="sans-serif">文</text>
            <rect x="26" y="24" width="29" height="25" rx="6" fill="#10b981" stroke="#ecfdf5" strokeWidth="1.5" />
            <text x="40.5" y="42" textAnchor="middle" fill="#ffffff" fontSize="14.5" fontWeight="800" fontFamily="sans-serif">VI</text>
            <rect x="10" y="47" width="14" height="3.2" rx="1.6" fill="#cbd5e1" />
            <rect x="10" y="52" width="28" height="3.2" rx="1.6" fill="#34d399" />
          </svg>
          <span className="text-[12px] font-semibold tracking-tight text-slate-100">
            LiveSub Local
          </span>
          {config.offline_locked && (
            <span className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-obsidian-800 border border-obsidian-700 text-[10px] text-slate-400">
              <Lock className="w-2.5 h-2.5 text-jade-400" />
              Offline
            </span>
          )}
        </div>

        <div className="ml-4 flex items-center gap-2 text-[11px] text-slate-400 app-no-drag">
          <span className="font-mono tabular text-slate-500">
            {activeLlmLabel}
          </span>
          {fallbackActive && (
            <span
              className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-400/50 text-[10px] font-medium text-amber-300"
              title={backendError || 'Đang dùng model dự phòng NLLB-600M'}
            >
              Dự phòng NLLB
            </span>
          )}
          <span className="text-obsidian-700">·</span>
          <span className="font-mono tabular text-slate-500">
            {telemetry?.active_asr || health?.active_asr || config.asr_engine}
          </span>
          {config.autopilot_enabled && activeMode !== 'idle' && (
            <>
              <span className="text-obsidian-700">·</span>
              <span className="text-jade-400 font-medium">{MODE_BADGE[activeMode]}</span>
            </>
          )}
        </div>
      </div>

      {/* Main Toolbar */}
      <header className="h-[52px] bg-[#10151f] border-b border-obsidian-750 px-3 flex items-center gap-2 shrink-0">
        {/* Nav buttons */}
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            disabled={!canGoBack}
            onClick={() => webviewRef.current?.goBack()}
            className="p-1.5 rounded-lg text-slate-300 hover:bg-obsidian-750 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
            title="Quay lại"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!canGoForward}
            onClick={() => webviewRef.current?.goForward()}
            className="p-1.5 rounded-lg text-slate-300 hover:bg-obsidian-750 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
            title="Tiến tới"
          >
            <ArrowRight className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => webviewRef.current?.reload()}
            disabled={!currentUrl}
            className="p-1.5 rounded-lg text-slate-300 hover:bg-obsidian-750 disabled:opacity-30 transition-colors"
            title="Tải lại"
          >
            <RotateCw className={`w-3.5 h-3.5 ${isLoadingPage ? 'animate-spin text-jade-400' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => {
              setCurrentUrl('');
              setAddressInput('');
              setCanGoBack(false);
              setCanGoForward(false);
            }}
            className="p-1.5 rounded-lg text-slate-300 hover:bg-obsidian-750 transition-colors"
            title="Trang chủ"
          >
            <Home className="w-4 h-4" />
          </button>
        </div>

        {/* Omnibox */}
        <form
          className="flex-1 min-w-[200px]"
          onSubmit={(e) => {
            e.preventDefault();
            navigateTo(addressInput);
          }}
        >
          <div className="relative flex items-center">
            <Globe className="w-3.5 h-3.5 text-slate-500 absolute left-3 pointer-events-none" />
            <input
              type="text"
              value={addressInput}
              onChange={(e) => setAddressInput(e.target.value)}
              placeholder="Nhập URL YouTube, Bilibili, Twitch, Manga hoặc tìm kiếm..."
              className="w-full h-9 pl-8 pr-3 rounded-lg bg-[#0b0e14] border border-obsidian-700 text-[13px] text-slate-100 placeholder:text-slate-500 outline-none focus:border-jade-500 transition-colors select-text"
            />
          </div>
        </form>

        {/* Primary CTA: 1 Prominent Auto-Pilot Toggle */}
        <button
          type="button"
          onClick={() => void handleToggleAutopilot()}
          title="Bật/tắt Dịch Tự Động (Alt+S)"
          className={`h-9 px-3.5 rounded-lg border text-[12.5px] font-semibold flex items-center gap-2 shrink-0 transition-colors ${
            config.autopilot_enabled
              ? 'bg-jade-500/18 border-jade-400/80 text-jade-300 hover:bg-jade-500/25'
              : 'bg-obsidian-800 border-obsidian-700 text-slate-300 hover:border-obsidian-600'
          }`}
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>{config.autopilot_enabled ? 'Dịch Tự Động: BẬT' : 'Dịch Tự Động: TẮT'}</span>
        </button>

        {/* Quick Web Bilingual Read Mode Toggle */}
        <button
          type="button"
          onClick={() => void handleUpdateConfig({ web_bilingual_mode: !config.web_bilingual_mode })}
          title="Chế độ đọc song ngữ trên web (gốc mờ phía trên, tiếng Việt phía dưới)"
          className={`h-9 px-2.5 rounded-lg border text-[12px] font-medium flex items-center gap-1.5 shrink-0 transition-colors ${
            config.web_bilingual_mode
              ? 'bg-jade-500/18 border-jade-400/70 text-jade-300 hover:bg-jade-500/25'
              : 'bg-obsidian-800 border-obsidian-700 text-slate-300 hover:bg-obsidian-750'
          }`}
        >
          <Languages className="w-3.5 h-3.5" />
          <span>Song ngữ</span>
        </button>

        {/* External App Overlay Button */}
        <button
          type="button"
          onClick={() => void handleToggleExternalOverlay()}
          title="Phủ phụ đề xuyên chuột lên VLC, game, Discord... (Alt+H ẩn/hiện, Alt+L khóa chuột)"
          className={`h-9 px-3 rounded-lg border text-[12px] font-medium flex items-center gap-1.5 shrink-0 transition-colors ${
            overlayState.externalActive
              ? 'bg-amber-500/15 border-amber-400/70 text-amber-300 hover:bg-amber-500/25'
              : 'bg-obsidian-800 border-obsidian-700 text-slate-200 hover:bg-obsidian-750'
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          <span>Phủ App Ngoài</span>
        </button>

        {/* Backend Status + VRAM Pill */}
        <div
          title={statusTitle}
          className="h-9 px-2.5 rounded-lg bg-[#0b0e14] border border-obsidian-750 flex items-center gap-2 shrink-0"
        >
          <span className={`w-2 h-2 rounded-full ${statusDotClass}`} />
          <span className="font-mono tabular text-[11px] text-slate-300">{vramText}</span>
        </div>

        {/* Settings Gear */}
        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          title="Cài đặt, Từ điển, Lịch sử & Mô hình"
          className="h-9 w-9 rounded-lg bg-obsidian-800 border border-obsidian-700 flex items-center justify-center text-slate-300 hover:text-white hover:bg-obsidian-750 shrink-0 transition-colors"
        >
          <Settings className="w-4 h-4" />
        </button>
      </header>

      {/* Compact Bookmarks Strip */}
      <div className="h-8 bg-[#0d121b] border-b border-obsidian-800 px-3 flex items-center gap-1 overflow-x-auto shrink-0">
        {BOOKMARKS.map((bm) => (
          <button
            key={bm.url}
            type="button"
            onClick={() => navigateTo(bm.url)}
            className="px-2.5 py-1 rounded text-[11.5px] text-slate-400 hover:text-slate-100 hover:bg-obsidian-800 transition-colors whitespace-nowrap"
          >
            {bm.label}
          </button>
        ))}
        <div className="ml-auto flex items-center gap-2 text-[11px] text-slate-500 whitespace-nowrap">
          <button
            type="button"
            onClick={() => void window.livesub.openQuickSnip()}
            className="flex items-center gap-1 hover:text-jade-300 transition-colors"
          >
            <Scissors className="w-3 h-3" />
            <span>Alt+Q</span>
          </button>
          <span className="text-obsidian-750">·</span>
          <button
            type="button"
            onClick={() => void window.livesub.openRoiSelector()}
            title={
              config.manual_roi
                ? `Đang dùng vùng ROI [${config.manual_roi.join(', ')}] — bấm để khoanh lại`
                : 'Khoanh vùng màn hình (ROI) để dịch Telegram, Discord, Game hoặc khung sub cố định'
            }
            className={`flex items-center gap-1 transition-colors ${
              config.manual_roi ? 'text-jade-400 font-medium' : 'hover:text-jade-300'
            }`}
          >
            <Crop className="w-3 h-3" />
            <span>{config.manual_roi ? 'ROI ✓' : 'ROI'}</span>
          </button>
          {config.manual_roi && (
            <button
              type="button"
              onClick={() => void window.livesub.confirmRoi(null)}
              title="Xóa ROI để quay lại tự động nhận diện video"
              className="text-amber-400 hover:text-amber-200 px-1"
            >
              ×
            </button>
          )}
        </div>
      </div>

      {/* Compact Dismissible Backend Warning / Fallback Banner */}
      {showErrorBanner && backendError && (
        <div className="px-3 py-1.5 bg-amber-500/12 border-b border-amber-400/40 flex items-center justify-between gap-2 text-[11.5px] text-amber-200 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
            <span className="truncate" title={backendError}>
              {fallbackActive ? 'Dự phòng NLLB: ' : 'Cảnh báo engine: '}
              {backendError}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setDismissedError(backendError)}
            className="px-1.5 py-0.5 rounded text-amber-300 hover:text-white hover:bg-amber-500/20 text-xs shrink-0"
            title="Ẩn cảnh báo"
          >
            ×
          </button>
        </div>
      )}

      {/* Main Content Area: Built-in Smart Browser or Clean Start Page */}
      <main className="flex-1 relative bg-[#0b0e14] overflow-hidden">
        {currentUrl ? (
          <webview
            ref={webviewRef as React.RefObject<never>}
            src={currentUrl}
            partition="persist:livesub-browser"
            allowpopups={true as unknown as never}
            className="w-full h-full border-0"
          />
        ) : (
          <div className="w-full h-full overflow-y-auto flex items-center justify-center p-8">
            <div className="w-full max-w-[780px] space-y-8">
              <div className="space-y-2">
                <div className="flex items-center gap-2.5">
                  <span className={`w-2.5 h-2.5 rounded-full ${statusDotClass}`} />
                  <span className="text-xs font-medium text-slate-400">{statusTitle}</span>
                </div>
                <h1 className="text-3xl font-semibold tracking-tight text-white">
                  Mở video, manga hoặc trang web.
                </h1>
                <p className="text-sm text-slate-400 max-w-[540px] leading-relaxed">
                  Auto-Pilot tự nhận diện phụ đề cứng trên video, âm thanh livestream WASAPI, bóng thoại
                  manga/webtoon và văn bản web để dịch trực tiếp sang tiếng Việt — cookie đăng nhập được lưu
                  bền vững trên máy.
                </p>
              </div>

              <div className="grid grid-cols-3 gap-3">
                {BOOKMARKS.map(({ label, url, desc, icon: Icon }) => (
                  <button
                    key={url}
                    type="button"
                    onClick={() => navigateTo(url)}
                    className="group p-4 rounded-xl bg-[#10151f] border border-obsidian-750 hover:border-jade-500/60 hover:bg-[#131a27] text-left transition-all"
                  >
                    <div className="flex items-center justify-between mb-3">
                      <Icon className="w-4 h-4 text-jade-400" />
                      <span className="text-[10.5px] font-mono text-slate-500 group-hover:text-slate-300">
                        Mở →
                      </span>
                    </div>
                    <div className="text-sm font-semibold text-slate-100">{label}</div>
                    <div className="text-[11.5px] text-slate-400 mt-0.5">{desc}</div>
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pt-4 border-t border-obsidian-800 text-xs text-slate-400">
                <div>
                  <span className="font-mono text-jade-400 mr-1.5">Alt+S</span>
                  Bật/tắt Auto-Pilot
                </div>
                <div>
                  <span className="font-mono text-jade-400 mr-1.5">Alt+Space</span>
                  Dịch ngược nhanh
                </div>
                <div>
                  <span className="font-mono text-jade-400 mr-1.5">Alt+Enter</span>
                  Dịch ngay trong ô nhập
                </div>
                <div>
                  <span className="font-mono text-jade-400 mr-1.5">Alt+Q</span>
                  Chụp dịch nhanh
                </div>
                <div>
                  <span className="font-mono text-jade-400 mr-1.5">Alt+L</span>
                  Khóa xuyên chuột
                </div>
                <div>
                  <span className="font-mono text-jade-400 mr-1.5">Alt+H</span>
                  Ẩn/hiện Overlay
                </div>
                <div>
                  <span className="font-mono text-slate-200 mr-1.5">Giữ Alt</span>
                  Xem bản gốc
                </div>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Settings Slide-Over Drawer */}
      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        config={config}
        onUpdateConfig={handleUpdateConfig}
        telemetry={telemetry}
        downloads={downloads}
        backendOnline={backendState === 'online'}
      />
    </div>
  );
};

export const App: React.FC = () => {
  const hash = window.location.hash;
  if (hash.startsWith('#/overlay')) return <ExternalOverlay />;
  if (hash.startsWith('#/roi')) return <RegionSelector mode="roi" />;
  if (hash.startsWith('#/snip')) return <RegionSelector mode="snip" />;
  if (hash.startsWith('#/composer')) return <QuickComposer />;
  return <MainBrowserApp />;
};

export default App;
