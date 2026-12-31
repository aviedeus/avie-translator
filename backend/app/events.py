"""WebSocket connection hub and event broadcasting."""

from __future__ import annotations

import asyncio
import time
from typing import Any

from fastapi import WebSocket


class EventHub:
    """Thread-safe / loop-aware WebSocket broadcast manager."""

    def __init__(self) -> None:
        self._clients: set[WebSocket] = set()
        self._lock = asyncio.Lock()
        self._loop: asyncio.AbstractEventLoop | None = None

    def bind_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        async with self._lock:
            self._clients.add(ws)

    async def disconnect(self, ws: WebSocket) -> None:
        async with self._lock:
            self._clients.discard(ws)

    async def send_personal(self, ws: WebSocket, event_type: str, payload: dict[str, Any]) -> None:
        envelope = {"type": event_type, "payload": payload, "ts": time.time()}
        await ws.send_json(envelope)

    async def broadcast(self, event_type: str, payload: dict[str, Any]) -> None:
        envelope = {"type": event_type, "payload": payload, "ts": time.time()}
        async with self._lock:
            clients = list(self._clients)
        if not clients:
            return
        stale: list[WebSocket] = []
        for ws in clients:
            try:
                await ws.send_json(envelope)
            except Exception:
                stale.append(ws)
        if stale:
            async with self._lock:
                for ws in stale:
                    self._clients.discard(ws)

    def broadcast_threadsafe(self, event_type: str, payload: dict[str, Any]) -> None:
        """Schedule a broadcast from a worker thread (e.g. downloader/ASR/capture)."""
        loop = self._loop
        if loop is None or loop.is_closed():
            return
        asyncio.run_coroutine_threadsafe(self.broadcast(event_type, payload), loop)
