import React, { useEffect, useState } from 'react';
import {
  X,
  SlidersHorizontal,
  BookOpen,
  History,
  Boxes,
  Plus,
  Trash2,
  Save,
  Download,
  Copy,
  Check,
  Crop,
  Scissors,
  RotateCcw,
  Volume2,
  VolumeX,
  Lock,
  Unlock,
  RefreshCw,
} from 'lucide-react';
import {
  ASR_LABELS,
  INPAINT_LABELS,
  MODEL_LABELS,
  REVERSE_TARGET_OPTIONS,
  SOURCE_LANG_OPTIONS,
  TAMKUN_LABELS,
  extractHashtags,
  type AsrEngine,
  type AudioDevice,
  type ConfigObject,
  type DownloadProgressPayload,
  type GlossaryData,
  type GlossaryEntry,
  type HistoryEntry,
  type HistoryMode,
  type InpaintMode,
  type MangaPreset,
  type ModelInfo,
  type ModelsStatusResponse,
  type ReverseTargetLang,
  type SourceLang,
  type TamkunStyle,
  type TelemetryPayload,
  type TranslationModel,
  type VideoPreset,
} from '../../shared/protocol';

type DrawerTab = 'general' | 'glossary' | 'history' | 'models';

interface SettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  config: ConfigObject;
  onUpdateConfig: (patch: Partial<ConfigObject>) => Promise<void>;
  telemetry: TelemetryPayload | null;
  downloads: Record<string, DownloadProgressPayload>;
  backendOnline: boolean;
}

const MODE_LABELS: Record<HistoryMode, string> = {
  audio: 'Audio',
  video_ocr: 'Video OCR',
  manga: 'Manga',
  web: 'Web',
};

