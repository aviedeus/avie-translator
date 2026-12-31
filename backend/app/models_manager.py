"""Model catalog, local status checks, and resumable downloader."""

from __future__ import annotations

import argparse
import os
import shutil
import sys
import tarfile
import threading
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

import httpx

from .config import (
    ASR_MODELS_DIR,
    GGUF_DIR,
    LLAMA_SERVER_DIR,
    LLAMA_SERVER_EXE,
    MANGA_MODELS_DIR,
    MODELS_DIR,
    NLLB_DIR,
    RAPIDOCR_DIR,
    WHISPER_DIR,
)
from .schemas import ModelCategory, ModelInfo, ModelStatus

ProgressCallback = Callable[[str, int, int, float, str, str | None], None]


@dataclass(frozen=True)
class ModelSpec:
    id: str
    name: str
    category: ModelCategory
    size_mb: int
    check_path: Path
    files: list[tuple[str, Path]] = field(default_factory=list)  # (url, dest_path)
    archives: list[tuple[str, Path, str]] = field(default_factory=list)  # (url, dest_dir, kind)


LLAMA_TAG = "b13815"
LLAMA_BASE = f"https://github.com/ggml-org/llama.cpp/releases/download/{LLAMA_TAG}"
SHERPA_BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models"
SENSEVOICE_DIR_NAME = "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09"
NLLB_HF = "https://huggingface.co/JustFrederik/nllb-200-distilled-600M-ct2-int8/resolve/main"
WHISPER_HF = "https://huggingface.co/mobiuslabsgmbh/faster-whisper-large-v3-turbo/resolve/main"
RAPIDOCR_V5_BASE = "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5"

