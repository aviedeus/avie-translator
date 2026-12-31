"""End-to-end offline benchmark measuring OCR, ASR, MT, Manga, and VRAM on RTX 4060 Ti."""

from __future__ import annotations

import asyncio
import json
import os
import time
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"

import cv2
import numpy as np

from app.asr.engines import SenseVoiceEngine, WhisperTurboEngine
from app.manga.detector import ComicTextDetector
from app.manga.inpainter import SmartHybridInpainter
from app.manga.pipeline import MangaPipeline
from app.ocr.image_utils import encode_image_base64
from app.ocr.rapid_engine import RapidOcrEngine
from app.pipeline.telemetry import get_vram_mb
from app.translate.context import DialogueContext, GlossaryManager
from app.translate.router import TranslationRouter


def _make_subtitle_image() -> np.ndarray:
    img = np.full((720, 1280, 3), (24, 28, 36), dtype=np.uint8)
    cv2.rectangle(img, (220, 610), (1060, 680), (10, 10, 14), -1)
    cv2.putText(
        img,
        "Hello everyone, welcome back to our live stream!",
        (240, 656),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.95,
        (255, 255, 255),
        2,
        cv2.LINE_AA,
    )
    return img


def _make_manga_page() -> np.ndarray:
    page = np.full((1200, 840, 3), (210, 210, 215), dtype=np.uint8)
    # Draw panel borders
    cv2.rectangle(page, (30, 30), (810, 560), (20, 20, 20), 4)
    cv2.rectangle(page, (30, 590), (810, 1160), (20, 20, 20), 4)
    # Solid white bubble
    cv2.ellipse(page, (620, 180), (140, 95), 0, 0, 360, (255, 255, 255), -1)
    cv2.ellipse(page, (620, 180), (140, 95), 0, 0, 360, (15, 15, 15), 3)
    cv2.putText(page, "WAIT FOR ME!", (515, 190), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (15, 15, 15), 3)
    # Textured/gradient region for LaMa test
    for y in range(650, 900):
        c = int(80 + (y - 650) * 0.5)
        page[y, 120:540] = (c, (c + 40) % 255, (255 - c) % 255)
    cv2.putText(page, "BOOM!!", (180, 800), cv2.FONT_HERSHEY_SIMPLEX, 2.2, (255, 255, 255), 6)
    return page


