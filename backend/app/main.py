"""LiveSub Local FastAPI + WebSocket backend (127.0.0.1:18765)."""

from __future__ import annotations

import asyncio
import time
from contextlib import asynccontextmanager
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import PlainTextResponse

from .asr.audio_capture import list_audio_devices
from .asr.pipeline import RealtimeAsrPipeline
from .capture.external_loop import ExternalVideoOverlayLoop
from .capture.frame_diff import FrameStabilityGate
from .config import MODELS_DIR, ConfigManager, enforce_offline_env
from .events import EventHub
from .history import HistoryStore
from .manga.detector import ComicTextDetector
from .manga.inpainter import SmartHybridInpainter
from .manga.pipeline import MangaPipeline
from .models_manager import ModelsManager
from .ocr.image_utils import decode_base64_image
from .ocr.rapid_engine import RapidOcrEngine
from .pipeline.telemetry import get_host_stats, get_vram_mb
from .schemas import (
    AudioDevicesResponse,
    AudioLatestResponse,
    AudioStartRequest,
    AudioStartResponse,
    AutopilotToggleRequest,
    ConfigModel,
    ExternalVideoStartRequest,
    ExternalVideoStartResponse,
    GlossaryModel,
    HealthResponse,
    HistoryResponse,
    MangaTranslateRequest,
    MangaTranslateResponse,
    ModelsDownloadRequest,
    ModelsDownloadResponse,
    ModelsStatusResponse,
    ReverseTranslateRequest,
    ReverseTranslateResponse,
    SimpleStatusResponse,
    VideoOcrRequest,
    VideoOcrResponse,
    WebTranslateBatchRequest,
    WebTranslateBatchResponse,
)
from .translate.context import DialogueContext, GlossaryManager
from .translate.lang_detect import detect_language, extract_hashtags
from .translate.router import TranslationRouter


class AppState:
    def __init__(self) -> None:
        self.config_mgr = ConfigManager()
        self.events = EventHub()
        self.history = HistoryStore()
        self.glossary = GlossaryManager()
        self.context = DialogueContext(max_pairs=5)
        self.translator = TranslationRouter(self.glossary, self.context)
        self.ocr = RapidOcrEngine()
        self.video_gate = FrameStabilityGate(stability_ms=100, dedup_ratio=88.0)
        self.detector = ComicTextDetector()
        self.inpainter = SmartHybridInpainter()
        self.manga = MangaPipeline(self.detector, self.inpainter, self.ocr, self.translator)
        self.asr = RealtimeAsrPipeline(self.config_mgr, self.translator, self.events, self.history)
        self.external_video = ExternalVideoOverlayLoop(
            self.config_mgr, self.ocr, self.translator, self.events, self.history
        )
        self.models = ModelsManager(progress_cb=self._on_download_progress)
        self.active_mode: str = "idle"
        self.telemetry_task: asyncio.Task[None] | None = None

    def _on_download_progress(
        self,
        model_id: str,
        downloaded_bytes: int,
        total_bytes: int,
        percent: float,
        status: str,
        error: str | None,
    ) -> None:
        self.events.broadcast_threadsafe(
            "download_progress",
            {
                "model_id": model_id,
                "downloaded_bytes": downloaded_bytes,
                "total_bytes": total_bytes,
                "percent": percent,
                "status": status,
                "error": error,
            },
        )

    def refresh_active_mode(self) -> str:
        cfg = self.config_mgr.get()
        if not cfg.autopilot_enabled:
            self.active_mode = "idle"
        elif self.external_video.is_running or cfg.external_overlay_mode:
            self.active_mode = "external_overlay"
        elif self.asr.capture.is_running:
            self.active_mode = "video_audio"
        return self.active_mode

    async def apply_config_patch(self, patch: dict[str, Any]) -> ConfigModel:
        prev, updated = self.config_mgr.update(patch)
        if prev.asr_engine != updated.asr_engine:
            self.asr.set_engine(updated.asr_engine)
        if prev.translation_model != updated.translation_model:
            self.translator.llama.clear_error()
            # Hot-swap lazily or immediately if server is already running on a different model
            if self.translator.llama.is_running() or self.translator.nllb.is_loaded or self.translator.fallback_active:
                try:
                    await self.translator.prepare_model(updated.translation_model)
                except Exception:
                    pass
        if prev.autopilot_enabled != updated.autopilot_enabled or prev.external_overlay_mode != updated.external_overlay_mode:
            mode = self.refresh_active_mode()
            await self.events.broadcast(
                "autopilot_state",
                {"enabled": updated.autopilot_enabled, "active_mode": mode},
            )
        return updated

    async def telemetry_loop(self) -> None:
        while True:
            try:
                cfg = self.config_mgr.get()
                vram_used, vram_total = get_vram_mb()
                cpu_pct, ram_mb = get_host_stats()
                await self.events.broadcast(
                    "telemetry",
                    {
                        "vram_used_mb": vram_used,
                        "vram_total_mb": vram_total,
                        "cpu_percent": cpu_pct,
                        "ram_mb": ram_mb,
                        "ocr_ms": self.ocr.last_ocr_ms,
                        "asr_ms": self.asr.last_asr_ms,
                        "mt_ms": self.translator.last_mt_ms,
                        "active_llm": self.translator.active_model,
                        "active_asr": self.asr.active_engine,
                        "offline_locked": cfg.offline_locked,
                        "last_error": self.translator.last_error,
                        "fallback_active": self.translator.fallback_active,
                    },
                )
            except asyncio.CancelledError:
                raise
            except Exception:
                pass
            await asyncio.sleep(2.0)


