import type {
  ConfigObject,
  HealthResponse,
  InpaintMode,
  ReverseTargetLang,
  SourceLang,
  TamkunStyle,
} from '../../desktop/src/shared/protocol';

interface PopupState {
  backendOnline: boolean;
  health: HealthResponse | null;
  config: ConfigObject;
}

interface TabStatus {
  activeMode?: string;
  videoCount?: number;
  mangaTranslatedCount?: number;
  mangaPendingCount?: number;
  webTranslatedCount?: number;
  corsAudioFallback?: boolean;
  lastError?: string | null;
}

const elDot = document.getElementById('status-dot') as HTMLElement;
const elStatusText = document.getElementById('status-text') as HTMLElement;
const elFallbackBadge = document.getElementById('fallback-badge') as HTMLElement;
const elErrorBanner = document.getElementById('error-banner') as HTMLElement;
const elVram = document.getElementById('vram-pill') as HTMLElement;
const elToggleBtn = document.getElementById('autopilot-toggle') as HTMLButtonElement;
const elToggleLabel = document.getElementById('autopilot-label') as HTMLElement;
const elSourceLang = document.getElementById('source-lang') as HTMLSelectElement;
const elReverseTargetLang = document.getElementById('reverse-target-lang') as HTMLSelectElement;
const elTamkunStyle = document.getElementById('tamkun-style') as HTMLSelectElement;
const elInpaintMode = document.getElementById('inpaint-mode') as HTMLSelectElement;
const elWebBilingual = document.getElementById('web-bilingual-toggle') as HTMLInputElement;
const elBilingual = document.getElementById('bilingual-toggle') as HTMLInputElement;
const elSlangToggle = document.getElementById('uncensored-slang-toggle') as HTMLInputElement;
const elSlangBadge = document.getElementById('slang-badge') as HTMLElement;
const elTabSummary = document.getElementById('tab-summary') as HTMLElement;
const elModelMeta = document.getElementById('model-meta') as HTMLElement;
const elRescanBtn = document.getElementById('rescan-btn') as HTMLButtonElement;

let currentConfig: ConfigObject | null = null;
let lastBackendError: string | null = null;
let lastTabError: string | null = null;

function renderErrorBanner(): void {
  const err = lastTabError || lastBackendError;
  if (err) {
    elErrorBanner.hidden = false;
    elErrorBanner.textContent = err;
  } else {
    elErrorBanner.hidden = true;
    elErrorBanner.textContent = '';
  }
}

function renderState(state: PopupState): void {
  currentConfig = state.config;
  const fallbackActive = Boolean(state.health?.fallback_active);
  lastBackendError = state.health?.last_error || null;

  if (!state.backendOnline) {
    elDot.className = 'dot offline';
    elStatusText.textContent = 'Chưa kết nối backend';
    elFallbackBadge.hidden = true;
  } else if (fallbackActive) {
    elDot.className = 'dot warn';
    elStatusText.textContent = 'Đang chạy dự phòng';
    elFallbackBadge.hidden = false;
  } else if (lastBackendError) {
    elDot.className = 'dot warn';
    elStatusText.textContent = 'Cảnh báo engine';
    elFallbackBadge.hidden = true;
  } else {
    elDot.className = 'dot online';
    elStatusText.textContent = 'Engine sẵn sàng';
    elFallbackBadge.hidden = true;
  }
  renderErrorBanner();

  if (state.health) {
    const usedGb = (state.health.vram_used_mb / 1024).toFixed(1);
    const totalGb = (state.health.vram_total_mb / 1024).toFixed(1);
    elVram.textContent = `${usedGb}/${totalGb} GB`;
    elModelMeta.textContent = `${state.health.active_llm} · ${state.health.active_asr}`;
  } else {
    elVram.textContent = '--';
    elModelMeta.textContent = '127.0.0.1:18765';
  }

  const enabled = state.config.autopilot_enabled;
  elToggleBtn.classList.toggle('active', enabled);
  elToggleLabel.textContent = enabled ? 'Dịch Tự Động: BẬT' : 'Dịch Tự Động: TẮT';

  elSourceLang.value = state.config.source_lang;
  elReverseTargetLang.value = state.config.reverse_target_lang || 'auto';
  elTamkunStyle.value = state.config.tamkun_style;
  elInpaintMode.value = state.config.inpaint_mode;
  elWebBilingual.checked = Boolean(state.config.web_bilingual_mode);
  elBilingual.checked = Boolean(state.config.bilingual_overlay);

  const slangOn = state.config.uncensored_slang_mode !== false;
  elSlangToggle.checked = slangOn;
  elSlangBadge.classList.toggle('on', slangOn);
  elSlangBadge.textContent = slangOn ? 'BẬT' : 'TẮT';
}