MODEL_CATALOG: list[ModelSpec] = [
    ModelSpec(
        id="llama-server",
        name=f"llama-server.exe CUDA 12.4 ({LLAMA_TAG})",
        category="runtime",
        size_mb=748,
        check_path=LLAMA_SERVER_EXE,
        archives=[
            (f"{LLAMA_BASE}/llama-{LLAMA_TAG}-bin-win-cuda-12.4-x64.zip", LLAMA_SERVER_DIR, "zip"),
            (f"{LLAMA_BASE}/cudart-llama-bin-win-cuda-12.4-x64.zip", LLAMA_SERVER_DIR, "zip"),
        ],
    ),
    ModelSpec(
        id="hy-mt-1.8b",
        name="HY-MT1.5-1.8B (Q8_0)",
        category="translation",
        size_mb=1820,
        check_path=GGUF_DIR / "HY-MT1.5-1.8B-Q8_0.gguf",
        files=[
            (
                "https://huggingface.co/tencent/HY-MT1.5-1.8B-GGUF/resolve/main/HY-MT1.5-1.8B-Q8_0.gguf",
                GGUF_DIR / "HY-MT1.5-1.8B-Q8_0.gguf",
            )
        ],
    ),
    ModelSpec(
        id="hy-mt-7b",
        name="HY-MT1.5-7B (Q4_K_M)",
        category="translation",
        size_mb=4410,
        check_path=GGUF_DIR / "HY-MT1.5-7B-Q4_K_M.gguf",
        files=[
            (
                "https://huggingface.co/tencent/HY-MT1.5-7B-GGUF/resolve/main/HY-MT1.5-7B-Q4_K_M.gguf",
                GGUF_DIR / "HY-MT1.5-7B-Q4_K_M.gguf",
            )
        ],
    ),
    ModelSpec(
        id="qwen3-8b",
        name="Qwen3-8B (Q4_K_M)",
        category="translation",
        size_mb=4795,
        check_path=GGUF_DIR / "Qwen3-8B-Q4_K_M.gguf",
        files=[
            (
                "https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf",
                GGUF_DIR / "Qwen3-8B-Q4_K_M.gguf",
            )
        ],
    ),
    ModelSpec(
        id="qwen3-8b-abliterated",
        name="Qwen3-8B Abliterated Uncensored (Q4_K_M)",
        category="translation",
        size_mb=4795,
        check_path=GGUF_DIR / "mlabonne_Qwen3-8B-abliterated-Q4_K_M.gguf",
        files=[
            (
                "https://huggingface.co/bartowski/mlabonne_Qwen3-8B-abliterated-GGUF/resolve/main/mlabonne_Qwen3-8B-abliterated-Q4_K_M.gguf",
                GGUF_DIR / "mlabonne_Qwen3-8B-abliterated-Q4_K_M.gguf",
            )
        ],
    ),
    ModelSpec(
        id="nllb-600m",
        name="NLLB-200-distilled-600M (CT2 INT8)",
        category="translation",
        size_mb=618,
        check_path=NLLB_DIR / "model.bin",
        files=[
            (f"{NLLB_HF}/{fname}", NLLB_DIR / fname)
            for fname in [
                "config.json",
                "model.bin",
                "sentencepiece.bpe.model",
                "shared_vocabulary.txt",
                "special_tokens_map.json",
                "tokenizer.json",
                "tokenizer_config.json",
            ]
        ],
    ),
    ModelSpec(
        id="comic-text-detector",
        name="Comic Text Detector (ONNX)",
        category="manga",
        size_mb=90,
        check_path=MANGA_MODELS_DIR / "comic-text-detector.onnx",
        files=[
            (
                "https://huggingface.co/mayocream/comic-text-detector-onnx/resolve/main/comic-text-detector.onnx",
                MANGA_MODELS_DIR / "comic-text-detector.onnx",
            )
        ],
    ),
    ModelSpec(
        id="lama-inpaint",
        name="LaMa Inpainting (FP32 ONNX)",
        category="manga",
        size_mb=198,
        check_path=MANGA_MODELS_DIR / "lama_fp32.onnx",
        files=[
            (
                "https://huggingface.co/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx",
                MANGA_MODELS_DIR / "lama_fp32.onnx",
            )
        ],
    ),
    ModelSpec(
        id="rapidocr-ppocrv5",
        name="RapidOCR PP-OCRv5 Mobile (ONNX)",
        category="ocr",
        size_mb=24,
        check_path=RAPIDOCR_DIR / "ch_PP-OCRv5_rec_mobile.onnx",
        files=[
            (
                f"{RAPIDOCR_V5_BASE}/det/ch_PP-OCRv5_det_mobile.onnx",
                RAPIDOCR_DIR / "ch_PP-OCRv5_det_mobile.onnx",
            ),
            (
                f"{RAPIDOCR_V5_BASE}/rec/ch_PP-OCRv5_rec_mobile.onnx",
                RAPIDOCR_DIR / "ch_PP-OCRv5_rec_mobile.onnx",
            ),
            (
                f"{RAPIDOCR_V5_BASE}/cls/ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx",
                RAPIDOCR_DIR / "ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx",
            ),
        ],
    ),
    ModelSpec(
        id="silero-vad",
        name="Silero VAD (ONNX)",
        category="asr",
        size_mb=1,
        check_path=ASR_MODELS_DIR / "silero_vad.onnx",
        files=[(f"{SHERPA_BASE}/silero_vad.onnx", ASR_MODELS_DIR / "silero_vad.onnx")],
    ),
    ModelSpec(
        id="sensevoice",
        name="SenseVoiceSmall INT8 (sherpa-onnx)",
        category="asr",
        size_mb=158,
        check_path=ASR_MODELS_DIR / SENSEVOICE_DIR_NAME / "model.int8.onnx",
        archives=[
            (
                f"{SHERPA_BASE}/{SENSEVOICE_DIR_NAME}.tar.bz2",
                ASR_MODELS_DIR,
                "tar.bz2",
            )
        ],
    ),
    ModelSpec(
        id="whisper-turbo",
        name="Faster-Whisper large-v3-turbo (CT2)",
        category="asr",
        size_mb=1547,
        check_path=WHISPER_DIR / "model.bin",
        files=[
            (f"{WHISPER_HF}/{fname}", WHISPER_DIR / fname)
            for fname in [
                "config.json",
                "model.bin",
                "preprocessor_config.json",
                "tokenizer.json",
                "vocabulary.json",
            ]
        ],
    ),
]

CATALOG_BY_ID: dict[str, ModelSpec] = {m.id: m for m in MODEL_CATALOG}


