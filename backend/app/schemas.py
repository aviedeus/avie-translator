"""Pydantic schemas strictly mirroring v:\\game\\translator\\PROTOCOL.md."""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

SourceLang = str
TargetLang = str
VideoPreset = Literal["livestream_fast", "cinema_pro", "ultra_light"]
MangaPreset = Literal["tamkun_pro", "precision_7b", "fast_1.8b"]
TranslationModelId = Literal["hy-mt-1.8b", "hy-mt-7b", "qwen3-8b", "qwen3-8b-abliterated", "nllb-600m"]
AsrEngineId = Literal["sensevoice", "whisper-turbo"]
TamkunStyle = Literal["auto", "manga_jp", "manhua_hanviet", "cinema_casual"]
InpaintMode = Literal["smart_hybrid", "full_lama", "fast_fill"]
ContextHint = Literal["browser", "external_app"]
Orientation = Literal["vertical", "horizontal"]
InpaintMethod = Literal["solid_fill", "lama"]
HistoryMode = Literal["audio", "video_ocr", "manga", "web"]
ReverseMode = Literal["chat", "search", "hashtag", "general"]
ModelCategory = Literal["runtime", "translation", "asr", "ocr", "manga"]
ModelStatus = Literal["ready", "missing", "downloading", "error"]
ActiveMode = Literal["idle", "video_ocr", "video_audio", "manga", "external_overlay"]


class ConfigModel(BaseModel):
    autopilot_enabled: bool = True
    source_lang: SourceLang = "auto"
    target_lang: TargetLang = "vi"
    video_preset: VideoPreset = "livestream_fast"
    manga_preset: MangaPreset = "tamkun_pro"
    translation_model: TranslationModelId = "hy-mt-1.8b"
    manga_translation_model: TranslationModelId = "hy-mt-1.8b"
    reverse_model: TranslationModelId = "qwen3-8b-abliterated"
    reverse_target_lang: SourceLang = "auto"
    web_bilingual_mode: bool = False
    uncensored_slang_mode: bool = True
    asr_engine: AsrEngineId = "sensevoice"
    tamkun_style: TamkunStyle = "auto"
    inpaint_mode: InpaintMode = "smart_hybrid"
    external_overlay_mode: bool = False
    manual_roi: Optional[list[int]] = None
    bilingual_overlay: bool = False
    offline_locked: bool = True


class HealthResponse(BaseModel):
    status: str = "ok"
    offline_locked: bool = True
    active_llm: str
    active_asr: str
    autopilot_enabled: bool
    vram_used_mb: int
    vram_total_mb: int
    last_error: Optional[str] = None
    fallback_active: bool = False


class AutopilotToggleRequest(BaseModel):
    enabled: bool
    context_hint: ContextHint = "browser"


class AudioDevice(BaseModel):
    index: int
    name: str
    is_default: bool
    is_loopback: bool


class AudioDevicesResponse(BaseModel):
    devices: list[AudioDevice]


class AudioStartRequest(BaseModel):
    device_index: Optional[int] = None
    asr_engine: Optional[AsrEngineId] = None


class AudioStartResponse(BaseModel):
    status: str = "started"
    device_index: int
    asr_engine: AsrEngineId


class AudioLatestResponse(BaseModel):
    running: bool
    asr_engine: str
    last_error: Optional[str] = None
    subtitle: Optional[dict[str, Any]] = None


class SimpleStatusResponse(BaseModel):
    status: str


class VideoOcrRequest(BaseModel):
    image_base64: str
    source_lang: SourceLang = "auto"
    frame_id: str = "f-0"
    video_id: str = "v-0"
    translate: bool = True
    crop_y_range: Optional[list[float]] = None
    subtitle_only: bool = True


class VideoOcrBlock(BaseModel):
    id: str
    bbox: list[int]
    bbox_norm: list[float]
    original: str
    translated: str
    bg_color: list[int]
    text_color: list[int]
    confidence: float
    hashtags_orig: list[str] = Field(default_factory=list)


