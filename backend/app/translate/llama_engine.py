"""Managed llama-server.exe subprocess client (127.0.0.1:18766)."""

from __future__ import annotations

import asyncio
import atexit
import os
import subprocess
import time
from pathlib import Path
from typing import Any

import httpx

from ..config import GGUF_FILES, LLAMA_SERVER_EXE, LLAMA_SERVER_HOST, LLAMA_SERVER_PORT
from .prompts import clean_llm_output


def _summarize_llama_log(tail: str) -> str:
    """Extract the most actionable error line(s) from llama_server.log tail."""
    lines = [ln.strip() for ln in (tail or "").splitlines() if ln.strip()]
    if not lines:
        return "no log output"
    priority_terms = (
        "bad allocation",
        "out of memory",
        "failed to allocate",
        "error loading model",
        "failed to load",
        "cuda error",
        "0x800705af",
        "cannot open",
        "unknown",
        "error",
    )
    matched = [ln for ln in lines if any(t in ln.lower() for t in priority_terms)]
    pick = matched[-2:] if matched else lines[-2:]
    summary = " | ".join(pick)
    return summary[:320]


class LlamaServerEngine:
    """Starts, hot-swaps, queries, and cleanly terminates llama-server.exe."""

    def __init__(self, host: str = LLAMA_SERVER_HOST, port: int = LLAMA_SERVER_PORT) -> None:
        self._host = host
        self._port = port
        self._base_url = f"http://{host}:{port}"
        self._proc: subprocess.Popen[bytes] | None = None
        self._active_model: str | None = None
        self._lock = asyncio.Lock()
        self._client = httpx.AsyncClient(base_url=self._base_url, timeout=60.0)
        self.last_error: str | None = None
        self._retry_after: float = 0.0
        atexit.register(self.stop_sync)

    @property
    def active_model(self) -> str | None:
        return self._active_model if self.is_running() else None

    @property
    def in_cooldown(self) -> bool:
        return time.monotonic() < self._retry_after

    def clear_error(self) -> None:
        self.last_error = None
        self._retry_after = 0.0

    def set_cooldown(self, seconds: float = 30.0) -> None:
        self._retry_after = max(self._retry_after, time.monotonic() + seconds)

    def is_running(self) -> bool:
        return self._proc is not None and self._proc.poll() is None

    def stop_sync(self) -> None:
        proc = self._proc
        self._proc = None
        self._active_model = None
        if proc is None:
            return
        try:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=6.0)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=3.0)
        except Exception:
            pass

    async def stop(self) -> None:
        async with self._lock:
            await asyncio.to_thread(self.stop_sync)

    async def ensure_model(self, model_id: str, ctx_size: int = 1024, ngl: int = 99) -> None:
        if model_id not in GGUF_FILES:
            err = f"Not a GGUF model: {model_id}"
            self.last_error = err
            raise ValueError(err)
        gguf_path: Path = GGUF_FILES[model_id]
        if not gguf_path.exists():
            err = f"GGUF file missing: {gguf_path}"
            self.last_error = err
            raise FileNotFoundError(err)
        if not LLAMA_SERVER_EXE.exists():
            err = f"llama-server.exe missing: {LLAMA_SERVER_EXE}"
            self.last_error = err
            raise FileNotFoundError(err)

        # Light 1.8B model uses 3 parallel slots for fast Google-Translate-like web batches
        eff_parallel = 3 if model_id == "hy-mt-1.8b" else 1
        eff_ctx = max(ctx_size, 1536) if eff_parallel > 1 else ctx_size

        async with self._lock:
            if self._active_model == model_id and self.is_running():
                return
            await asyncio.to_thread(self.stop_sync)

            cmd = [
                str(LLAMA_SERVER_EXE),
                "-m",
                str(gguf_path),
                "--host",
                self._host,
                "--port",
                str(self._port),
                "-ngl",
                str(ngl),
                "--flash-attn",
                "on",
                "--ctx-size",
                str(eff_ctx),
                "-np",
                str(eff_parallel),
                "--cache-reuse",
                "256",
                "--no-webui",
            ]
            creationflags = 0
            if os.name == "nt":
                creationflags = subprocess.CREATE_NO_WINDOW

            env = os.environ.copy()
            server_dir = str(LLAMA_SERVER_EXE.parent)
            env["PATH"] = server_dir + os.pathsep + env.get("PATH", "")

            log_path = LLAMA_SERVER_EXE.parent / "llama_server.log"
            log_fh = None
            try:
                log_fh = open(log_path, "wb")
            except OSError:
                log_path = LLAMA_SERVER_EXE.parent / f"llama_server_{os.getpid()}.log"
                try:
                    log_fh = open(log_path, "wb")
                except OSError:
                    log_fh = None

            try:
                try:
                    self._proc = subprocess.Popen(
                        cmd,
                        stdout=log_fh if log_fh is not None else subprocess.DEVNULL,
                        stderr=subprocess.STDOUT,
                        env=env,
                        cwd=server_dir,
                        creationflags=creationflags,
                    )
                except Exception as exc:
                    self.last_error = f"Failed to spawn llama-server ({model_id}): {exc}"
                    self.set_cooldown(30.0)
                    raise

                # Poll /health until ready (up to 60s before falling back cleanly)
                deadline = time.monotonic() + 60.0
                last_err = ""
                while time.monotonic() < deadline:
                    if self._proc.poll() is not None:
                        rc = self._proc.returncode
                        if log_fh is not None:
                            try:
                                log_fh.flush()
                            except Exception:
                                pass
                        tail = ""
                        try:
                            tail = log_path.read_text(encoding="utf-8", errors="ignore")[-2000:]
                        except Exception:
                            pass
                        summary = _summarize_llama_log(tail)
                        self._proc = None
                        self._active_model = None
                        err_msg = f"llama-server exited early (code={rc}, {model_id}): {summary}"
                        self.last_error = err_msg
                        self.set_cooldown(30.0)
                        raise RuntimeError(err_msg)
                    try:
                        resp = await self._client.get("/health", timeout=2.0)
                        if resp.status_code == 200:
                            data = resp.json()
                            if data.get("status") == "ok":
                                self._active_model = model_id
                                self.clear_error()
                                return
                    except Exception as exc:
                        last_err = str(exc)
                    await asyncio.sleep(0.35)

                await asyncio.to_thread(self.stop_sync)
                err_msg = f"llama-server timeout waiting for {model_id}: {last_err or 'still loading'}"
                self.last_error = err_msg
                self.set_cooldown(30.0)
                raise TimeoutError(err_msg)
            finally:
                if log_fh is not None:
                    try:
                        log_fh.close()
                    except Exception:
                        pass

    async def chat_complete(
        self,
        model_id: str,
        messages: list[dict[str, str]],
        max_tokens: int = 256,
        temperature: float = 0.2,
        disable_thinking: bool = False,
    ) -> str:
        await self.ensure_model(model_id)
        payload: dict[str, Any] = {
            "messages": messages,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "top_p": 0.9,
            "stream": False,
        }
        if disable_thinking:
            # Qwen3 / Abliterated non-thinking mode via template kwarg
            payload["chat_template_kwargs"] = {"enable_thinking": False}

        try:
            resp = await self._client.post("/v1/chat/completions", json=payload)
            if resp.status_code == 503:
                raise RuntimeError(f"llama-server unavailable (503) for {model_id}: {resp.text[:200]}")
            resp.raise_for_status()
            data = resp.json()
            choices = data.get("choices") or []
            self.clear_error()
            if not choices:
                return ""
            content = choices[0].get("message", {}).get("content", "") or ""
            return clean_llm_output(content)
        except (httpx.HTTPError, RuntimeError, TimeoutError, MemoryError, OSError) as exc:
            self.last_error = f"llama-server request failed ({model_id}): {exc}"[:320]
            self.set_cooldown(30.0)
            raise

    async def close(self) -> None:
        await self.stop()
        await self._client.aclose()
