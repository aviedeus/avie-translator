"""Rolling 5-pair dialogue context window and persistent Glossary profiles."""

from __future__ import annotations

import json
import threading
from collections import deque
from pathlib import Path

from ..config import GLOSSARY_PATH
from ..schemas import GlossaryEntry, GlossaryModel


class DialogueContext:
    """Stores the last N (source, target) pairs for coherent multi-turn translation."""

    def __init__(self, max_pairs: int = 5) -> None:
        self._max_pairs = max_pairs
        self._pairs: deque[tuple[str, str]] = deque(maxlen=max_pairs)
        self._lock = threading.RLock()

    def add(self, source: str, translated: str) -> None:
        src = (source or "").strip()
        dst = (translated or "").strip()
        if not src or not dst:
            return
        with self._lock:
            self._pairs.append((src, dst))

    def get_pairs(self) -> list[tuple[str, str]]:
        with self._lock:
            return list(self._pairs)

    def clear(self) -> None:
        with self._lock:
            self._pairs.clear()


class GlossaryManager:
    """Persistent glossary profile store matching PROTOCOL.md section 3.9."""

    def __init__(self, path: Path = GLOSSARY_PATH) -> None:
        self._path = path
        self._lock = threading.RLock()
        self._data = self._load()

    def _load(self) -> GlossaryModel:
        if self._path.exists():
            try:
                raw = json.loads(self._path.read_text(encoding="utf-8"))
                return GlossaryModel.model_validate(raw)
            except Exception:
                pass
        model = GlossaryModel(
            active_profile="default",
            profiles={
                "default": [
                    GlossaryEntry(source="师兄", target="sư huynh", note="xưng hô tu tiên"),
                    GlossaryEntry(source="师弟", target="sư đệ", note="xưng hô tu tiên"),
                    GlossaryEntry(source="师姐", target="sư tỷ", note="xưng hô tu tiên"),
                    GlossaryEntry(source="师妹", target="sư muội", note="xưng hô tu tiên"),
                    GlossaryEntry(source="前辈", target="tiền bối", note="kính xưng"),
                ]
            },
        )
        self._save_unlocked(model)
        return model

    def _save_unlocked(self, model: GlossaryModel) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(
            json.dumps(model.model_dump(mode="json"), indent=2, ensure_ascii=False),
            encoding="utf-8",
        )
        tmp.replace(self._path)

    def get(self) -> GlossaryModel:
        with self._lock:
            return self._data.model_copy(deep=True)

    def save(self, model: GlossaryModel) -> GlossaryModel:
        with self._lock:
            if not model.profiles:
                model.profiles = {"default": []}
            if model.active_profile not in model.profiles:
                model.active_profile = next(iter(model.profiles.keys()))
            self._data = model.model_copy(deep=True)
            self._save_unlocked(self._data)
            return self._data.model_copy(deep=True)

    def delete_profile(self, profile_id: str) -> GlossaryModel:
        with self._lock:
            if profile_id in self._data.profiles:
                del self._data.profiles[profile_id]
            if not self._data.profiles:
                self._data.profiles["default"] = []
            if self._data.active_profile not in self._data.profiles:
                self._data.active_profile = next(iter(self._data.profiles.keys()))
            self._save_unlocked(self._data)
            return self._data.model_copy(deep=True)

    def match_entries(self, text: str) -> list[GlossaryEntry]:
        """Return glossary entries from active profile appearing in text."""
        if not text:
            return []
        text_lower = text.lower()
        with self._lock:
            entries = list(self._data.profiles.get(self._data.active_profile, []))
        matched: list[GlossaryEntry] = []
        for entry in entries:
            src = entry.source.strip()
            if not src:
                continue
            if src in text or src.lower() in text_lower:
                matched.append(entry)
        return matched
