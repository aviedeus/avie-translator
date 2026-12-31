"""Translation router unifying HY-MT1.5, Qwen3-8B / Abliterated (non-thinking), and NLLB-600M with graceful fallback."""

from __future__ import annotations

import asyncio
from collections import OrderedDict
import time

import httpx

from ..config import GGUF_FILES
from .context import DialogueContext, GlossaryManager
from .lang_detect import detect_language, language_name
from .llama_engine import LlamaServerEngine
from .nllb_engine import NllbEngine
from .prompts import (
    build_hymt_messages,
    build_qwen_messages,
    build_reverse_messages,
    is_likely_hallucination,
    parse_reverse_output,
    sanitize_reverse_result,
)

_QWEN_MODELS = {"qwen3-8b", "qwen3-8b-abliterated"}
_REVERSE_LANGS = {"vi", "zh", "en", "ja"}
_FALLBACK_EXCEPTIONS = (RuntimeError, TimeoutError, MemoryError, OSError, httpx.HTTPError)
_LRU_CACHE_MAX = 2000


def _resolve_model_id(model_id: str) -> str:
    """Fall back gracefully if an optional GGUF model was trimmed from disk."""
    if model_id == "nllb-600m":
        return model_id
    path = GGUF_FILES.get(model_id)
    if path is not None and path.exists():
        return model_id
    for candidate in ("qwen3-8b-abliterated", "hy-mt-1.8b"):
        cand_path = GGUF_FILES.get(candidate)
        if cand_path is not None and cand_path.exists():
            return candidate
    return "nllb-600m"


