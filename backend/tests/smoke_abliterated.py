"""Offline smoke test for qwen3-8b-abliterated native slang & reverse translation."""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"

from app.pipeline.telemetry import get_vram_mb
from app.translate.context import DialogueContext, GlossaryManager
from app.translate.router import TranslationRouter


async def main() -> None:
    vram_base, vram_total = get_vram_mb()
    print(f"[smoke] GPU baseline: {vram_base} / {vram_total} MB", flush=True)

    router = TranslationRouter(GlossaryManager(), DialogueContext())
    cases = [
        ("hóng biến", "vi", "zh", "chat", True),
        ("#trí tuệ nhân tạo", "vi", "zh", "hashtag", False),
        ("hướng dẫn vẽ nhân vật anime", "vi", "zh", "search", False),
        ("mày bị điên à, đồ ngốc", "vi", "en", "chat", False),
    ]
    results = []
    try:
        await router.prepare_model("qwen3-8b-abliterated")
        vram_loaded, _ = get_vram_mb()
        print(f"[smoke] Loaded qwen3-8b-abliterated | VRAM: {vram_loaded} / {vram_total} MB (delta +{vram_loaded - vram_base} MB)", flush=True)

        for text, src, tgt, mode, inc_vars in cases:
            primary, variants, resolved_tgt, ms = await router.translate_reverse(
                text=text,
                model_id="qwen3-8b-abliterated",
                source_lang=src,
                target_lang=tgt,
                mode=mode,
                include_variants=inc_vars,
                uncensored_slang=True,
            )
            row = {
                "input": text,
                "lang_pair": f"{src}->{resolved_tgt}",
                "mode": mode,
                "include_variants": inc_vars,
                "primary": primary,
                "variants": variants,
                "latency_ms": ms,
            }
            results.append(row)
            print(f"[smoke] ({ms} ms) {text!r} [{src}->{resolved_tgt}/{mode}] => {primary!r} | variants={variants}", flush=True)

        # Also quick check forward uncensored slang routing
        fwd, _, fwd_ms = await router.translate_one(
            "你这个笨蛋，别跟我装蒜！",
            model_id="qwen3-8b-abliterated",
            source_lang="zh",
            target_lang="vi",
            is_manga=True,
            uncensored_slang=True,
            update_context=False,
        )
        print(f"[smoke] Forward ({fwd_ms} ms): '你这个笨蛋，别跟我装蒜！' -> {fwd!r}", flush=True)

        out = {
            "vram_base_mb": vram_base,
            "vram_loaded_mb": vram_loaded,
            "vram_total_mb": vram_total,
            "vram_delta_mb": vram_loaded - vram_base,
            "cases": results,
            "forward_sample": {"input": "你这个笨蛋，别跟我装蒜！", "output": fwd, "latency_ms": fwd_ms},
        }
        Path("v:/game/translator/backend/tests/smoke_abliterated_report.json").write_text(
            json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8"
        )
    finally:
        await router.shutdown()
        vram_after, _ = get_vram_mb()
        print(f"[smoke] Stopped llama-server.exe | VRAM after: {vram_after} / {vram_total} MB", flush=True)


if __name__ == "__main__":
    asyncio.run(main())
