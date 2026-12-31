"""Subtitle & translation history store with SRT/TXT export."""

from __future__ import annotations

import threading
import time
from collections import deque
from typing import Literal

from .schemas import HistoryEntry, HistoryMode
from .translate.lang_detect import extract_hashtags


def _format_srt_time(seconds: float) -> str:
    seconds = max(0.0, seconds)
    hrs = int(seconds // 3600)
    mins = int((seconds % 3600) // 60)
    secs = int(seconds % 60)
    ms = int(round((seconds - int(seconds)) * 1000))
    if ms >= 1000:
        ms = 0
        secs += 1
    return f"{hrs:02d}:{mins:02d}:{secs:02d},{ms:03d}"


class HistoryStore:
    def __init__(self, maxlen: int = 2000) -> None:
        self._entries: deque[HistoryEntry] = deque(maxlen=maxlen)
        self._lock = threading.RLock()
        self._counter = 0

    def add(
        self,
        mode: HistoryMode,
        source_lang: str,
        original: str,
        translated: str,
        ts: float | None = None,
        end_ts: float | None = None,
    ) -> HistoryEntry:
        now = time.time()
        start = ts if ts is not None else now
        end = end_ts if end_ts is not None else max(start + 1.5, now)
        with self._lock:
            self._counter += 1
            entry = HistoryEntry(
                id=f"h{self._counter}",
                ts=round(start, 3),
                end_ts=round(end, 3),
                mode=mode,
                source_lang=source_lang,
                original=original,
                translated=translated,
                hashtags_orig=extract_hashtags(original),
            )
            self._entries.append(entry)
            return entry

    def list(self) -> list[HistoryEntry]:
        with self._lock:
            return list(self._entries)

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()

    def export(self, fmt: Literal["srt", "txt"] = "srt") -> str:
        entries = self.list()
        if not entries:
            return ""
        if fmt == "txt":
            lines = []
            for e in entries:
                stamp = time.strftime("%H:%M:%S", time.localtime(e.ts))
                lines.append(f"[{stamp}] ({e.mode}/{e.source_lang}) {e.original} -> {e.translated}")
            return "\n".join(lines) + "\n"

        # SRT export relative to first entry timestamp
        t0 = entries[0].ts
        blocks = []
        for idx, e in enumerate(entries, start=1):
            start_s = _format_srt_time(e.ts - t0)
            end_s = _format_srt_time(max(e.end_ts - t0, (e.ts - t0) + 1.2))
            text = e.translated.strip() or e.original.strip()
            blocks.append(f"{idx}\n{start_s} --> {end_s}\n{text}\n")
        return "\n".join(blocks)