class VideoOcrLatency(BaseModel):
    ocr: int
    translate: int
    total: int


class VideoOcrResponse(BaseModel):
    frame_id: str
    changed: bool
    source_lang: str
    blocks: list[VideoOcrBlock]
    latency_ms: VideoOcrLatency


class ExternalVideoStartRequest(BaseModel):
    auto_motion_detect: bool = True
    roi: Optional[list[int]] = None
    enable_audio: bool = True
    enable_ocr: bool = True
    scale_factor: float = 1.0


class ExternalVideoStartResponse(BaseModel):
    status: str = "started"
    auto_motion_detect: bool
    roi: Optional[list[int]] = None


class MangaTranslateRequest(BaseModel):
    image_base64: str
    page_id: str = "p-01"
    source_lang: SourceLang = "auto"
    tamkun_style: Optional[TamkunStyle] = None
    priority: int = 0
    slice_webtoon: bool = True


class MangaBubble(BaseModel):
    id: str
    bbox: list[int]
    orientation: Orientation
    original: str
    translated: str
    is_solid_bg: bool
    bg_color: list[int]
    text_color: list[int]
    inpaint_method: InpaintMethod


class MangaLatency(BaseModel):
    detect: int
    ocr: int
    inpaint: int
    translate: int
    total: int


class MangaTranslateResponse(BaseModel):
    page_id: str
    width: int
    height: int
    inpainted_image_base64: str
    inpainted_mime: str = "image/jpeg"
    bubbles: list[MangaBubble]
    latency_ms: MangaLatency


class WebTranslateItemIn(BaseModel):
    id: str
    text: str


class WebTranslateBatchRequest(BaseModel):
    items: list[WebTranslateItemIn]
    source_lang: SourceLang = "auto"
    tamkun_style: Optional[TamkunStyle] = None


class WebTranslateItemOut(BaseModel):
    id: str
    original: str
    translated: str
    detected_lang: str
    hashtags_orig: list[str] = Field(default_factory=list)


class WebTranslateBatchResponse(BaseModel):
    items: list[WebTranslateItemOut]
    latency_ms: int


class ReverseTranslateRequest(BaseModel):
    text: str
    source_lang: SourceLang = "vi"
    target_lang: SourceLang = "zh"
    mode: ReverseMode = "chat"
    bilingual: bool = False
    include_variants: bool = True
    page_context: Optional[str] = None


class ReverseVariant(BaseModel):
    text: str
    note: str = ""


class ReverseTranslateResponse(BaseModel):
    original: str
    target_lang: str
    mode: ReverseMode
    primary: str
    bilingual_text: str
    variants: list[ReverseVariant] = Field(default_factory=list)
    model_used: str
    latency_ms: int


class GlossaryEntry(BaseModel):
    source: str
    target: str
    note: str = ""


class GlossaryModel(BaseModel):
    active_profile: str = "default"
    profiles: dict[str, list[GlossaryEntry]] = Field(default_factory=lambda: {"default": []})


class HistoryEntry(BaseModel):
    id: str
    ts: float
    end_ts: float
    mode: HistoryMode
    source_lang: str
    original: str
    translated: str
    hashtags_orig: list[str] = Field(default_factory=list)


class HistoryResponse(BaseModel):
    entries: list[HistoryEntry]


class ModelInfo(BaseModel):
    id: str
    name: str
    category: ModelCategory
    size_mb: int
    downloaded: bool
    path: str
    status: ModelStatus


class ModelsStatusResponse(BaseModel):
    offline_locked: bool
    models_dir: str
    models: list[ModelInfo]


class ModelsDownloadRequest(BaseModel):
    model_ids: list[str] = Field(default_factory=list)


class ModelsDownloadResponse(BaseModel):
    status: str = "queued"
    model_ids: list[str]


class WsEnvelope(BaseModel):
    type: str
    payload: dict[str, Any] = Field(default_factory=dict)
    ts: float
