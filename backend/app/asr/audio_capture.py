"""PyAudioWPatch WASAPI loopback device discovery and 16kHz mono resampled capture."""

from __future__ import annotations

import threading
from math import gcd
from typing import Callable

import numpy as np
from scipy.signal import resample_poly

from ..schemas import AudioDevice

ChunkCallback = Callable[[np.ndarray], None]


def list_audio_devices() -> list[AudioDevice]:
    """List WASAPI loopback devices (and standard inputs if needed)."""
    devices: list[AudioDevice] = []
    try:
        import pyaudiowpatch as pyaudio

        pa = pyaudio.PyAudio()
        try:
            default_speakers = None
            try:
                wasapi_info = pa.get_host_api_info_by_type(pyaudio.paWASAPI)
                default_out_idx = wasapi_info["defaultOutputDevice"]
                default_speakers = pa.get_device_info_by_index(default_out_idx)
            except Exception:
                pass

            default_name = default_speakers.get("name", "") if default_speakers else ""
            for i in range(pa.get_device_count()):
                info = pa.get_device_info_by_index(i)
                is_loopback = bool(info.get("isLoopbackDevice", False))
                if not is_loopback:
                    continue
                name = str(info.get("name", f"Device {i}"))
                is_default = bool(default_name and default_name in name)
                devices.append(
                    AudioDevice(
                        index=int(info["index"]),
                        name=name,
                        is_default=is_default,
                        is_loopback=True,
                    )
                )
        finally:
            pa.terminate()
    except Exception:
        pass
    return devices


def get_default_loopback_index() -> int:
    devs = list_audio_devices()
    for d in devs:
        if d.is_default:
            return d.index
    if devs:
        return devs[0].index
    raise RuntimeError("No WASAPI loopback audio device found")


class WasapiLoopbackCapture:
    """Streams WASAPI loopback audio resampled to 16kHz mono float32 chunks."""

    def __init__(self, target_sr: int = 16000) -> None:
        self._target_sr = target_sr
        self._stop_evt = threading.Event()
        self._thread: threading.Thread | None = None
        self.device_index: int | None = None

    @property
    def is_running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def start(self, device_index: int | None, on_chunk: ChunkCallback) -> int:
        self.stop()
        idx = device_index if device_index is not None else get_default_loopback_index()
        self.device_index = idx
        self._stop_evt.clear()
        self._thread = threading.Thread(
            target=self._run, args=(idx, on_chunk), name="wasapi-loopback", daemon=True
        )
        self._thread.start()
        return idx

    def stop(self) -> None:
        self._stop_evt.set()
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=3.0)
        self._thread = None

    def _run(self, device_index: int, on_chunk: ChunkCallback) -> None:
        import pyaudiowpatch as pyaudio

        pa = pyaudio.PyAudio()
        stream = None
        try:
            info = pa.get_device_info_by_index(device_index)
            src_sr = int(info["defaultSampleRate"])
            channels = max(1, int(info["maxInputChannels"]))
            frames_per_buf = max(256, int(src_sr * 0.032))  # ~32ms chunks

            g = gcd(self._target_sr, src_sr)
            up = self._target_sr // g
            down = src_sr // g

            stream = pa.open(
                format=pyaudio.paFloat32,
                channels=channels,
                rate=src_sr,
                input=True,
                input_device_index=device_index,
                frames_per_buffer=frames_per_buf,
            )
            while not self._stop_evt.is_set():
                data = stream.read(frames_per_buf, exception_on_overflow=False)
                pcm = np.frombuffer(data, dtype=np.float32)
                if channels > 1:
                    pcm = pcm.reshape(-1, channels).mean(axis=1)
                if src_sr != self._target_sr:
                    pcm = resample_poly(pcm, up, down).astype(np.float32)
                on_chunk(pcm)
        except Exception:
            pass
        finally:
            if stream is not None:
                try:
                    stream.stop_stream()
                    stream.close()
                except Exception:
                    pass
            pa.terminate()
