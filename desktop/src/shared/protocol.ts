/**
 * LiveSub Local — Immutable Protocol Types matching v:\game\translator\PROTOCOL.md
 */

export const API_BASE = 'http://127.0.0.1:18765';
export const WS_URL = 'ws://127.0.0.1:18765/ws';

export type SourceLang = 'auto' | (string & {});
export type TargetLang = string;
export type ReverseTargetLang = 'auto' | (string & {});
export type VideoPreset = 'livestream_fast' | 'cinema_pro' | 'ultra_light';
export type MangaPreset = 'tamkun_pro' | 'precision_7b' | 'fast_1.8b';
export type TranslationModel =
  | 'hy-mt-1.8b'
  | 'hy-mt-7b'
  | 'qwen3-8b'
  | 'qwen3-8b-abliterated'
  | 'nllb-600m';
export type AsrEngine = 'sensevoice' | 'whisper-turbo';
export type TamkunStyle = 'auto' | 'manga_jp' | 'manhua_hanviet' | 'cinema_casual';
export type InpaintMode = 'smart_hybrid' | 'full_lama' | 'fast_fill';
export type ManualRoi = [number, number, number, number] | null;
export type ContextHint = 'browser' | 'external_app';
export type ActiveMode = 'idle' | 'video_ocr' | 'video_audio' | 'manga' | 'external_overlay';
export type HistoryMode = 'audio' | 'video_ocr' | 'manga' | 'web';
export type ModelCategory = 'runtime' | 'translation' | 'asr' | 'ocr' | 'manga';
export type ModelStatusValue = 'ready' | 'missing' | 'downloading' | 'error';
export type ReverseMode = 'chat' | 'search' | 'hashtag' | 'general';

export interface ConfigObject {
  autopilot_enabled: boolean;
  source_lang: SourceLang;
  target_lang: TargetLang;
  video_preset: VideoPreset;
  manga_preset: MangaPreset;
  translation_model: TranslationModel;
  manga_translation_model: TranslationModel;
  reverse_model: TranslationModel;
  reverse_target_lang: ReverseTargetLang;
  web_bilingual_mode: boolean;
  uncensored_slang_mode: boolean;
  asr_engine: AsrEngine;
  tamkun_style: TamkunStyle;
  inpaint_mode: InpaintMode;
  external_overlay_mode: boolean;
  manual_roi: ManualRoi;
  bilingual_overlay: boolean;
  offline_locked: boolean;
}