function renderTabStatus(status: TabStatus | null): void {
  lastTabError = status?.lastError || null;
  renderErrorBanner();
  if (!status) {
    elTabSummary.textContent = 'Mở video, manga hoặc bài viết để tự động dịch';
    return;
  }
  const parts: string[] = [];
  if (status.videoCount && status.videoCount > 0) {
    parts.push(`${status.videoCount} video${status.corsAudioFallback ? ' (audio)' : ''}`);
  }
  if ((status.mangaTranslatedCount ?? 0) > 0 || (status.mangaPendingCount ?? 0) > 0) {
    parts.push(`Manga ${status.mangaTranslatedCount ?? 0} xong / ${status.mangaPendingCount ?? 0} chờ`);
  }
  if ((status.webTranslatedCount ?? 0) > 0) {
    parts.push(`${status.webTranslatedCount} đoạn web`);
  }
  elTabSummary.textContent = parts.length > 0 ? parts.join(' · ') : 'Đang theo dõi trang hiện tại';
}

function sendPatch(patch: Partial<ConfigObject>): void {
  chrome.runtime.sendMessage(
    { type: 'UPDATE_CONFIG', patch },
    (res: { config?: ConfigObject; backendOnline?: boolean }) => {
      if (res?.config) {
        renderState({
          backendOnline: Boolean(res.backendOnline),
          health: null,
          config: res.config,
        });
        refresh();
      }
    },
  );
}

function refresh(): void {
  chrome.runtime.sendMessage({ type: 'GET_STATE' }, (res: PopupState) => {
    if (res?.config) renderState(res);
  });
  chrome.runtime.sendMessage({ type: 'GET_TAB_STATUS' }, (res: { status?: TabStatus | null }) => {
    renderTabStatus(res?.status ?? null);
  });
}

elToggleBtn.addEventListener('click', () => {
  const next = !(currentConfig?.autopilot_enabled ?? true);
  sendPatch({ autopilot_enabled: next });
});

elSourceLang.addEventListener('change', () => {
  sendPatch({ source_lang: elSourceLang.value as SourceLang });
});

elReverseTargetLang.addEventListener('change', () => {
  sendPatch({ reverse_target_lang: elReverseTargetLang.value as ReverseTargetLang });
});

elTamkunStyle.addEventListener('change', () => {
  sendPatch({ tamkun_style: elTamkunStyle.value as TamkunStyle });
});

elInpaintMode.addEventListener('change', () => {
  sendPatch({ inpaint_mode: elInpaintMode.value as InpaintMode });
});

elWebBilingual.addEventListener('change', () => {
  sendPatch({ web_bilingual_mode: elWebBilingual.checked });
});

elBilingual.addEventListener('change', () => {
  sendPatch({ bilingual_overlay: elBilingual.checked });
});

elSlangToggle.addEventListener('change', () => {
  sendPatch({ uncensored_slang_mode: elSlangToggle.checked });
});

elRescanBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'RESCAN_ACTIVE_TAB' });
  window.setTimeout(refresh, 350);
});

refresh();