const CATEGORY_LABELS: Record<ModelInfo['category'], string> = {
  runtime: 'Runtime',
  translation: 'Dịch thuật (LLM)',
  asr: 'Nhận diện giọng nói',
  ocr: 'OCR Phụ đề',
  manga: 'Manga & Xóa chữ',
};

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  open,
  onClose,
  config,
  onUpdateConfig,
  telemetry,
  downloads,
  backendOnline,
}) => {
  const [tab, setTab] = useState<DrawerTab>('general');

  // Audio state
  const [audioDevices, setAudioDevices] = useState<AudioDevice[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<string>('');
  const [audioRunning, setAudioRunning] = useState(false);

  // Glossary state
  const [glossary, setGlossary] = useState<GlossaryData>({
    active_profile: 'default',
    profiles: { default: [] },
  });
  const [newProfileName, setNewProfileName] = useState('');
  const [glossarySavedFlash, setGlossarySavedFlash] = useState(false);
  const [glossaryError, setGlossaryError] = useState('');

  // History state
  const [historyEntries, setHistoryEntries] = useState<HistoryEntry[]>([]);
  const [historyFilter, setHistoryFilter] = useState<'all' | HistoryMode>('all');
  const [historyQuery, setHistoryQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [exportNote, setExportNote] = useState('');

  // Models state
  const [modelsStatus, setModelsStatus] = useState<ModelsStatusResponse | null>(null);
  const [contextClearedFlash, setContextClearedFlash] = useState(false);

  const loadAudioDevices = async () => {
    try {
      const res = await window.livesub.getAudioDevices();
      setAudioDevices(res.devices || []);
      const def = res.devices.find((d) => d.is_default && d.is_loopback) || res.devices.find((d) => d.is_default);
      if (def && !selectedDevice) setSelectedDevice(String(def.index));
    } catch {
      setAudioDevices([]);
    }
  };

  const loadGlossary = async () => {
    try {
      const data = await window.livesub.getGlossary();
      setGlossary(data);
      setGlossaryError('');
    } catch {
      setGlossaryError('Chưa tải được từ điển (backend offline).');
    }
  };

  const loadHistory = async () => {
    try {
      const data = await window.livesub.getHistory();
      setHistoryEntries(data.entries || []);
    } catch {
      setHistoryEntries([]);
    }
  };

  const loadModels = async () => {
    try {
      const data = await window.livesub.getModelsStatus();
      setModelsStatus(data);
    } catch {
      setModelsStatus(null);
    }
  };

  useEffect(() => {
    if (!open || !backendOnline) return;
    if (tab === 'general') void loadAudioDevices();
    if (tab === 'glossary') void loadGlossary();
    if (tab === 'history') void loadHistory();
    if (tab === 'models') void loadModels();
  }, [open, tab, backendOnline]);

  // Refresh models list when a download finishes
  useEffect(() => {
    if (!open || tab !== 'models' || !backendOnline) return;
    const anyDone = Object.values(downloads).some((d) => d.status === 'done');
    if (anyDone) void loadModels();
  }, [downloads, open, tab, backendOnline]);

  if (!open) return null;

  const activeEntries: GlossaryEntry[] = glossary.profiles[glossary.active_profile] || [];

  const updateActiveEntries = (entries: GlossaryEntry[]) => {
    setGlossary((prev) => ({
      ...prev,
      profiles: {
        ...prev.profiles,
        [prev.active_profile]: entries,
      },
    }));
  };

  const handleSaveGlossary = async () => {
    try {
      const saved = await window.livesub.saveGlossary(glossary);
      setGlossary(saved);
      setGlossaryError('');
      setGlossarySavedFlash(true);
      window.setTimeout(() => setGlossarySavedFlash(false), 1600);
    } catch (err) {
      setGlossaryError(err instanceof Error ? err.message : 'Lỗi lưu từ điển');
    }
  };

  const handleAddProfile = () => {
    const clean = newProfileName.trim().replace(/[^\w\-]/g, '_');
    if (!clean || glossary.profiles[clean]) return;
    setGlossary((prev) => ({
      active_profile: clean,
      profiles: { ...prev.profiles, [clean]: [] },
    }));
    setNewProfileName('');
  };

  const handleDeleteProfile = async (profileId: string) => {
    if (profileId === 'default' && Object.keys(glossary.profiles).length <= 1) return;
    try {
      const updated = await window.livesub.deleteGlossaryProfile(profileId);
      setGlossary(updated);
    } catch {
      const nextProfiles = { ...glossary.profiles };
      delete nextProfiles[profileId];
      const fallback = Object.keys(nextProfiles)[0] || 'default';
      if (!nextProfiles[fallback]) nextProfiles[fallback] = [];
      setGlossary({ active_profile: fallback, profiles: nextProfiles });
    }
  };

  const handleExport = async (format: 'srt' | 'txt') => {
    try {
      const res = await window.livesub.exportHistory(format);
      if (res.saved) {
        setExportNote(`Đã xuất file .${format}`);
        window.setTimeout(() => setExportNote(''), 2500);
      }
    } catch {
      setExportNote('Lỗi xuất lịch sử');
      window.setTimeout(() => setExportNote(''), 2500);
    }
  };

  const handleClearContext = async () => {
    try {
      await window.livesub.clearContext();
      setContextClearedFlash(true);
      window.setTimeout(() => setContextClearedFlash(false), 1500);
    } catch {
      // ignore
    }
  };

  const handleStartAudio = async () => {
    try {
      await window.livesub.startAudio({
        device_index: selectedDevice ? Number(selectedDevice) : null,
        asr_engine: config.asr_engine,
      });
      setAudioRunning(true);
    } catch {
      setAudioRunning(false);
    }
  };

  const handleStopAudio = async () => {
    try {
      await window.livesub.stopAudio();
    } finally {
      setAudioRunning(false);
    }
  };

  const filteredHistory = historyEntries.filter((item) => {
    if (historyFilter !== 'all' && item.mode !== historyFilter) return false;
    if (historyQuery.trim()) {
      const q = historyQuery.toLowerCase();
      return item.original.toLowerCase().includes(q) || item.translated.toLowerCase().includes(q);
    }
    return true;
  });

  const vramUsed = telemetry?.vram_used_mb ?? 0;
  const vramTotal = telemetry?.vram_total_mb ?? 8188;
  const vramPct = Math.min(100, Math.round((vramUsed / Math.max(1, vramTotal)) * 100));

  const missingCount = modelsStatus?.models.filter((m) => !m.downloaded).length ?? 0;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/45 backdrop-blur-[1px]"
        onClick={onClose}
      />

      {/* Drawer */}
      <aside className="relative w-[430px] max-w-[95vw] h-full bg-[#0f141e] border-l border-obsidian-700 shadow-2xl flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-obsidian-750 shrink-0">
          <div>
            <h2 className="text-sm font-semibold text-white tracking-tight">Cài đặt nâng cao</h2>
            <p className="text-[11px] text-slate-400">LiveSub Local Engine · 127.0.0.1:18765</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-obsidian-750 transition-colors"
            title="Đóng"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="grid grid-cols-4 border-b border-obsidian-750 bg-[#0c1018] shrink-0">
          {(
            [
              { id: 'general', label: 'Chung', icon: SlidersHorizontal },
              { id: 'glossary', label: 'Từ điển', icon: BookOpen },
              { id: 'history', label: 'Lịch sử', icon: History },
              { id: 'models', label: 'Mô hình', icon: Boxes },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`flex items-center justify-center gap-1.5 py-2.5 text-xs font-medium border-b-2 transition-colors ${
                tab === id
                  ? 'border-jade-400 text-jade-400 bg-jade-500/5'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {tab === 'general' && (
            <>
              {/* Quick Presets */}
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-[11px] font-medium text-slate-400">Preset Video</label>
                  <select
                    value={config.video_preset}
                    onChange={(e) => void onUpdateConfig({ video_preset: e.target.value as VideoPreset })}
                    className="w-full bg-obsidian-800 border border-obsidian-700 rounded-lg px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-jade-500"
                  >
                    <option value="livestream_fast">Livestream Fast</option>
                    <option value="cinema_pro">Cinema Pro</option>
                    <option value="ultra_light">Ultra Light</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="text-[11px] font-medium text-slate-400">Preset Manga</label>
                  <select
                    value={config.manga_preset}
                    onChange={(e) => void onUpdateConfig({ manga_preset: e.target.value as MangaPreset })}
                    className="w-full bg-obsidian-800 border border-obsidian-700 rounded-lg px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-jade-500"
                  >
                    <option value="tamkun_pro">Tamkun Pro</option>
                    <option value="precision_7b">Precision 7B</option>
                    <option value="fast_1.8b">Fast 1.8B</option>
                  </select>
                </div>
              </div>

              {/* Models & Style */}
              <div className="space-y-3 pt-1">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-400">Mô hình dịch Video / Audio / Web</label>
                  <select
                    value={config.translation_model}
                    onChange={(e) => void onUpdateConfig({ translation_model: e.target.value as TranslationModel })}
                    className="w-full bg-obsidian-800 border border-obsidian-700 rounded-lg px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-jade-500"
                  >
                    {(Object.keys(MODEL_LABELS) as TranslationModel[]).map((m) => (
                      <option key={m} value={m}>
                        {MODEL_LABELS[m]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-400">Mô hình dịch Manga / Comic</label>
                  <select
                    value={config.manga_translation_model}
                    onChange={(e) =>
                      void onUpdateConfig({ manga_translation_model: e.target.value as TranslationModel })
                    }
                    className="w-full bg-obsidian-800 border border-obsidian-700 rounded-lg px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-jade-500"
                  >
                    {(Object.keys(MODEL_LABELS) as TranslationModel[]).map((m) => (
                      <option key={m} value={m}>
                        {MODEL_LABELS[m]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-400">Mô hình dịch ngược (Chat / Search / #Tag)</label>
                  <select
                    value={config.reverse_model}
                    onChange={(e) => void onUpdateConfig({ reverse_model: e.target.value as TranslationModel })}
                    className="w-full bg-obsidian-800 border border-obsidian-700 rounded-lg px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-jade-500"
                  >
                    {(Object.keys(MODEL_LABELS) as TranslationModel[]).map((m) => (
                      <option key={m} value={m}>
                        {MODEL_LABELS[m]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-400">Ngôn ngữ đích khi dịch ngược</label>
                  <select
                    value={config.reverse_target_lang}
                    onChange={(e) =>
                      void onUpdateConfig({ reverse_target_lang: e.target.value as ReverseTargetLang })
                    }
                    className="w-full bg-obsidian-800 border border-obsidian-700 rounded-lg px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-jade-500"
                  >
                    {REVERSE_TARGET_OPTIONS.map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-400">Engine nhận diện giọng nói (ASR)</label>
                  <select
                    value={config.asr_engine}
                    onChange={(e) => void onUpdateConfig({ asr_engine: e.target.value as AsrEngine })}
                    className="w-full bg-obsidian-800 border border-obsidian-700 rounded-lg px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-jade-500"
                  >
                    {(Object.keys(ASR_LABELS) as AsrEngine[]).map((a) => (
                      <option key={a} value={a}>
                        {ASR_LABELS[a]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-slate-400">Ngôn ngữ gốc</label>
                    <select
                      value={config.source_lang}
                      onChange={(e) => void onUpdateConfig({ source_lang: e.target.value as SourceLang })}
                      className="w-full bg-obsidian-800 border border-obsidian-700 rounded-lg px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-jade-500"
                    >
                      {SOURCE_LANG_OPTIONS.map((opt) => (
                        <option key={opt.code} value={opt.code}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-slate-400">Xóa chữ Manga</label>
                    <select
                      value={config.inpaint_mode}
                      onChange={(e) => void onUpdateConfig({ inpaint_mode: e.target.value as InpaintMode })}
                      className="w-full bg-obsidian-800 border border-obsidian-700 rounded-lg px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-jade-500"
                    >
                      {(Object.keys(INPAINT_LABELS) as InpaintMode[]).map((m) => (
                        <option key={m} value={m}>
                          {INPAINT_LABELS[m]}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-400">Văn phong dịch (Tamkun Style)</label>
                  <select
                    value={config.tamkun_style}
                    onChange={(e) => void onUpdateConfig({ tamkun_style: e.target.value as TamkunStyle })}
                    className="w-full bg-obsidian-800 border border-obsidian-700 rounded-lg px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-jade-500"
                  >
                    {(Object.keys(TAMKUN_LABELS) as TamkunStyle[]).map((s) => (
                      <option key={s} value={s}>
                        {TAMKUN_LABELS[s]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Toggles */}
              <div className="space-y-2.5 pt-2 border-t border-obsidian-750">
                <label className="flex items-center justify-between cursor-pointer py-1">
                  <div>
                    <div className="text-xs font-medium text-slate-100">Đọc song ngữ trên web</div>
                    <div className="text-[11px] text-slate-400">Hiển thị gốc mờ phía trên, tiếng Việt phía dưới</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={config.web_bilingual_mode}
                    onChange={(e) => void onUpdateConfig({ web_bilingual_mode: e.target.checked })}
                    className="w-4 h-4 accent-jade-500 cursor-pointer"
                  />
                </label>

                <label className="flex items-center justify-between cursor-pointer py-1">
                  <div>
                    <div className="text-xs font-medium text-slate-100">Chế độ Slang / Không kiểm duyệt</div>
                    <div className="text-[11px] text-slate-400">Dịch sát slang, thành ngữ & nội dung nhạy cảm (Abliterated)</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={config.uncensored_slang_mode}
                    onChange={(e) => void onUpdateConfig({ uncensored_slang_mode: e.target.checked })}
                    className="w-4 h-4 accent-jade-500 cursor-pointer"
                  />
                </label>

                <label className="flex items-center justify-between cursor-pointer py-1">
                  <div>
                    <div className="text-xs font-medium text-slate-100">Phụ đề song ngữ (Video)</div>
                    <div className="text-[11px] text-slate-400">Hiển thị kèm dòng gốc dưới bản tiếng Việt</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={config.bilingual_overlay}
                    onChange={(e) => void onUpdateConfig({ bilingual_overlay: e.target.checked })}
                    className="w-4 h-4 accent-jade-500 cursor-pointer"
                  />
                </label>

                <label className="flex items-center justify-between cursor-pointer py-1">
                  <div className="flex items-center gap-2">
                    {config.offline_locked ? (
                      <Lock className="w-3.5 h-3.5 text-jade-400" />
                    ) : (
                      <Unlock className="w-3.5 h-3.5 text-amber-400" />
                    )}
                    <div>
                      <div className="text-xs font-medium text-slate-100">Khóa chế độ Offline tuyệt đối</div>
                      <div className="text-[11px] text-slate-400">Chặn mọi kết nối tải model ngoài ý muốn</div>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={config.offline_locked}
                    onChange={(e) => void onUpdateConfig({ offline_locked: e.target.checked })}
                    className="w-4 h-4 accent-jade-500 cursor-pointer"
                  />
                </label>
              </div>

              {/* Audio Device Selector */}
              <div className="space-y-2 pt-2 border-t border-obsidian-750">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-medium text-slate-400">Thiết bị thu âm (WASAPI Loopback)</label>
                  <button
                    type="button"
                    onClick={() => void loadAudioDevices()}
                    className="text-[11px] text-slate-400 hover:text-slate-200 flex items-center gap-1"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Làm mới
                  </button>
                </div>
                <select
                  value={selectedDevice}
                  onChange={(e) => setSelectedDevice(e.target.value)}
                  className="w-full bg-obsidian-800 border border-obsidian-700 rounded-lg px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-jade-500"
                >
                  <option value="">Tự động chọn thiết bị mặc định</option>
                  {audioDevices.map((d) => (
                    <option key={d.index} value={String(d.index)}>
                      {d.name} {d.is_default ? '(Mặc định)' : ''}
                    </option>
                  ))}
                </select>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void handleStartAudio()}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                      audioRunning
                        ? 'bg-jade-500/15 border-jade-500/60 text-jade-400'
                        : 'bg-obsidian-800 border-obsidian-700 text-slate-200 hover:bg-obsidian-750'
                    }`}
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                    Bật dịch Audio
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleStopAudio()}
                    className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium border bg-obsidian-800 border-obsidian-700 text-slate-300 hover:bg-obsidian-750 transition-colors"
                  >
                    <VolumeX className="w-3.5 h-3.5" />
                    Dừng Audio
                  </button>
                </div>
              </div>

              {/* ROI & Quick Actions */}
              <div className="space-y-2 pt-2 border-t border-obsidian-750">
                <label className="text-[11px] font-medium text-slate-400">Vùng nhận diện & Công cụ</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      void window.livesub.openRoiSelector();
                    }}
                    className="flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-medium bg-obsidian-800 border border-obsidian-700 text-slate-200 hover:border-jade-500/60 transition-colors"
                  >
                    <Crop className="w-3.5 h-3.5 text-jade-400" />
                    Chọn vùng ROI
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      void window.livesub.openQuickSnip();
                    }}
                    className="flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-medium bg-obsidian-800 border border-obsidian-700 text-slate-200 hover:border-jade-500/60 transition-colors"
                  >
                    <Scissors className="w-3.5 h-3.5 text-jade-400" />
                    Chụp dịch (Alt+Q)
                  </button>
                </div>
                {config.manual_roi && (
                  <div className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-obsidian-850 border border-obsidian-750 text-[11px]">
                    <span className="font-mono tabular text-slate-300">
                      ROI: [{config.manual_roi.join(', ')}]
                    </span>
                    <button
                      type="button"
                      onClick={() => void onUpdateConfig({ manual_roi: null })}
                      className="text-amber-400 hover:underline"
                    >
                      Xóa ROI
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => void handleClearContext()}
                  className="w-full flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-medium bg-obsidian-800 border border-obsidian-700 text-slate-300 hover:text-white hover:bg-obsidian-750 transition-colors"
                >
                  {contextClearedFlash ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-jade-400" />
                      Đã xóa ngữ cảnh hội thoại
                    </>
                  ) : (
                    <>
                      <RotateCcw className="w-3.5 h-3.5" />
                      Xóa ngữ cảnh hội thoại (Rolling Context)
                    </>
                  )}
                </button>
              </div>

              {/* Hotkeys Card */}
              <div className="p-3 rounded-lg bg-[#0b0e14] border border-obsidian-750 space-y-1.5">
                <div className="text-[11px] font-medium text-slate-400">Phím tắt toàn hệ thống</div>
                <div className="grid grid-cols-2 gap-y-1.5 text-[11px]">
                  <span className="text-slate-300">Bật/tắt Auto-Pilot</span>
                  <span className="font-mono text-right text-jade-400">Alt + S</span>
                  <span className="text-slate-300">Dịch ngược toàn hệ thống</span>
                  <span className="font-mono text-right text-jade-400">Alt + Space</span>
                  <span className="text-slate-300">Dịch ngược ô nhập web</span>
                  <span className="font-mono text-right text-jade-400">Alt + Enter</span>
                  <span className="text-slate-300">Chụp & dịch nhanh</span>
                  <span className="font-mono text-right text-jade-400">Alt + Q</span>
                  <span className="text-slate-300">Khóa/mở xuyên chuột</span>
                  <span className="font-mono text-right text-jade-400">Alt + L</span>
                  <span className="text-slate-300">Ẩn/hiện Overlay ngoài</span>
                  <span className="font-mono text-right text-jade-400">Alt + H</span>
                  <span className="text-slate-300">Xem nhanh bản gốc</span>
                  <span className="font-mono text-right text-slate-300">Giữ Alt</span>
                </div>
              </div>
            </>
          )}

          {tab === 'glossary' && (
            <div className="space-y-3">
              {/* Profile Selector */}
              <div className="flex items-center gap-2">
                <select
                  value={glossary.active_profile}
                  onChange={(e) => setGlossary((prev) => ({ ...prev, active_profile: e.target.value }))}
                  className="flex-1 bg-obsidian-800 border border-obsidian-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-jade-500"
                >
                  {Object.keys(glossary.profiles).map((p) => (
                    <option key={p} value={p}>
                      Hồ sơ: {p} ({glossary.profiles[p]?.length ?? 0} từ)
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void handleDeleteProfile(glossary.active_profile)}
                  className="p-2 rounded-lg bg-obsidian-800 border border-obsidian-700 text-slate-400 hover:text-red-400 transition-colors"
                  title="Xóa hồ sơ hiện tại"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex gap-2">
                <input
                  value={newProfileName}
                  onChange={(e) => setNewProfileName(e.target.value)}
                  placeholder="Tên hồ sơ mới (vd: tu_tien)"
                  className="flex-1 bg-obsidian-850 border border-obsidian-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-jade-500"
                />
                <button
                  type="button"
                  onClick={handleAddProfile}
                  className="px-3 py-1.5 rounded-lg bg-obsidian-800 border border-obsidian-700 text-xs text-slate-200 hover:bg-obsidian-750"
                >
                  Tạo
                </button>
              </div>

              {glossaryError && <div className="text-[11px] text-amber-400">{glossaryError}</div>}

              {/* Entries */}
              <div className="space-y-2">
                {activeEntries.map((entry, idx) => (
                  <div
                    key={idx}
                    className="p-2.5 rounded-lg bg-obsidian-850 border border-obsidian-750 space-y-1.5"
                  >
                    <div className="flex gap-1.5">
                      <input
                        value={entry.source}
                        onChange={(e) => {
                          const next = [...activeEntries];
                          next[idx] = { ...entry, source: e.target.value };
                          updateActiveEntries(next);
                        }}
                        placeholder="Từ gốc (vd: 师兄)"
                        className="flex-1 bg-obsidian-900 border border-obsidian-700 rounded px-2 py-1 text-xs text-white outline-none focus:border-jade-500"
                      />
                      <input
                        value={entry.target}
                        onChange={(e) => {
                          const next = [...activeEntries];
                          next[idx] = { ...entry, target: e.target.value };
                          updateActiveEntries(next);
                        }}
                        placeholder="Bản dịch (vd: sư huynh)"
                        className="flex-1 bg-obsidian-900 border border-obsidian-700 rounded px-2 py-1 text-xs text-jade-300 outline-none focus:border-jade-500"
                      />
                      <button
                        type="button"
                        onClick={() => updateActiveEntries(activeEntries.filter((_, i) => i !== idx))}
                        className="p-1 text-slate-500 hover:text-red-400"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <input
                      value={entry.note}
                      onChange={(e) => {
                        const next = [...activeEntries];
                        next[idx] = { ...entry, note: e.target.value };
                        updateActiveEntries(next);
                      }}
                      placeholder="Ghi chú ngữ cảnh (tùy chọn)"
                      className="w-full bg-obsidian-900 border border-obsidian-750 rounded px-2 py-1 text-[11px] text-slate-300 outline-none focus:border-jade-500"
                    />
                  </div>
                ))}

                {activeEntries.length === 0 && (
                  <div className="text-center py-6 text-xs text-slate-500 border border-dashed border-obsidian-750 rounded-lg">
                    Chưa có thuật ngữ nào trong hồ sơ này.
                  </div>
                )}
              </div>

              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => updateActiveEntries([...activeEntries, { source: '', target: '', note: '' }])}
                  className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-obsidian-800 border border-obsidian-700 text-xs font-medium text-slate-200 hover:bg-obsidian-750"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Thêm thuật ngữ
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveGlossary()}
                  className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-jade-500/20 border border-jade-500/60 text-xs font-semibold text-jade-300 hover:bg-jade-500/30"
                >
                  {glossarySavedFlash ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      Đã lưu
                    </>
                  ) : (
                    <>
                      <Save className="w-3.5 h-3.5" />
                      Lưu từ điển
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {tab === 'history' && (
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <input
                  value={historyQuery}
                  onChange={(e) => setHistoryQuery(e.target.value)}
                  placeholder="Tìm kiếm lịch sử dịch..."
                  className="flex-1 bg-obsidian-850 border border-obsidian-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-jade-500"
                />
                <button
                  type="button"
                  onClick={() => void loadHistory()}
                  className="p-2 rounded-lg bg-obsidian-800 border border-obsidian-700 text-slate-400 hover:text-white"
                  title="Tải lại"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-center justify-between gap-2">
                <div className="flex gap-1 flex-wrap">
                  {(['all', 'audio', 'video_ocr', 'manga', 'web'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setHistoryFilter(m)}
                      className={`px-2 py-1 rounded text-[11px] font-medium border transition-colors ${
                        historyFilter === m
                          ? 'bg-jade-500/15 border-jade-500/50 text-jade-300'
                          : 'bg-obsidian-850 border-obsidian-750 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {m === 'all' ? 'Tất cả' : MODE_LABELS[m]}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void handleExport('srt')}
                  className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-obsidian-800 border border-obsidian-700 text-xs text-slate-200 hover:bg-obsidian-750"
                >
                  <Download className="w-3.5 h-3.5 text-jade-400" />
                  Xuất .SRT
                </button>
                <button
                  type="button"
                  onClick={() => void handleExport('txt')}
                  className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-obsidian-800 border border-obsidian-700 text-xs text-slate-200 hover:bg-obsidian-750"
                >
                  <Download className="w-3.5 h-3.5 text-jade-400" />
                  Xuất .TXT
                </button>
              </div>
              {exportNote && <div className="text-[11px] text-jade-400">{exportNote}</div>}

              <div className="space-y-2">
                {filteredHistory.slice().reverse().map((item) => {
                  const tags =
                    item.hashtags_orig && item.hashtags_orig.length > 0
                      ? item.hashtags_orig
                      : extractHashtags(item.original);
                  return (
                    <div
                      key={item.id}
                      className="p-2.5 rounded-lg bg-obsidian-850 border border-obsidian-750 space-y-1.5"
                    >
                      <div className="flex items-center justify-between text-[10.5px]">
                        <div className="flex items-center gap-2">
                          <span className="px-1.5 py-0.5 rounded bg-obsidian-750 text-jade-300 font-medium">
                            {MODE_LABELS[item.mode] || item.mode}
                          </span>
                          <span className="font-mono tabular text-slate-500">
                            {new Date(item.ts * 1000).toLocaleTimeString('vi-VN')}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              void window.livesub.writeClipboard(item.original);
                              setCopiedId(`${item.id}-orig`);
                              window.setTimeout(() => setCopiedId(null), 1200);
                            }}
                            className="px-1.5 py-0.5 rounded bg-obsidian-800 border border-obsidian-700 text-[10px] text-slate-300 hover:border-jade-500/60 hover:text-white transition-colors"
                            title="Copy câu gốc"
                          >
                            {copiedId === `${item.id}-orig` ? 'Đã copy!' : 'Copy gốc'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              void window.livesub.writeClipboard(`${item.translated}\n${item.original}`);
                              setCopiedId(item.id);
                              window.setTimeout(() => setCopiedId(null), 1200);
                            }}
                            className="text-slate-500 hover:text-slate-200"
                            title="Copy song ngữ"
                          >
                            {copiedId === item.id ? <Check className="w-3 h-3 text-jade-400" /> : <Copy className="w-3 h-3" />}
                          </button>
                        </div>
                      </div>
                      <div className="text-xs font-medium text-white leading-snug">{item.translated}</div>
                      <div className="text-[11px] text-slate-400 leading-snug">{item.original}</div>
                      {tags.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {tags.map((tag) => {
                            const tagKey = `${item.id}-${tag}`;
                            const isCopied = copiedId === tagKey;
                            return (
                              <button
                                key={tag}
                                type="button"
                                onClick={() => {
                                  void window.livesub.writeClipboard(tag);
                                  setCopiedId(tagKey);
                                  window.setTimeout(() => setCopiedId(null), 1100);
                                }}
                                className={`px-1.5 py-0.5 rounded border text-[10.5px] font-medium transition-colors ${
                                  isCopied
                                    ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-300'
                                    : 'bg-jade-500/12 border-jade-500/35 text-jade-300 hover:bg-jade-500/25'
                                }`}
                                title={`Copy hashtag gốc: ${tag}`}
                              >
                                {isCopied ? 'Đã copy!' : tag}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
                {filteredHistory.length === 0 && (
                  <div className="text-center py-8 text-xs text-slate-500 border border-dashed border-obsidian-750 rounded-lg">
                    Chưa có lịch sử dịch phù hợp.
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'models' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between p-2.5 rounded-lg bg-obsidian-850 border border-obsidian-750 text-xs">
                <div className="flex items-center gap-2">
                  {config.offline_locked ? (
                    <Lock className="w-3.5 h-3.5 text-jade-400" />
                  ) : (
                    <Unlock className="w-3.5 h-3.5 text-amber-400" />
                  )}
                  <span className="text-slate-200">
                    {modelsStatus ? `${modelsStatus.models.length} mô hình` : 'Chưa kết nối backend'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void loadModels()}
                    className="p-1 text-slate-400 hover:text-white"
                    title="Làm mới"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                  {missingCount > 0 && (
                    <button
                      type="button"
                      onClick={() => void window.livesub.downloadModels([])}
                      className="px-2.5 py-1 rounded bg-jade-500/20 border border-jade-500/50 text-jade-300 text-[11px] font-medium hover:bg-jade-500/30"
                    >
                      Tải {missingCount} còn thiếu
                    </button>
                  )}
                </div>
              </div>

              {modelsStatus?.models.map((m) => {
                const prog = downloads[m.id];
                const isDownloading = prog?.status === 'downloading' || m.status === 'downloading';
                const pct = prog ? Math.round(prog.percent) : m.downloaded ? 100 : 0;

                return (
                  <div
                    key={m.id}
                    className="p-3 rounded-lg bg-obsidian-850 border border-obsidian-750 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-100 truncate">{m.name}</div>
                        <div className="text-[11px] text-slate-400 flex items-center gap-2 mt-0.5">
                          <span>{CATEGORY_LABELS[m.category] || m.category}</span>
                          <span className="font-mono tabular">
                            {m.size_mb >= 1024 ? `${(m.size_mb / 1024).toFixed(2)} GB` : `${m.size_mb} MB`}
                          </span>
                        </div>
                      </div>

                      {m.downloaded ? (
                        <span className="px-2 py-0.5 rounded bg-jade-500/15 border border-jade-500/40 text-jade-300 text-[10.5px] font-medium shrink-0">
                          Sẵn sàng
                        </span>
                      ) : isDownloading ? (
                        <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-300 text-[10.5px] font-mono tabular shrink-0">
                          {pct}%
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void window.livesub.downloadModels([m.id])}
                          className="px-2 py-1 rounded bg-obsidian-750 border border-obsidian-600 text-[11px] text-slate-100 hover:border-jade-400 shrink-0"
                        >
                          Tải về
                        </button>
                      )}
                    </div>

                    {isDownloading && (
                      <div className="space-y-1">
                        <div className="w-full h-1.5 bg-obsidian-950 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-jade-400 transition-all duration-200"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        {prog && (
                          <div className="flex justify-between text-[10px] font-mono tabular text-slate-400">
                            <span>{(prog.downloaded_bytes / (1024 * 1024)).toFixed(1)} MB</span>
                            <span>{(prog.total_bytes / (1024 * 1024)).toFixed(1)} MB</span>
                          </div>
                        )}
                      </div>
                    )}

                    {prog?.status === 'error' && prog.error && (
                      <div className="text-[11px] text-red-400">{prog.error}</div>
                    )}
                  </div>
                );
              })}

              {!modelsStatus && (
                <div className="text-center py-8 text-xs text-slate-500 border border-dashed border-obsidian-750 rounded-lg">
                  Cần kết nối backend để xem trạng thái mô hình.
                </div>
              )}
            </div>
          )}
        </div>

        {/* Live Telemetry HUD Footer */}
        <footer className="px-4 py-3 border-t border-obsidian-750 bg-[#0b0e14] shrink-0 space-y-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-400">VRAM GPU</span>
            <span className="font-mono tabular text-slate-200">
              {vramUsed} / {vramTotal} MB ({vramPct}%)
            </span>
          </div>
          <div className="w-full h-1.5 bg-obsidian-800 rounded-full overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${
                vramPct > 90 ? 'bg-red-500' : vramPct > 75 ? 'bg-amber-400' : 'bg-jade-400'
              }`}
              style={{ width: `${vramPct}%` }}
            />
          </div>
          <div className="grid grid-cols-5 gap-1 pt-0.5 text-center font-mono tabular text-[10px]">
            <div>
              <div className="text-slate-500">CPU</div>
              <div className="text-slate-200">{telemetry ? `${telemetry.cpu_percent.toFixed(0)}%` : '--'}</div>
            </div>
            <div>
              <div className="text-slate-500">RAM</div>
              <div className="text-slate-200">{telemetry ? `${(telemetry.ram_mb / 1024).toFixed(1)}G` : '--'}</div>
            </div>
            <div>
              <div className="text-slate-500">OCR</div>
              <div className="text-jade-400">{telemetry ? `${telemetry.ocr_ms}ms` : '--'}</div>
            </div>
            <div>
              <div className="text-slate-500">ASR</div>
              <div className="text-jade-400">{telemetry ? `${telemetry.asr_ms}ms` : '--'}</div>
            </div>
            <div>
              <div className="text-slate-500">MT</div>
              <div className="text-jade-400">{telemetry ? `${telemetry.mt_ms}ms` : '--'}</div>
            </div>
          </div>
        </footer>
      </aside>
    </div>
  );
};