def create_app() -> FastAPI:
    state = AppState()

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        loop = asyncio.get_running_loop()
        state.events.bind_loop(loop)
        cfg = state.config_mgr.get()
        enforce_offline_env(cfg.offline_locked)
        state.asr.set_engine(cfg.asr_engine)
        state.telemetry_task = loop.create_task(state.telemetry_loop())
        try:
            yield
        finally:
            if state.telemetry_task:
                state.telemetry_task.cancel()
                try:
                    await state.telemetry_task
                except asyncio.CancelledError:
                    pass
            state.external_video.stop()
            await state.asr.stop()
            await state.translator.shutdown()

    app = FastAPI(title="LiveSub Local Backend", version="1.0.0", lifespan=lifespan)
    app.state.livesub = state

    # Strictly bound to loopback 127.0.0.1; allow browser autopilot.js / extension / Electron + PNA
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
        allow_private_network=True,
    )

    @app.middleware("http")
    async def add_pna_header(request, call_next):
        response = await call_next(request)
        response.headers["Access-Control-Allow-Private-Network"] = "true"
        return response

    @app.get("/api/health", response_model=HealthResponse)
    async def health() -> HealthResponse:
        cfg = state.config_mgr.get()
        vram_used, vram_total = get_vram_mb()
        return HealthResponse(
            status="ok",
            offline_locked=cfg.offline_locked,
            active_llm=state.translator.active_model,
            active_asr=state.asr.active_engine,
            autopilot_enabled=cfg.autopilot_enabled,
            vram_used_mb=vram_used,
            vram_total_mb=vram_total,
            last_error=state.translator.last_error,
            fallback_active=state.translator.fallback_active,
        )

    @app.get("/api/config", response_model=ConfigModel)
    async def get_config() -> ConfigModel:
        return state.config_mgr.get()

    @app.post("/api/config", response_model=ConfigModel)
    async def update_config(patch: dict[str, Any]) -> ConfigModel:
        return await state.apply_config_patch(patch)

    @app.post("/api/autopilot/toggle", response_model=ConfigModel)
    async def toggle_autopilot(req: AutopilotToggleRequest) -> ConfigModel:
        patch: dict[str, Any] = {"autopilot_enabled": req.enabled}
        if req.context_hint == "external_app":
            patch["external_overlay_mode"] = req.enabled
        updated = await state.apply_config_patch(patch)
        mode = state.refresh_active_mode()
        await state.events.broadcast(
            "autopilot_state", {"enabled": updated.autopilot_enabled, "active_mode": mode}
        )
        return updated

    @app.get("/api/audio/devices", response_model=AudioDevicesResponse)
    async def audio_devices() -> AudioDevicesResponse:
        return AudioDevicesResponse(devices=list_audio_devices())

    @app.get("/api/audio/latest", response_model=AudioLatestResponse)
    async def audio_latest() -> AudioLatestResponse:
        sub = state.asr.latest_subtitle
        if sub is not None and (time.time() - state.asr.latest_subtitle_ts) > 8.0:
            sub = None
        return AudioLatestResponse(
            running=state.asr.capture.is_running,
            asr_engine=state.asr.active_engine,
            last_error=state.asr.last_error,
            subtitle=sub,
        )

    @app.post("/api/audio/start", response_model=AudioStartResponse)
    async def audio_start(req: AudioStartRequest) -> AudioStartResponse:
        loop = asyncio.get_running_loop()
        try:
            dev_idx, engine = state.asr.start(
                loop=loop,
                device_index=req.device_index,
                asr_engine=req.asr_engine,
            )
        except RuntimeError as exc:
            state.asr.last_error = str(exc)[:200]
            raise HTTPException(status_code=503, detail=f"Không mở được thiết bị âm thanh WASAPI: {exc}") from exc
        except Exception as exc:
            state.asr.last_error = str(exc)[:200]
            raise HTTPException(status_code=500, detail=f"Lỗi khởi động ASR: {exc}") from exc
        if req.asr_engine:
            state.config_mgr.update({"asr_engine": req.asr_engine})
        state.active_mode = "video_audio"
        await state.events.broadcast(
            "autopilot_state",
            {"enabled": state.config_mgr.get().autopilot_enabled, "active_mode": "video_audio"},
        )
        return AudioStartResponse(status="started", device_index=dev_idx, asr_engine=engine)  # type: ignore[arg-type]

    @app.post("/api/audio/stop", response_model=SimpleStatusResponse)
    async def audio_stop(source: str | None = Query(default=None)) -> SimpleStatusResponse:
        if source == "browser" and state.external_video.is_running:
            return SimpleStatusResponse(status="kept_for_external")
        await state.asr.stop()
        mode = state.refresh_active_mode()
        await state.events.broadcast(
            "autopilot_state",
            {"enabled": state.config_mgr.get().autopilot_enabled, "active_mode": mode},
        )
        return SimpleStatusResponse(status="stopped")

    @app.post("/api/video/ocr", response_model=VideoOcrResponse)
    async def video_ocr(req: VideoOcrRequest) -> VideoOcrResponse:
        t0 = time.perf_counter()
        cfg = state.config_mgr.get()
        bgr = decode_base64_image(req.image_base64)
        src_hint = req.source_lang if req.source_lang != "auto" else cfg.source_lang
        subtitle_only = req.subtitle_only and req.video_id != "quick-snip"
        if req.crop_y_range and len(req.crop_y_range) == 2:
            crop_range = (float(req.crop_y_range[0]), float(req.crop_y_range[1]))
            blocks, ocr_ms = await asyncio.to_thread(
                state.ocr.recognize_blocks, bgr, subtitle_only, crop_range, src_hint
            )
        elif not subtitle_only:
            blocks, ocr_ms = await asyncio.to_thread(
                state.ocr.recognize_blocks, bgr, False, None, src_hint
            )
        else:
            blocks, ocr_ms = await asyncio.to_thread(state.ocr.recognize_blocks, bgr)
        joined = " ".join(b["original"] for b in blocks).strip()
        detected_lang = detect_language(joined, src_hint)

        if state.video_gate.is_duplicate_text(req.video_id, joined):
            total_ms = int(round((time.perf_counter() - t0) * 1000))
            return VideoOcrResponse(
                frame_id=req.frame_id,
                changed=False,
                source_lang=detected_lang,
                blocks=state.video_gate.get_cached_blocks(req.video_id),  # type: ignore[arg-type]
                latency_ms={"ocr": ocr_ms, "translate": 0, "total": total_ms},  # type: ignore[arg-type]
            )

        translate_ms = 0
        if req.translate and blocks:
            originals = [b["original"] for b in blocks]
            trs, langs, translate_ms = await state.translator.translate_batch(
                originals,
                model_id=cfg.translation_model,
                source_lang=src_hint,
                target_lang=cfg.target_lang,
                tamkun_style=cfg.tamkun_style,
                is_manga=False,
                uncensored_slang=cfg.uncensored_slang_mode,
                update_context=False,
                use_context=False,
                priority=0,
            )
            for b, tr in zip(blocks, trs):
                b["translated"] = tr
                b["hashtags_orig"] = extract_hashtags(b["original"])
            if langs:
                detected_lang = langs[0]
            state.history.add(
                mode="video_ocr",
                source_lang=detected_lang,
                original=joined,
                translated=" ".join(trs).strip(),
            )
        else:
            for b in blocks:
                b["hashtags_orig"] = extract_hashtags(b["original"])

        state.video_gate.update_cache(req.video_id, joined, blocks)
        total_ms = int(round((time.perf_counter() - t0) * 1000))
        state.active_mode = "video_ocr"
        await state.events.broadcast(
            "subtitle_video_ocr",
            {
                "video_rect": None,
                "blocks": blocks,
                "latency_ms": {"ocr": ocr_ms, "translate": translate_ms},
            },
        )
        return VideoOcrResponse(
            frame_id=req.frame_id,
            changed=True,
            source_lang=detected_lang,
            blocks=blocks,  # type: ignore[arg-type]
            latency_ms={"ocr": ocr_ms, "translate": translate_ms, "total": total_ms},  # type: ignore[arg-type]
        )

    @app.post("/api/video/external/start", response_model=ExternalVideoStartResponse)
    async def external_video_start(req: ExternalVideoStartRequest) -> ExternalVideoStartResponse:
        loop = asyncio.get_running_loop()
        state.external_video.start(
            loop=loop,
            auto_motion_detect=req.auto_motion_detect,
            roi=req.roi,
            enable_ocr=req.enable_ocr,
            scale_factor=req.scale_factor,
        )
        if req.enable_audio:
            try:
                state.asr.start(loop=loop, device_index=None, asr_engine=None)
            except Exception:
                pass
        state.config_mgr.update({"external_overlay_mode": True, "manual_roi": req.roi})
        state.active_mode = "external_overlay"
        await state.events.broadcast(
            "autopilot_state",
            {"enabled": state.config_mgr.get().autopilot_enabled, "active_mode": "external_overlay"},
        )
        return ExternalVideoStartResponse(
            status="started",
            auto_motion_detect=req.auto_motion_detect,
            roi=req.roi,
        )

    @app.post("/api/video/external/stop", response_model=SimpleStatusResponse)
    async def external_video_stop() -> SimpleStatusResponse:
        state.external_video.stop()
        state.config_mgr.update({"external_overlay_mode": False})
        mode = state.refresh_active_mode()
        await state.events.broadcast(
            "autopilot_state",
            {"enabled": state.config_mgr.get().autopilot_enabled, "active_mode": mode},
        )
        return SimpleStatusResponse(status="stopped")

    @app.post("/api/manga/translate", response_model=MangaTranslateResponse)
    async def manga_translate(req: MangaTranslateRequest) -> MangaTranslateResponse:
        cfg = state.config_mgr.get()
        src_hint = req.source_lang if req.source_lang != "auto" else cfg.source_lang
        style = req.tamkun_style or cfg.tamkun_style
        state.active_mode = "manga"
        result = await state.manga.process_page(
            image_base64=req.image_base64,
            page_id=req.page_id,
            source_lang=src_hint,
            model_id=cfg.manga_translation_model,
            tamkun_style=style,
            inpaint_mode=cfg.inpaint_mode,
            slice_webtoon=req.slice_webtoon,
            uncensored_slang=cfg.uncensored_slang_mode,
        )
        if result["bubbles"]:
            joined_src = " | ".join(b["original"] for b in result["bubbles"])
            joined_tr = " | ".join(b["translated"] for b in result["bubbles"])
            state.history.add(
                mode="manga",
                source_lang=detect_language(joined_src, src_hint),
                original=joined_src,
                translated=joined_tr,
            )
        return MangaTranslateResponse.model_validate(result)

    @app.post("/api/web/translate_batch", response_model=WebTranslateBatchResponse)
    async def web_translate_batch(req: WebTranslateBatchRequest) -> WebTranslateBatchResponse:
        cfg = state.config_mgr.get()
        src_hint = req.source_lang if req.source_lang != "auto" else cfg.source_lang
        style = req.tamkun_style or cfg.tamkun_style
        texts = [item.text for item in req.items]
        translations, langs, latency_ms = await state.translator.translate_batch(
            texts,
            model_id=cfg.translation_model,
            source_lang=src_hint,
            target_lang=cfg.target_lang,
            tamkun_style=style,
            is_manga=False,
            uncensored_slang=cfg.uncensored_slang_mode,
            update_context=False,
            use_context=False,
            priority=1,
        )
        out_items = [
            {
                "id": item.id,
                "original": item.text,
                "translated": tr,
                "detected_lang": lang,
                "hashtags_orig": extract_hashtags(item.text),
            }
            for item, tr, lang in zip(req.items, translations, langs)
        ]
        return WebTranslateBatchResponse(items=out_items, latency_ms=latency_ms)  # type: ignore[arg-type]

    @app.post("/api/translate/reverse", response_model=ReverseTranslateResponse)
    async def translate_reverse(req: ReverseTranslateRequest) -> ReverseTranslateResponse:
        cfg = state.config_mgr.get()
        tgt_req = req.target_lang if req.target_lang != "auto" else cfg.reverse_target_lang
        model_id = cfg.reverse_model
        primary, variants, resolved_tgt, latency_ms = await state.translator.translate_reverse(
            text=req.text,
            model_id=model_id,
            source_lang=req.source_lang,
            target_lang=tgt_req,
            mode=req.mode,
            include_variants=req.include_variants,
            uncensored_slang=cfg.uncensored_slang_mode,
            page_context=req.page_context,
        )
        bilingual_text = f"{req.text.strip()}\n{primary}" if primary else req.text.strip()
        return ReverseTranslateResponse(
            original=req.text,
            target_lang=resolved_tgt,
            mode=req.mode,
            primary=primary,
            bilingual_text=bilingual_text,
            variants=variants,  # type: ignore[arg-type]
            model_used=state.translator.last_model_used if state.translator.fallback_active else model_id,
            latency_ms=latency_ms,
        )

    @app.get("/api/glossary", response_model=GlossaryModel)
    async def get_glossary() -> GlossaryModel:
        return state.glossary.get()

    @app.post("/api/glossary", response_model=GlossaryModel)
    async def save_glossary(model: GlossaryModel) -> GlossaryModel:
        return state.glossary.save(model)

    @app.delete("/api/glossary/{profile_id}", response_model=GlossaryModel)
    async def delete_glossary(profile_id: str) -> GlossaryModel:
        return state.glossary.delete_profile(profile_id)

    @app.post("/api/context/clear", response_model=SimpleStatusResponse)
    async def clear_context() -> SimpleStatusResponse:
        state.context.clear()
        state.video_gate.reset()
        return SimpleStatusResponse(status="cleared")

    @app.get("/api/history", response_model=HistoryResponse)
    async def get_history() -> HistoryResponse:
        return HistoryResponse(entries=state.history.list())

    @app.get("/api/history/export")
    async def export_history(format: Literal["srt", "txt"] = Query(default="srt")) -> PlainTextResponse:
        content = state.history.export(format)
        filename = f"livesub_export.{format}"
        return PlainTextResponse(
            content=content,
            media_type="text/plain; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )

    @app.get("/api/models/status", response_model=ModelsStatusResponse)
    async def models_status() -> ModelsStatusResponse:
        cfg = state.config_mgr.get()
        return ModelsStatusResponse(
            offline_locked=cfg.offline_locked,
            models_dir=str(MODELS_DIR),
            models=state.models.get_statuses(),
        )

    @app.post("/api/models/download", response_model=ModelsDownloadResponse)
    async def models_download(req: ModelsDownloadRequest) -> ModelsDownloadResponse:
        queued = state.models.queue_download(req.model_ids or None)
        return ModelsDownloadResponse(status="queued", model_ids=queued)

    @app.websocket("/ws")
    async def websocket_endpoint(ws: WebSocket) -> None:
        await state.events.connect(ws)
        try:
            cfg = state.config_mgr.get()
            await state.events.send_personal(
                ws,
                "autopilot_state",
                {"enabled": cfg.autopilot_enabled, "active_mode": state.refresh_active_mode()},
            )
            while True:
                msg = await ws.receive_json()
                mtype = msg.get("type")
                if mtype == "ping":
                    await state.events.send_personal(ws, "pong", {})
                elif mtype == "config_patch":
                    patch = msg.get("payload") or {}
                    if isinstance(patch, dict):
                        await state.apply_config_patch(patch)
        except WebSocketDisconnect:
            pass
        except Exception:
            pass
        finally:
            await state.events.disconnect(ws)

    return app


app = create_app()
