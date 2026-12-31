"""Core application paths, config persistence, and offline enforcement."""

from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from typing import Any

from .schemas import ConfigModel

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BACKEND_DIR.parent
MODELS_DIR = PROJECT_ROOT / "models"
CONFIG_PATH = BACKEND_DIR / "config_state.json"
GLOSSARY_PATH = BACKEND_DIR / "glossary.json"

LLAMA_SERVER_HOST = "127.0.0.1"
LLAMA_SERVER_PORT = 18766
LLAMA_SERVER_DIR = MODELS_DIR / "bin" / "llama-server"
LLAMA_SERVER_EXE = LLAMA_SERVER_DIR / "llama-server.exe"

GGUF_DIR = MODELS_DIR / "gguf"
NLLB_DIR = MODELS_DIR / "nllb-200-600m-ct2"
MANGA_MODELS_DIR = MODELS_DIR / "manga"
RAPIDOCR_DIR = MODELS_DIR / "rapidocr"
ASR_MODELS_DIR = MODELS_DIR / "asr"
WHISPER_DIR = MODELS_DIR / "whisper-large-v3-turbo"

GGUF_FILES = {
    "hy-mt-1.8b": GGUF_DIR / "HY-MT1.5-1.8B-Q8_0.gguf",
    "hy-mt-7b": GGUF_DIR / "HY-MT1.5-7B-Q4_K_M.gguf",
    "qwen3-8b": GGUF_DIR / "Qwen3-8B-Q4_K_M.gguf",
    "qwen3-8b-abliterated": GGUF_DIR / "mlabonne_Qwen3-8B-abliterated-Q4_K_M.gguf",
}

VIDEO_PRESET_DEFAULTS: dict[str, dict[str, Any]] = {
    "livestream_fast": {"translation_model": "hy-mt-1.8b", "asr_engine": "sensevoice"},
    "cinema_pro": {"translation_model": "hy-mt-7b", "asr_engine": "whisper-turbo"},
    "ultra_light": {"translation_model": "nllb-600m", "asr_engine": "sensevoice"},
}

MANGA_PRESET_DEFAULTS: dict[str, dict[str, Any]] = {
    "tamkun_pro": {"manga_translation_model": "qwen3-8b-abliterated"},
    "precision_7b": {"manga_translation_model": "hy-mt-7b"},
    "fast_1.8b": {"manga_translation_model": "hy-mt-1.8b"},
}


def enforce_offline_env(offline_locked: bool) -> None:
    """Enforce HF/Transformers offline flags whenever offline_locked is True."""
    if offline_locked:
        os.environ["HF_HUB_OFFLINE"] = "1"
        os.environ["TRANSFORMERS_OFFLINE"] = "1"
        os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    else:
        os.environ.pop("HF_HUB_OFFLINE", None)
        os.environ.pop("TRANSFORMERS_OFFLINE", None)


def add_cuda_dll_directories() -> list[str]:
    """Register nvidia-cublas-cu12 / nvidia-cudnn-cu12 DLL folders on Windows."""
    added: list[str] = []
    if os.name != "nt":
        return added
    try:
        import site

        candidates = list(site.getsitepackages())
        user_site = site.getusersitepackages()
        if user_site:
            candidates.append(user_site)
        # Also check active venv site-packages directly
        venv_sp = BACKEND_DIR / ".venv" / "Lib" / "site-packages"
        if venv_sp.exists():
            candidates.insert(0, str(venv_sp))

        seen: set[str] = set()
        for sp in candidates:
            nvidia_root = Path(sp) / "nvidia"
            if not nvidia_root.exists():
                continue
            for bin_dir in nvidia_root.glob("*/bin"):
                p = str(bin_dir.resolve())
                if p not in seen and bin_dir.is_dir():
                    seen.add(p)
                    try:
                        os.add_dll_directory(p)
                    except OSError:
                        pass
                    os.environ["PATH"] = p + os.pathsep + os.environ.get("PATH", "")
                    added.append(p)
    except Exception:
        pass
    return added


class ConfigManager:
    """Thread-safe configuration store persisted to backend/config_state.json."""

    def __init__(self, path: Path = CONFIG_PATH) -> None:
        self._path = path
        self._lock = threading.RLock()
        self._config = self._load()
        enforce_offline_env(self._config.offline_locked)

    def _load(self) -> ConfigModel:
        if self._path.exists():
            try:
                raw = json.loads(self._path.read_text(encoding="utf-8"))
                return ConfigModel.model_validate(raw)
            except Exception:
                pass
        cfg = ConfigModel()
        self._save_unlocked(cfg)
        return cfg

    def _save_unlocked(self, cfg: ConfigModel) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(
            json.dumps(cfg.model_dump(mode="json"), indent=2, ensure_ascii=False),
            encoding="utf-8",
        )
        tmp.replace(self._path)

    def get(self) -> ConfigModel:
        with self._lock:
            return self._config.model_copy(deep=True)

    def update(self, patch: dict[str, Any]) -> tuple[ConfigModel, ConfigModel]:
        """Apply partial update, returning (previous, updated)."""
        with self._lock:
            prev = self._config.model_copy(deep=True)
            data = prev.model_dump(mode="json")

            # Apply preset defaults only when the user changes a preset
            # without explicitly overriding the corresponding model/engine.
            if "video_preset" in patch and patch["video_preset"] in VIDEO_PRESET_DEFAULTS:
                defaults = VIDEO_PRESET_DEFAULTS[patch["video_preset"]]
                for k, v in defaults.items():
                    if k not in patch:
                        data[k] = v

            if "manga_preset" in patch and patch["manga_preset"] in MANGA_PRESET_DEFAULTS:
                defaults = MANGA_PRESET_DEFAULTS[patch["manga_preset"]]
                for k, v in defaults.items():
                    if k not in patch:
                        data[k] = v

            for k, v in patch.items():
                if k in data:
                    data[k] = v

            updated = ConfigModel.model_validate(data)
            self._config = updated
            self._save_unlocked(updated)
            enforce_offline_env(updated.offline_locked)
            return prev, updated.model_copy(deep=True)