class TranslationRouter:
    """Coordinated single-GPU translator with hot-swap, glossary/context injection, reverse slang mode, and automatic NLLB fallback."""

    def __init__(self, glossary: GlossaryManager, context: DialogueContext) -> None:
        self.glossary = glossary
        self.context = context
        self.llama = LlamaServerEngine()
        self.nllb = NllbEngine()
        self._active_model: str = "hy-mt-1.8b"
        self.last_model_used: str = "hy-mt-1.8b"
        self.last_mt_ms: int = 0
        self.last_error: str | None = None
        self.fallback_active: bool = False
        self._swap_lock = asyncio.Lock()
        self._priority_waiters: int = 0
        self._cache: OrderedDict[tuple[str, str, str, str, bool, str], str] = OrderedDict()

    def _cache_key(
        self,
        model_id: str,
        lang: str,
        target_lang: str,
        tamkun_style: str,
        is_manga: bool,
        src_text: str,
    ) -> tuple[str, str, str, str, bool, str]:
        style_key = tamkun_style if model_id in _QWEN_MODELS else ""
        return (model_id, lang, target_lang, style_key, is_manga, src_text)

    def _cache_get(self, key: tuple[str, str, str, str, bool, str]) -> str | None:
        val = self._cache.get(key)
        if val is not None:
            self._cache.move_to_end(key)
        return val

    def _cache_put(self, key: tuple[str, str, str, str, bool, str], val: str) -> None:
        if not val:
            return
        self._cache[key] = val
        self._cache.move_to_end(key)
        while len(self._cache) > _LRU_CACHE_MAX:
            self._cache.popitem(last=False)

    def _sanitize_hallucination_line(self, text: str) -> str:
        for ln in (text or "").splitlines():
            clean = ln.strip()
            if clean and "->" not in clean and "→" not in clean:
                return clean
        return (text or "").split("->", 1)[0].split("→", 1)[0].strip()

    @property
    def active_model(self) -> str:
        if self.fallback_active or (self.nllb.is_loaded and not self.llama.is_running()):
            return "nllb-600m"
        if self.llama.active_model:
            return self.llama.active_model
        return self._active_model

    def _record_fallback(self, model_id: str, exc: Exception) -> None:
        detail = str(exc).strip().replace("\r", " ").replace("\n", " ")[:220]
        self.last_error = f"{model_id} lỗi ({detail}) — đang dùng dự phòng nllb-600m"
        self.fallback_active = True
        self._active_model = "nllb-600m"
        self.last_model_used = "nllb-600m"
        self.llama.set_cooldown(30.0)

    def _clear_fallback(self) -> None:
        self.last_error = None
        self.fallback_active = False
        self.llama.clear_error()

    async def _translate_nllb_batch(
        self, texts: list[str], langs: list[str], target_lang: str
    ) -> list[str]:
        if self.llama.is_running():
            await self.llama.stop()
        outs = [""] * len(texts)
        by_lang: dict[str, list[int]] = {}
        for i, l in enumerate(langs):
            if texts[i].strip():
                by_lang.setdefault(l, []).append(i)
        for l, idxs in by_lang.items():
            batch_in = [texts[i] for i in idxs]
            batch_out = await asyncio.to_thread(self.nllb.translate_batch, batch_in, l, target_lang)
            for i, val in zip(idxs, batch_out):
                outs[i] = val
        self._active_model = "nllb-600m"
        self.last_model_used = "nllb-600m"
        return outs

    async def _call_llama(
        self,
        model_id: str,
        src_text: str,
        lang: str,
        target_lang: str,
        tamkun_style: str,
        is_manga: bool,
        uncensored_slang: bool,
        max_tokens: int,
        use_context: bool = False,
        include_glossary: bool = True,
        temperature: float | None = None,
    ) -> str:
        glossary_hits = self.glossary.match_entries(src_text) if include_glossary else None
        ctx_pairs = self.context.get_pairs() if use_context else None
        if model_id in _QWEN_MODELS:
            messages = build_qwen_messages(
                src_text,
                lang,
                target_lang=target_lang,
                tamkun_style=tamkun_style,
                is_manga=is_manga,
                uncensored_slang=(uncensored_slang and model_id == "qwen3-8b-abliterated")
                or (uncensored_slang and is_manga),
                glossary=glossary_hits,
                context_pairs=ctx_pairs,
            )
            return await self.llama.chat_complete(
                model_id,
                messages,
                max_tokens=max_tokens,
                temperature=0.25 if temperature is None else temperature,
                disable_thinking=True,
            )
        messages = build_hymt_messages(
            src_text,
            lang,
            target_lang=target_lang,
            glossary=glossary_hits,
            context_pairs=ctx_pairs,
            use_context=use_context,
        )
        return await self.llama.chat_complete(
            model_id,
            messages,
            max_tokens=max_tokens,
            temperature=0.1 if temperature is None else temperature,
            disable_thinking=False,
        )

    async def _call_llama_guarded(
        self,
        model_id: str,
        src_text: str,
        lang: str,
        target_lang: str,
        tamkun_style: str,
        is_manga: bool,
        uncensored_slang: bool,
        max_tokens: int,
        use_context: bool,
    ) -> str:
        tr = await self._call_llama(
            model_id=model_id,
            src_text=src_text,
            lang=lang,
            target_lang=target_lang,
            tamkun_style=tamkun_style,
            is_manga=is_manga,
            uncensored_slang=uncensored_slang,
            max_tokens=max_tokens,
            use_context=use_context,
        )
        if not is_likely_hallucination(src_text, tr):
            return tr

        # Retry once with ultra-clean context-free, glossary-free prompt
        retry_max = min(96, max(24, len(src_text) * 2 + 20))
        tr2 = await self._call_llama(
            model_id=model_id,
            src_text=src_text,
            lang=lang,
            target_lang=target_lang,
            tamkun_style=tamkun_style,
            is_manga=is_manga,
            uncensored_slang=uncensored_slang,
            max_tokens=retry_max,
            use_context=False,
            include_glossary=False,
            temperature=0.05,
        )
        if not is_likely_hallucination(src_text, tr2):
            return tr2

        # Final guard: fallback this single item to NLLB if available, else strip arrow lines
        if self.nllb.is_loaded:
            try:
                fb = await asyncio.to_thread(self.nllb.translate, src_text, lang, target_lang)
                if fb and not is_likely_hallucination(src_text, fb):
                    return fb
            except Exception:
                pass
        cleaned = self._sanitize_hallucination_line(tr2) or self._sanitize_hallucination_line(tr)
        return cleaned

    async def prepare_model(self, model_id: str) -> None:
        model_id = _resolve_model_id(model_id)
        async with self._swap_lock:
            self.llama.clear_error()
            if model_id == "nllb-600m":
                self._active_model = "nllb-600m"
                await self.llama.stop()
                await asyncio.to_thread(self.nllb.load)
                self._clear_fallback()
                return

            if self.nllb.is_loaded:
                await asyncio.to_thread(self.nllb.unload)
            try:
                await self.llama.ensure_model(model_id)
                self._active_model = model_id
                self._clear_fallback()
            except _FALLBACK_EXCEPTIONS as exc:
                await self.llama.stop()
                self._record_fallback(model_id, exc)
                await asyncio.to_thread(self.nllb.load)

    async def translate_one(
        self,
        text: str,
        model_id: str,
        source_lang: str = "auto",
        target_lang: str = "vi",
        tamkun_style: str = "auto",
        is_manga: bool = False,
        uncensored_slang: bool = True,
        update_context: bool = False,
        use_context: bool = False,
        priority: int = 0,
        max_tokens: int | None = None,
    ) -> tuple[str, str, int]:
        """Translate a single segment. Returns (translated_text, detected_lang, latency_ms)."""
        model_id = _resolve_model_id(model_id)
        src_text = (text or "").strip()
        lang = detect_language(src_text, source_lang)
        if not src_text:
            return "", lang, 0

        eff_use_ctx = use_context and (is_manga or model_id in _QWEN_MODELS)
        cache_model = "nllb-600m" if (model_id == "nllb-600m" or (self.fallback_active and self.llama.in_cooldown)) else model_id
        cache_key = self._cache_key(cache_model, lang, target_lang, tamkun_style, is_manga, src_text)
        if not eff_use_ctx:
            cached = self._cache_get(cache_key)
            if cached is not None:
                if update_context:
                    self.context.add(src_text, cached)
                return cached, lang, 0

        eff_max_tokens = (
            max_tokens
            if max_tokens is not None
            else (256 if is_manga else min(160, max(32, len(src_text) * 3 + 24)))
        )

        t0 = time.perf_counter()
        if priority == 0:
            self._priority_waiters += 1
        try:
            async with self._swap_lock:
                use_nllb_directly = model_id == "nllb-600m" or (
                    self.fallback_active and self.llama.in_cooldown
                )

                if use_nllb_directly:
                    if self.llama.is_running():
                        await self.llama.stop()
                    translated = await asyncio.to_thread(self.nllb.translate, src_text, lang, target_lang)
                    self._active_model = "nllb-600m"
                    self.last_model_used = "nllb-600m"
                    if model_id == "nllb-600m":
                        self._clear_fallback()
                else:
                    if self.nllb.is_loaded:
                        await asyncio.to_thread(self.nllb.unload)
                    try:
                        translated = await self._call_llama_guarded(
                            model_id=model_id,
                            src_text=src_text,
                            lang=lang,
                            target_lang=target_lang,
                            tamkun_style=tamkun_style,
                            is_manga=is_manga,
                            uncensored_slang=uncensored_slang,
                            max_tokens=eff_max_tokens,
                            use_context=eff_use_ctx,
                        )
                        self._active_model = model_id
                        self.last_model_used = model_id
                        self._clear_fallback()
                    except _FALLBACK_EXCEPTIONS as exc:
                        await self.llama.stop()
                        self._record_fallback(model_id, exc)
                        translated = await asyncio.to_thread(
                            self.nllb.translate, src_text, lang, target_lang
                        )
        finally:
            if priority == 0:
                self._priority_waiters = max(0, self._priority_waiters - 1)

        latency_ms = int(round((time.perf_counter() - t0) * 1000))
        self.last_mt_ms = latency_ms
        if not eff_use_ctx and translated and not is_likely_hallucination(src_text, translated):
            self._cache_put(
                self._cache_key(self.last_model_used, lang, target_lang, tamkun_style, is_manga, src_text),
                translated,
            )
        if update_context and translated:
            self.context.add(src_text, translated)
        return translated, lang, latency_ms

    async def translate_batch(
        self,
        texts: list[str],
        model_id: str,
        source_lang: str = "auto",
        target_lang: str = "vi",
        tamkun_style: str = "auto",
        is_manga: bool = False,
        uncensored_slang: bool = True,
        update_context: bool = False,
        use_context: bool = False,
        priority: int = 1,
    ) -> tuple[list[str], list[str], int]:
        """Translate a list of segments with LRU caching & video priority yielding."""
        if not texts:
            return [], [], 0
        model_id = _resolve_model_id(model_id)
        t0 = time.perf_counter()
        langs = [detect_language(t, source_lang) for t in texts]
        outs = [""] * len(texts)
        eff_use_ctx = use_context and (is_manga or model_id in _QWEN_MODELS)
        cache_model = "nllb-600m" if (model_id == "nllb-600m" or (self.fallback_active and self.llama.in_cooldown)) else model_id

        miss_indices: list[int] = []
        for idx, (txt, l) in enumerate(zip(texts, langs)):
            src_text = (txt or "").strip()
            if not src_text:
                continue
            if not eff_use_ctx:
                cached = self._cache_get(
                    self._cache_key(cache_model, l, target_lang, tamkun_style, is_manga, src_text)
                )
                if cached is not None:
                    outs[idx] = cached
                    if update_context:
                        self.context.add(src_text, cached)
                    continue
            miss_indices.append(idx)

        if not miss_indices:
            return outs, langs, int(round((time.perf_counter() - t0) * 1000))

        async def _run_single_miss(idx: int) -> bool:
            src_text = (texts[idx] or "").strip()
            l = langs[idx]
            eff_max_tokens = 256 if is_manga else min(160, max(32, len(src_text) * 3 + 24))
            try:
                tr = await self._call_llama_guarded(
                    model_id=model_id,
                    src_text=src_text,
                    lang=l,
                    target_lang=target_lang,
                    tamkun_style=tamkun_style,
                    is_manga=is_manga,
                    uncensored_slang=uncensored_slang,
                    max_tokens=eff_max_tokens,
                    use_context=eff_use_ctx,
                )
                outs[idx] = tr
                self._active_model = model_id
                self.last_model_used = model_id
                if not eff_use_ctx and tr and not is_likely_hallucination(src_text, tr):
                    self._cache_put(
                        self._cache_key(model_id, l, target_lang, tamkun_style, is_manga, src_text),
                        tr,
                    )
                if update_context and tr:
                    self.context.add(src_text, tr)
                return True
            except _FALLBACK_EXCEPTIONS as exc:
                await self.llama.stop()
                self._record_fallback(model_id, exc)
                return False

        if priority == 0:
            self._priority_waiters += 1
            try:
                async with self._swap_lock:
                    use_nllb_directly = model_id == "nllb-600m" or (
                        self.fallback_active and self.llama.in_cooldown
                    )
                    if use_nllb_directly:
                        miss_texts = [texts[i] for i in miss_indices]
                        miss_langs = [langs[i] for i in miss_indices]
                        rem_outs = await self._translate_nllb_batch(miss_texts, miss_langs, target_lang)
                        for i, val in zip(miss_indices, rem_outs):
                            outs[i] = val
                            src_rem = (texts[i] or "").strip()
                            if not eff_use_ctx and val:
                                self._cache_put(
                                    self._cache_key("nllb-600m", langs[i], target_lang, tamkun_style, is_manga, src_rem),
                                    val,
                                )
                            if update_context and src_rem and val:
                                self.context.add(src_rem, val)
                        if model_id == "nllb-600m":
                            self._clear_fallback()
                    else:
                        if self.nllb.is_loaded:
                            await asyncio.to_thread(self.nllb.unload)
                        llama_succeeded = False
                        for pos, idx in enumerate(miss_indices):
                            ok = await _run_single_miss(idx)
                            if ok:
                                llama_succeeded = True
                            else:
                                rem_indices = miss_indices[pos:]
                                rem_outs = await self._translate_nllb_batch(
                                    [texts[i] for i in rem_indices],
                                    [langs[i] for i in rem_indices],
                                    target_lang,
                                )
                                for i, val in zip(rem_indices, rem_outs):
                                    outs[i] = val
                                    src_rem = (texts[i] or "").strip()
                                    if not eff_use_ctx and val:
                                        self._cache_put(
                                            self._cache_key("nllb-600m", langs[i], target_lang, tamkun_style, is_manga, src_rem),
                                            val,
                                        )
                                    if update_context and src_rem and val:
                                        self.context.add(src_rem, val)
                                llama_succeeded = False
                                break
                        if llama_succeeded:
                            self._clear_fallback()
            finally:
                self._priority_waiters = max(0, self._priority_waiters - 1)
        else:
            # Low-priority batch (web static text): acquire lock per mini-chunk so video/audio can preempt,
            # while running up to 3 concurrent slots for hy-mt-1.8b for Google-Translate-like speed.
            llama_succeeded = False
            fallback_triggered = False
            chunk_size = 3 if model_id == "hy-mt-1.8b" else 1
            pos = 0
            while pos < len(miss_indices):
                if self._priority_waiters > 0:
                    await asyncio.sleep(0.015)
                chunk = miss_indices[pos : pos + chunk_size]
                async with self._swap_lock:
                    use_nllb_directly = model_id == "nllb-600m" or (
                        self.fallback_active and self.llama.in_cooldown
                    )
                    if use_nllb_directly or fallback_triggered:
                        rem_indices = miss_indices[pos:]
                        rem_outs = await self._translate_nllb_batch(
                            [texts[i] for i in rem_indices],
                            [langs[i] for i in rem_indices],
                            target_lang,
                        )
                        for i, val in zip(rem_indices, rem_outs):
                            outs[i] = val
                            src_rem = (texts[i] or "").strip()
                            if not eff_use_ctx and val:
                                self._cache_put(
                                    self._cache_key("nllb-600m", langs[i], target_lang, tamkun_style, is_manga, src_rem),
                                    val,
                                )
                            if update_context and src_rem and val:
                                self.context.add(src_rem, val)
                        if model_id == "nllb-600m":
                            self._clear_fallback()
                        break
                    if self.nllb.is_loaded:
                        await asyncio.to_thread(self.nllb.unload)
                    if len(chunk) == 1:
                        results = [await _run_single_miss(chunk[0])]
                    else:
                        results = list(await asyncio.gather(*(_run_single_miss(i) for i in chunk)))
                    if all(results):
                        llama_succeeded = True
                        pos += len(chunk)
                    else:
                        fallback_triggered = True
                        rem_indices = [i for i, ok in zip(chunk, results) if not ok] + miss_indices[pos + len(chunk) :]
                        rem_outs = await self._translate_nllb_batch(
                            [texts[i] for i in rem_indices],
                            [langs[i] for i in rem_indices],
                            target_lang,
                        )
                        for i, val in zip(rem_indices, rem_outs):
                            outs[i] = val
                            src_rem = (texts[i] or "").strip()
                            if not eff_use_ctx and val:
                                self._cache_put(
                                    self._cache_key("nllb-600m", langs[i], target_lang, tamkun_style, is_manga, src_rem),
                                    val,
                                )
                            if update_context and src_rem and val:
                                self.context.add(src_rem, val)
                        llama_succeeded = False
                        break
            if llama_succeeded:
                self._clear_fallback()

        total_ms = int(round((time.perf_counter() - t0) * 1000))
        self.last_mt_ms = total_ms
        return outs, langs, total_ms

    async def translate_reverse(
        self,
        text: str,
        model_id: str,
        source_lang: str = "vi",
        target_lang: str = "zh",
        mode: str = "chat",
        include_variants: bool = True,
        uncensored_slang: bool = True,
        page_context: str | None = None,
    ) -> tuple[str, list[dict[str, str]], str, int]:
        """Reverse native slang & uncensored localization.

        Returns (primary, variants, resolved_target_lang, latency_ms).
        """
        model_id = _resolve_model_id(model_id)
        src_text = (text or "").strip()
        tgt = (target_lang or "auto").strip().lower()
        if tgt == "auto":
            tgt = detect_language(page_context or "", "auto") if page_context else "zh"
            if tgt not in _REVERSE_LANGS or tgt == source_lang:
                tgt = "en" if source_lang == "zh" else "zh"
        elif tgt not in _REVERSE_LANGS:
            tgt = "zh" if source_lang != "zh" else "en"

        if not src_text:
            return "", [], tgt, 0

        t0 = time.perf_counter()
        async with self._swap_lock:
            use_nllb_directly = model_id == "nllb-600m" or (
                self.fallback_active and self.llama.in_cooldown
            )

            if use_nllb_directly:
                if self.llama.is_running():
                    await self.llama.stop()
                primary = await asyncio.to_thread(self.nllb.translate, src_text, source_lang, tgt)
                if mode == "hashtag" and primary and not primary.startswith("#"):
                    primary = "#" + primary
                note = "NLLB" if model_id == "nllb-600m" else "NLLB dự phòng"
                variants = [{"text": primary, "note": note}] if primary else []
                self._active_model = "nllb-600m"
                self.last_model_used = "nllb-600m"
                if model_id == "nllb-600m":
                    self._clear_fallback()
            else:
                if self.nllb.is_loaded:
                    await asyncio.to_thread(self.nllb.unload)
                try:
                    if model_id in _QWEN_MODELS:
                        messages = build_reverse_messages(
                            src_text,
                            source_lang=source_lang,
                            target_lang=tgt,
                            mode=mode,
                            include_variants=include_variants,
                            uncensored_slang=uncensored_slang,
                            page_context=page_context,
                        )
                        raw = await self.llama.chat_complete(
                            model_id,
                            messages,
                            max_tokens=320 if include_variants else 128,
                            temperature=0.35 if include_variants else 0.15,
                            disable_thinking=True,
                        )
                        p1, v1 = parse_reverse_output(
                            raw, mode=mode, include_variants=include_variants
                        )
                        primary, variants, needs_retry = sanitize_reverse_result(
                            p1, v1, target_lang=tgt, mode=mode, include_variants=include_variants
                        )
                        if needs_retry:
                            tgt_name = language_name(tgt)
                            extra_rule = (
                                "Use Japanese Hiragana/Katakana + Kanji — NEVER Chinese-only words like 吃瓜."
                                if tgt == "ja"
                                else (
                                    "Use Simplified Chinese ONLY — NEVER Traditional Chinese or Vietnamese."
                                    if tgt == "zh"
                                    else f"Use strictly idiomatic {tgt_name} ONLY — NEVER literal word-for-word translation or Vietnamese/Chinese leaks."
                                )
                            )
                            retry_msgs = [
                                *messages,
                                {"role": "assistant", "content": raw},
                                {
                                    "role": "user",
                                    "content": (
                                        f"/no_think\nCORRECTION: Your previous output had wrong language/script or non-Vietnamese notes. "
                                        f"Rewrite strictly in {tgt_name}. {extra_rule} "
                                        'Every "note" MUST be in concise Vietnamese ONLY (no Chinese/Japanese/English). '
                                        "Return STRICT JSON ONLY."
                                        if include_variants
                                        else f"/no_think\nCORRECTION: Rewrite strictly in {tgt_name}. {extra_rule} Output ONLY the final text."
                                    ),
                                },
                            ]
                            raw2 = await self.llama.chat_complete(
                                model_id,
                                retry_msgs,
                                max_tokens=320 if include_variants else 128,
                                temperature=0.2,
                                disable_thinking=True,
                            )
                            p2, v2 = parse_reverse_output(
                                raw2, mode=mode, include_variants=include_variants
                            )
                            cp2, cv2, retry2_needed = sanitize_reverse_result(
                                p2, v2, target_lang=tgt, mode=mode, include_variants=include_variants
                            )
                            if cp2 and (not primary or len(cv2) >= len(variants) or not retry2_needed):
                                primary, variants = cp2, cv2
                            elif not primary:
                                primary, variants = p2 or p1, (cv2 if cv2 else v2 or v1)
                        if not primary:
                            primary, variants = p1, v1
                    else:
                        messages = build_hymt_messages(src_text, source_lang, target_lang=tgt)
                        raw = await self.llama.chat_complete(
                            model_id,
                            messages,
                            max_tokens=192,
                            temperature=0.15,
                            disable_thinking=False,
                        )
                        primary, variants = parse_reverse_output(
                            raw, mode=mode, include_variants=False
                        )
                    self._active_model = model_id
                    self.last_model_used = model_id
                    self._clear_fallback()
                except _FALLBACK_EXCEPTIONS as exc:
                    await self.llama.stop()
                    self._record_fallback(model_id, exc)
                    primary = await asyncio.to_thread(self.nllb.translate, src_text, source_lang, tgt)
                    if mode == "hashtag" and primary and not primary.startswith("#"):
                        primary = "#" + primary
                    variants = [{"text": primary, "note": "NLLB dự phòng"}] if primary else []

        latency_ms = int(round((time.perf_counter() - t0) * 1000))
        self.last_mt_ms = latency_ms
        return primary, variants, tgt, latency_ms

    async def shutdown(self) -> None:
        await self.llama.close()
        await asyncio.to_thread(self.nllb.unload)
