"""GPU VRAM (nvidia-ml-py) and host CPU/RAM telemetry helper."""

from __future__ import annotations

import psutil

_NVML_INIT = False
_NVML_HANDLE = None


def _ensure_nvml():
    global _NVML_INIT, _NVML_HANDLE
    if _NVML_INIT:
        return _NVML_HANDLE
    _NVML_INIT = True
    try:
        import pynvml

        pynvml.nvmlInit()
        _NVML_HANDLE = pynvml.nvmlDeviceGetHandleByIndex(0)
    except Exception:
        _NVML_HANDLE = None
    return _NVML_HANDLE


def get_vram_mb() -> tuple[int, int]:
    """Return (vram_used_mb, vram_total_mb)."""
    handle = _ensure_nvml()
    if handle is None:
        return 0, 0
    try:
        import pynvml

        info = pynvml.nvmlDeviceGetMemoryInfo(handle)
        return int(info.used // (1024 * 1024)), int(info.total // (1024 * 1024))
    except Exception:
        return 0, 0


def get_host_stats() -> tuple[float, int]:
    """Return (cpu_percent, ram_used_mb)."""
    try:
        cpu = round(float(psutil.cpu_percent(interval=None)), 1)
        ram_mb = int(psutil.virtual_memory().used // (1024 * 1024))
        return cpu, ram_mb
    except Exception:
        return 0.0, 0