def _stream_download(
    client: httpx.Client,
    url: str,
    dest: Path,
    progress_cb: Callable[[int, int], None] | None = None,
) -> int:
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")
    existing = part.stat().st_size if part.exists() else 0

    headers = {"User-Agent": "LiveSub-Local/1.0"}
    if existing > 0:
        headers["Range"] = f"bytes={existing}-"

    with client.stream("GET", url, headers=headers, follow_redirects=True) as resp:
        if resp.status_code == 416:
            # Already complete
            if part.exists():
                part.replace(dest)
            return dest.stat().st_size
        resp.raise_for_status()
        if resp.status_code == 200 and existing > 0:
            # Server ignored Range header; restart
            existing = 0
        total_hdr = resp.headers.get("Content-Length")
        total = (int(total_hdr) + existing) if total_hdr and total_hdr.isdigit() else 0
        mode = "ab" if (resp.status_code == 206 and existing > 0) else "wb"
        written = existing
        with open(part, mode) as fh:
            for chunk in resp.iter_bytes(chunk_size=1024 * 1024):
                if chunk:
                    fh.write(chunk)
                    written += len(chunk)
                    if progress_cb:
                        progress_cb(written, total)
    part.replace(dest)
    return written


def _extract_archive(archive_path: Path, dest_dir: Path, kind: str) -> None:
    dest_dir.mkdir(parents=True, exist_ok=True)
    if kind == "zip":
        with zipfile.ZipFile(archive_path, "r") as zf:
            zf.extractall(dest_dir)
    elif kind == "tar.bz2":
        with tarfile.open(archive_path, "r:bz2") as tf:
            tf.extractall(dest_dir)
    else:
        raise ValueError(f"Unsupported archive kind: {kind}")