export const DEFAULT_CONFIG: ConfigObject = {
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

// 3.1 GET /api/health
export interface HealthResponse {
  status: string;
  offline_locked: boolean;
  active_llm: TranslationModel | string;
  active_asr: AsrEngine | string;
  autopilot_enabled: boolean;
  vram_used_mb: number;
  vram_total_mb: number;
  last_error?: string | null;
  fallback_active?: boolean;
}

// 3.3 POST /api/autopilot/toggle
export interface AutopilotToggleRequest {
  enabled: boolean;
  context_hint: ContextHint;
}

// 3.4 Audio
export interface AudioDevice {
  index: number;
  name: string;
  is_default: boolean;
  is_loopback: boolean;
}

export interface AudioDevicesResponse {
  devices: AudioDevice[];
}

export interface AudioStartRequest {
  device_index: number | null;
  asr_engine: AsrEngine | null;
}

export interface AudioStartResponse {
  status: string;
  device_index: number | null;
  asr_engine: AsrEngine | string;
}

// 3.5 POST /api/video/ocr
export interface VideoOcrRequest {
  image_base64: string;
  source_lang: SourceLang;
  frame_id: string;
  video_id: string;
  translate: boolean;
  crop_y_range?: [number, number];
  subtitle_only?: boolean;
}

export interface OcrBlock {
  id: string;
  bbox: [number, number, number, number];
  bbox_norm: [number, number, number, number];
  original: string;
  translated: string;
  bg_color: [number, number, number, number];
  text_color: [number, number, number];
  confidence: number;
  hashtags_orig?: string[];
}

export interface VideoOcrResponse {
  frame_id: string;
  changed: boolean;
  source_lang: string;
  blocks: OcrBlock[];
  latency_ms: {
    ocr: number;
    translate: number;
    total: number;
  };
}

// 3.6 External Desktop App Video Overlay
export interface ExternalStartRequest {
  auto_motion_detect: boolean;
  roi: ManualRoi;
  enable_audio: boolean;
  enable_ocr: boolean;
  scale_factor?: number;
}

// 3.7 POST /api/manga/translate
export interface MangaTranslateRequest {
  image_base64: string;
  page_id: string;
  source_lang: SourceLang;
  tamkun_style: TamkunStyle | null;
  priority: 0 | 1;
  slice_webtoon: boolean;
}

export interface MangaBubble {
  id: string;
  bbox: [number, number, number, number];
  orientation: 'vertical' | 'horizontal';
  original: string;
  translated: string;
  is_solid_bg: boolean;
  bg_color: [number, number, number];
  text_color: [number, number, number];
  inpaint_method: 'solid_fill' | 'lama';
}

export interface MangaTranslateResponse {
  page_id: string;
  width: number;
  height: number;
  inpainted_image_base64: string;
  inpainted_mime: string;
  bubbles: MangaBubble[];
  latency_ms: {
    detect: number;
    ocr: number;
    inpaint: number;
    translate: number;
    total: number;
  };
}

// 3.8 POST /api/web/translate_batch
export interface WebTranslateItemReq {
  id: string;
  text: string;
}

export interface WebTranslateBatchRequest {
  items: WebTranslateItemReq[];
  source_lang: SourceLang;
  tamkun_style: TamkunStyle | null;
}

export interface WebTranslateItemRes {
  id: string;
  original: string;
  translated: string;
  detected_lang: string;
  hashtags_orig?: string[];
}

export interface WebTranslateBatchResponse {
  items: WebTranslateItemRes[];
  latency_ms: number;
}

// 3.8b POST /api/translate/reverse
export interface ReverseVariant {
  text: string;
  note: string;
}

export interface ReverseTranslateRequest {
  text: string;
  source_lang: SourceLang;
  target_lang: ReverseTargetLang;
  mode: ReverseMode;
  bilingual: boolean;
  include_variants: boolean;
  page_context: string | null;
}

export interface ReverseTranslateResponse {
  original: string;
  target_lang: string;
  mode: ReverseMode;
  primary: string;
  bilingual_text: string;
  variants: ReverseVariant[];
  model_used: string;
  latency_ms: number;
}

// 3.9 Glossary
export interface GlossaryEntry {
  source: string;
  target: string;
  note: string;
}

export interface GlossaryData {
  active_profile: string;
  profiles: Record<string, GlossaryEntry[]>;
}

// 3.10 History
export interface HistoryEntry {
  id: string;
  ts: number;
  end_ts: number;
  mode: HistoryMode;
  source_lang: string;
  original: string;
  translated: string;
  hashtags_orig?: string[];
}

export interface HistoryResponse {
  entries: HistoryEntry[];
}

// 3.11 Models
export interface ModelInfo {
  id: string;
  name: string;
  category: ModelCategory;
  size_mb: number;
  downloaded: boolean;
  path: string;
  status: ModelStatusValue;
}

export interface ModelsStatusResponse {
  offline_locked: boolean;
  models_dir: string;
  models: ModelInfo[];
}

export interface ModelsDownloadRequest {
  model_ids: string[];
}

export interface ModelsDownloadResponse {
  status: string;
  model_ids: string[];
}

// 4. WebSocket Events
export interface SubtitleAudioPayload {
  id: string;
  status: 'interim' | 'final';
  source_lang: string;
  original: string;
  translated: string;
  latency_ms: {
    asr: number;
    translate: number;
  };
}

export interface SubtitleVideoOcrPayload {
  video_rect: [number, number, number, number] | null;
  is_roi?: boolean;
  blocks: OcrBlock[];
  latency_ms: {
    ocr: number;
    translate: number;
  };
}

export interface MotionVideoRectPayload {
  rect: [number, number, number, number] | null;
  confidence: number;
}

export interface TelemetryPayload {
  vram_used_mb: number;
  vram_total_mb: number;
  cpu_percent: number;
  ram_mb: number;
  ocr_ms: number;
  asr_ms: number;
  mt_ms: number;
  active_llm: string;
  active_asr: string;
  offline_locked: boolean;
  last_error?: string | null;
  fallback_active?: boolean;
}

export interface DownloadProgressPayload {
  model_id: string;
  downloaded_bytes: number;
  total_bytes: number;
  percent: number;
  status: 'downloading' | 'done' | 'error';
  error: string | null;
}

export interface AutopilotStatePayload {
  enabled: boolean;
  active_mode: ActiveMode;
}

export type WsEvent =
  | { type: 'subtitle_audio'; payload: SubtitleAudioPayload; ts: number }
  | { type: 'subtitle_video_ocr'; payload: SubtitleVideoOcrPayload; ts: number }
  | { type: 'motion_video_rect'; payload: MotionVideoRectPayload; ts: number }
  | { type: 'telemetry'; payload: TelemetryPayload; ts: number }
  | { type: 'download_progress'; payload: DownloadProgressPayload; ts: number }
  | { type: 'autopilot_state'; payload: AutopilotStatePayload; ts: number }
  | { type: 'pong'; payload: Record<string, never>; ts: number };

export const MODEL_LABELS: Record<TranslationModel, string> = {
  'hy-mt-1.8b': 'HY-MT1.5 1.8B (Nhanh, Q8_0)',
  'hy-mt-7b': 'HY-MT1.5 7B (Chuẩn xác, Q4_K_M)',
  'qwen3-8b': 'Qwen3 8B (Văn phong Tamkun)',
  'qwen3-8b-abliterated': 'Qwen3 8B Abliterated (Slang / Không kiểm duyệt)',
  'nllb-600m': 'NLLB-200 600M (Siêu nhẹ, đa ngôn ngữ)',
};

export const ASR_LABELS: Record<AsrEngine, string> = {
  sensevoice: 'SenseVoiceSmall INT8 (CPU, 0 VRAM)',
  'whisper-turbo': 'Whisper large-v3-turbo (CUDA)',
};

export const TAMKUN_LABELS: Record<TamkunStyle, string> = {
  auto: 'Tự động theo ngữ cảnh',
  manga_jp: 'Manga Nhật (tự nhiên, ngôi xưng)',
  manhua_hanviet: 'Manhua Trung (Hán-Việt, tu tiên)',
  cinema_casual: 'Phim / Livestream (khẩu ngữ đời thường)',
};

export const INPAINT_LABELS: Record<InpaintMode, string> = {
  smart_hybrid: 'Smart Hybrid (Nhanh + LaMa khi cần)',
  full_lama: 'Full LaMa (Xóa sâu mọi vùng ảnh)',
  fast_fill: 'Fast Fill (Siêu tốc, nền trơn)',
};

export const SOURCE_LANG_OPTIONS: { code: string; label: string }[] = [
  { code: 'auto', label: 'Tự động' },
  { code: 'en', label: 'Tiếng Anh (EN)' },
  { code: 'zh', label: 'Tiếng Trung (ZH)' },
  { code: 'ja', label: 'Tiếng Nhật (JA)' },
  { code: 'ko', label: 'Tiếng Hàn (KO)' },
  { code: 'ru', label: 'Tiếng Nga (RU)' },
  { code: 'fr', label: 'Tiếng Pháp (FR)' },
  { code: 'de', label: 'Tiếng Đức (DE)' },
  { code: 'es', label: 'Tiếng Tây Ban Nha (ES)' },
  { code: 'th', label: 'Tiếng Thái (TH)' },
  { code: 'id', label: 'Tiếng Indonesia (ID)' },
  { code: 'pt', label: 'Tiếng Bồ Đào Nha (PT)' },
  { code: 'it', label: 'Tiếng Ý (IT)' },
  { code: 'ar', label: 'Tiếng Ả Rập (AR)' },
];

export const REVERSE_TARGET_OPTIONS: { code: string; label: string; short: string }[] = [
  { code: 'auto', label: 'Tự động theo trang', short: 'Auto' },
  { code: 'zh', label: 'Tiếng Trung (ZH)', short: 'ZH' },
  { code: 'en', label: 'Tiếng Anh (EN)', short: 'EN' },
  { code: 'ja', label: 'Tiếng Nhật (JA)', short: 'JA' },
  { code: 'vi', label: 'Tiếng Việt (VI)', short: 'VI' },
];

export const HASHTAG_RE =
  /#[\w\u00C0-\u024F\u1E00-\u1EFF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]+/g;

export function extractHashtags(text: string): string[] {
  if (!text) return [];
  const matches = text.match(HASHTAG_RE);
  if (!matches) return [];
  return Array.from(new Set(matches));
}