async def run() -> None:
    report: dict[str, object] = {}
    vram_base, vram_total = get_vram_mb()
    report["vram_baseline_mb"] = vram_base
    report["vram_total_mb"] = vram_total
    print(f"[bench] GPU baseline VRAM: {vram_base} / {vram_total} MB", flush=True)

    # 1. RapidOCR (PP-OCRv5 CPU)
    ocr = RapidOcrEngine()
    sub_img = _make_subtitle_image()
    # Warmup
    ocr.recognize_blocks(sub_img)
    blocks, ocr_ms = ocr.recognize_blocks(sub_img)
    report["ocr_ppocrv5"] = {"ms": ocr_ms, "detected": [b["original"] for b in blocks]}
    print(f"[bench] OCR PP-OCRv5 CPU: {ocr_ms} ms | {report['ocr_ppocrv5']['detected']}", flush=True)

    # 2. SenseVoiceSmall INT8 (CPU, 0 VRAM)
    sv = SenseVoiceEngine()
    # Use real test wav bundled with SenseVoice when available
    test_wav = Path("v:/game/translator/models/asr/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09/test_wavs/ja.wav")
    if test_wav.exists():
        import wave
        with wave.open(str(test_wav), "rb") as wf:
            raw_pcm = np.frombuffer(wf.readframes(wf.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
            if wf.getnchannels() > 1:
                raw_pcm = raw_pcm.reshape(-1, wf.getnchannels()).mean(axis=1)
            audio = raw_pcm
    else:
        t = np.linspace(0, 2.0, 32000, endpoint=False)
        audio = (0.1 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)
    try:
        _, _, sv_ms_warm = sv.transcribe(audio, 16000)
        sv_txt, sv_lang, sv_ms = sv.transcribe(audio, 16000)
        vram_sv, _ = get_vram_mb()
        report["asr_sensevoice_cpu"] = {"ms": sv_ms, "vram_delta_mb": max(0, vram_sv - vram_base), "lang": sv_lang, "text": sv_txt}
        print(f"[bench] SenseVoice CPU: {sv_ms} ms | VRAM delta: {vram_sv - vram_base} MB | [{sv_lang}] {sv_txt}", flush=True)
    except Exception as exc:
        report["asr_sensevoice_cpu"] = {"error": str(exc)}
        print(f"[bench] SenseVoice ERR: {exc}", flush=True)

    # 3. Faster-Whisper large-v3-turbo (CUDA int8_float16)
    try:
        wt = WhisperTurboEngine()
        wt.transcribe(audio, 16000)
        wt_txt, wt_lang, wt_ms = wt.transcribe(audio, 16000)
        vram_wt, _ = get_vram_mb()
        report["asr_whisper_turbo_cuda"] = {"ms": wt_ms, "vram_used_mb": vram_wt, "vram_delta_mb": max(0, vram_wt - vram_base), "lang": wt_lang, "text": wt_txt}
        print(f"[bench] Whisper large-v3-turbo CUDA: {wt_ms} ms | VRAM: {vram_wt} MB (delta {vram_wt - vram_base} MB) | [{wt_lang}] {wt_txt}", flush=True)
        wt.unload()
    except Exception as exc:
        report["asr_whisper_turbo_cuda"] = {"error": str(exc)}
        print(f"[bench] Whisper ERR: {exc}", flush=True)

    # 4. Translation presets
    glossary = GlossaryManager()
    ctx = DialogueContext()
    router = TranslationRouter(glossary, ctx)
    mt_results: dict[str, object] = {}

    for model_id, sample, lang, is_manga in [
        ("nllb-600m", "Hello everyone, welcome back to our stream!", "en", False),
        ("hy-mt-1.8b", "师兄，今天的修炼准备好了吗？", "zh", False),
        ("hy-mt-7b", "师兄，今天的修炼准备好了吗？", "zh", False),
        ("qwen3-8b", "お前はもう死んでいる。", "ja", True),
    ]:
        try:
            v0, _ = get_vram_mb()
            await router.prepare_model(model_id)
            tr1, _, ms1 = await router.translate_one(sample, model_id=model_id, source_lang=lang, is_manga=is_manga, update_context=False)
            tr2, _, ms2 = await router.translate_one(sample, model_id=model_id, source_lang=lang, is_manga=is_manga, update_context=False)
            v1, _ = get_vram_mb()
            mt_results[model_id] = {
                "ms_warm": ms2,
                "ms_first": ms1,
                "vram_used_mb": v1,
                "vram_delta_mb": max(0, v1 - vram_base),
                "output": tr2,
            }
            print(f"[bench] MT {model_id}: {ms2} ms | VRAM: {v1} MB (delta {v1 - vram_base} MB) | -> {tr2}", flush=True)
        except Exception as exc:
            mt_results[model_id] = {"error": str(exc)}
            print(f"[bench] MT {model_id} ERR: {exc}", flush=True)
        finally:
            await router.llama.stop()
            router.nllb.unload()
            await asyncio.sleep(0.5)

    report["mt"] = mt_results

    # 5. Manga Pipeline (detect + OCR + smart_hybrid inpaint + MT)
    try:
        detector = ComicTextDetector()
        inpainter = SmartHybridInpainter()
        manga = MangaPipeline(detector, inpainter, ocr, router)
        page_b64, _ = encode_image_base64(_make_manga_page(), "png")
        res = await manga.process_page(
            image_base64=page_b64,
            page_id="bench-p1",
            source_lang="en",
            model_id="nllb-600m",
            tamkun_style="auto",
            inpaint_mode="smart_hybrid",
            slice_webtoon=True,
        )
        report["manga_smart_hybrid"] = {
            "latency_ms": res["latency_ms"],
            "bubbles": len(res["bubbles"]),
            "methods": [b["inpaint_method"] for b in res["bubbles"]],
        }
        print(f"[bench] Manga smart_hybrid: {res['latency_ms']} | bubbles={len(res['bubbles'])} methods={report['manga_smart_hybrid']['methods']}", flush=True)
    except Exception as exc:
        report["manga_smart_hybrid"] = {"error": str(exc)}
        print(f"[bench] Manga ERR: {exc}", flush=True)
    finally:
        await router.shutdown()

    out_path = Path("v:/game/translator/backend/tests/benchmark_report.json")
    out_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"[bench] Saved report to {out_path}", flush=True)


if __name__ == "__main__":
    asyncio.run(run())