class ModelsManager:
    """Tracks model availability and executes queued downloads."""

    def __init__(self, progress_cb: ProgressCallback | None = None) -> None:
        self._lock = threading.RLock()
        self._states: dict[str, ModelStatus] = {}
        self._progress_cb = progress_cb
        self._downloading = False

    def set_progress_callback(self, cb: ProgressCallback) -> None:
        self._progress_cb = cb

    def _emit(
        self,
        model_id: str,
        downloaded: int,
        total: int,
        status: str,
        error: str | None = None,
    ) -> None:
        pct = round((downloaded / total) * 100.0, 2) if total > 0 else (100.0 if status == "done" else 0.0)
        if self._progress_cb:
            self._progress_cb(model_id, downloaded, total, pct, status, error)

    def get_statuses(self) -> list[ModelInfo]:
        out: list[ModelInfo] = []
        with self._lock:
            for spec in MODEL_CATALOG:
                downloaded = spec.check_path.exists() and spec.check_path.stat().st_size > 0
                state = self._states.get(spec.id)
                if state in ("downloading", "error"):
                    status: ModelStatus = state
                else:
                    status = "ready" if downloaded else "missing"
                actual_size_mb = spec.size_mb
                if downloaded:
                    if spec.id in ("llama-server", "nllb-600m", "whisper-turbo", "rapidocr-ppocrv5"):
                        folder = spec.check_path.parent
                        actual_size_mb = max(
                            1,
                            round(sum(f.stat().st_size for f in folder.rglob("*") if f.is_file()) / (1024 * 1024)),
                        )
                    elif spec.id == "sensevoice":
                        folder = spec.check_path.parent
                        actual_size_mb = max(
                            1,
                            round(sum(f.stat().st_size for f in folder.rglob("*") if f.is_file()) / (1024 * 1024)),
                        )
                    else:
                        actual_size_mb = max(1, round(spec.check_path.stat().st_size / (1024 * 1024)))
                out.append(
                    ModelInfo(
                        id=spec.id,
                        name=spec.name,
                        category=spec.category,
                        size_mb=actual_size_mb,
                        downloaded=downloaded,
                        path=str(spec.check_path),
                        status=status,
                    )
                )
        return out

    def missing_ids(self) -> list[str]:
        return [m.id for m in self.get_statuses() if not m.downloaded]

    def download_sync(self, model_ids: list[str] | None = None, force: bool = False) -> dict[str, str]:
        ids = model_ids if model_ids else self.missing_ids()
        results: dict[str, str] = {}
        tmp_dir = MODELS_DIR / "_downloads"
        tmp_dir.mkdir(parents=True, exist_ok=True)

        # Downloads require network access even if backend defaults offline_locked=True
        prev_hf = os.environ.pop("HF_HUB_OFFLINE", None)
        prev_tr = os.environ.pop("TRANSFORMERS_OFFLINE", None)
        try:
            timeout = httpx.Timeout(connect=30.0, read=120.0, write=60.0, pool=30.0)
            with httpx.Client(timeout=timeout, follow_redirects=True) as client:
                for mid in ids:
                    spec = CATALOG_BY_ID.get(mid)
                    if not spec:
                        results[mid] = "unknown"
                        continue
                    if not force and spec.check_path.exists() and spec.check_path.stat().st_size > 0:
                        results[mid] = "already_ready"
                        self._emit(mid, spec.size_mb * 1024 * 1024, spec.size_mb * 1024 * 1024, "done", None)
                        continue
                    with self._lock:
                        self._states[mid] = "downloading"
                    est_total = spec.size_mb * 1024 * 1024
                    try:
                        # Handle direct files
                        total_done = 0
                        last_report = 0
                        for url, dest in spec.files:
                            if not force and dest.exists() and dest.stat().st_size > 0:
                                total_done += dest.stat().st_size
                                continue

                            def _cb(cur: int, tot: int, base: int = total_done) -> None:
                                nonlocal last_report
                                agg = base + cur
                                if agg - last_report >= 4 * 1024 * 1024:
                                    last_report = agg
                                    self._emit(mid, agg, max(est_total, base + tot, agg), "downloading", None)

                            total_done += _stream_download(client, url, dest, _cb)

                        # Handle archives
                        for url, dest_dir, kind in spec.archives:
                            fname = url.rsplit("/", 1)[-1]
                            arch_path = tmp_dir / fname

                            def _cb_arch(cur: int, tot: int, base: int = total_done) -> None:
                                nonlocal last_report
                                agg = base + cur
                                if agg - last_report >= 4 * 1024 * 1024:
                                    last_report = agg
                                    self._emit(mid, agg, max(est_total, base + tot, agg), "downloading", None)

                            total_done += _stream_download(client, url, arch_path, _cb_arch)
                            _extract_archive(arch_path, dest_dir, kind)
                            try:
                                arch_path.unlink()
                            except OSError:
                                pass

                        # Special fix: if llama zip nested inside a subfolder, flatten exe + dlls
                        if spec.id == "llama-server" and not LLAMA_SERVER_EXE.exists():
                            found = list(LLAMA_SERVER_DIR.rglob("llama-server.exe"))
                            if found:
                                src_dir = found[0].parent
                                for item in src_dir.iterdir():
                                    target = LLAMA_SERVER_DIR / item.name
                                    if target.exists():
                                        if target.is_dir():
                                            shutil.rmtree(target)
                                        else:
                                            target.unlink()
                                    shutil.move(str(item), str(target))

                        with self._lock:
                            self._states[mid] = "ready"
                        self._emit(mid, max(total_done, est_total), max(total_done, est_total), "done", None)
                        results[mid] = "downloaded"
                        print(f"[models] READY: {mid} -> {spec.check_path}", flush=True)
                    except Exception as exc:
                        with self._lock:
                            self._states[mid] = "error"
                        self._emit(mid, 0, est_total, "error", str(exc))
                        results[mid] = f"error: {exc}"
                        print(f"[models] ERROR: {mid}: {exc}", flush=True)
        finally:
            if prev_hf is not None:
                os.environ["HF_HUB_OFFLINE"] = prev_hf
            if prev_tr is not None:
                os.environ["TRANSFORMERS_OFFLINE"] = prev_tr
            try:
                if tmp_dir.exists() and not any(tmp_dir.iterdir()):
                    tmp_dir.rmdir()
            except OSError:
                pass
        return results

    def queue_download(self, model_ids: list[str] | None = None) -> list[str]:
        ids = model_ids if model_ids else self.missing_ids()
        if not ids:
            return []
        t = threading.Thread(target=self.download_sync, args=(ids,), daemon=True)
        t.start()
        return ids


def _cli() -> None:
    parser = argparse.ArgumentParser(description="LiveSub Local Model Manager")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("status")
    dl = sub.add_parser("download")
    dl.add_argument("ids", nargs="*", help="Model IDs to download (default: all missing)")
    dl.add_argument("--force", action="store_true")
    args = parser.parse_args()

    mgr = ModelsManager()
    if args.cmd == "status":
        for info in mgr.get_statuses():
            print(f"{info.id:22s} {info.status:10s} {info.size_mb:6d} MB  {info.path}")
    elif args.cmd == "download":
        res = mgr.download_sync(args.ids or None, force=args.force)
        failed = {k: v for k, v in res.items() if v.startswith("error:") or v == "unknown"}
        for k, v in res.items():
            print(f"{k:22s} -> {v}")
        if failed:
            sys.exit(1)


if __name__ == "__main__":
    _cli()
