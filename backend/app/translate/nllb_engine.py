"""NLLB-200-distilled-600M CTranslate2 INT8 translation engine (CUDA with CPU fallback)."""

from __future__ import annotations

import gc
import threading
from pathlib import Path

from ..config import NLLB_DIR, add_cuda_dll_directories

_LANG_TO_FLORES = {
    "vi": "vie_Latn",
    "en": "eng_Latn",
    "zh": "zho_Hans",
    "ja": "jpn_Jpan",
    "ko": "kor_Hang",
    "ru": "rus_Cyrl",
    "fr": "fra_Latn",
    "de": "deu_Latn",
    "es": "spa_Latn",
    "th": "tha_Thai",
    "id": "ind_Latn",
    "ms": "zsm_Latn",
    "pt": "por_Latn",
    "it": "ita_Latn",
    "ar": "arb_Arab",
    "nl": "nld_Latn",
    "pl": "pol_Latn",
    "tr": "tur_Latn",
    "uk": "ukr_Cyrl",
    "hi": "hin_Deva",
    "cs": "ces_Latn",
    "ro": "ron_Latn",
    "sv": "swe_Latn",
    "fi": "fin_Latn",
    "da": "dan_Latn",
    "no": "nob_Latn",
    "el": "ell_Grek",
    "he": "heb_Hebr",
    "hu": "hun_Latn",
    "bg": "bul_Cyrl",
    "tl": "tgl_Latn",
}


class NllbEngine:
    """Fast INT8 NLLB-200 translator loaded strictly offline (CUDA preferred, CPU fallback)."""

    def __init__(self, model_dir: Path = NLLB_DIR) -> None:
        self._model_dir = model_dir
        self._lock = threading.RLock()
        self._translator = None
        self._tokenizer = None
        self.device_used: str | None = None

    @property
    def is_loaded(self) -> bool:
        return self._translator is not None

    def load(self, force_cpu: bool = False) -> None:
        with self._lock:
            if self._translator is not None and (not force_cpu or self.device_used == "cpu"):
                return
            if not (self._model_dir / "model.bin").exists():
                raise FileNotFoundError(f"NLLB CT2 model missing: {self._model_dir}")
            import ctranslate2
            from transformers import AutoTokenizer

            if self._tokenizer is None:
                self._tokenizer = AutoTokenizer.from_pretrained(
                    str(self._model_dir), local_files_only=True
                )

            if not force_cpu:
                try:
                    add_cuda_dll_directories()
                    self._translator = ctranslate2.Translator(
                        str(self._model_dir),
                        device="cuda",
                        compute_type="int8_float16",
                    )
                    self.device_used = "cuda"
                    return
                except Exception:
                    self._translator = None

            self._translator = ctranslate2.Translator(
                str(self._model_dir),
                device="cpu",
                compute_type="int8",
                intra_threads=4,
            )
            self.device_used = "cpu"

    def unload(self) -> None:
        with self._lock:
            self._translator = None
            self._tokenizer = None
            self.device_used = None
            gc.collect()

    def _run_translate_unlocked(
        self, texts: list[str], src_code: str, tgt_code: str
    ) -> list[str]:
        assert self._tokenizer is not None and self._translator is not None
        self._tokenizer.src_lang = src_code
        tokenized = [
            self._tokenizer.convert_ids_to_tokens(
                self._tokenizer.encode(t, truncation=True, max_length=256)
            )
            for t in texts
        ]
        target_prefixes = [[tgt_code] for _ in texts]
        results = self._translator.translate_batch(
            tokenized,
            target_prefix=target_prefixes,
            beam_size=2,
            max_decoding_length=256,
        )
        outputs: list[str] = []
        for res in results:
            hyp = res.hypotheses[0] if res.hypotheses else []
            if hyp and hyp[0] == tgt_code:
                hyp = hyp[1:]
            ids = self._tokenizer.convert_tokens_to_ids(hyp)
            outputs.append(self._tokenizer.decode(ids, skip_special_tokens=True).strip())
        return outputs

    def translate_batch(
        self, texts: list[str], source_lang: str, target_lang: str = "vi"
    ) -> list[str]:
        if not texts:
            return []
        self.load()
        src_code = _LANG_TO_FLORES.get(source_lang, "eng_Latn")
        tgt_code = _LANG_TO_FLORES.get(target_lang, "vie_Latn")

        with self._lock:
            try:
                return self._run_translate_unlocked(texts, src_code, tgt_code)
            except Exception:
                if self.device_used == "cuda":
                    self._translator = None
                    gc.collect()
                    self.load(force_cpu=True)
                    return self._run_translate_unlocked(texts, src_code, tgt_code)
                raise

    def translate(self, text: str, source_lang: str, target_lang: str = "vi") -> str:
        s = (text or "").strip()
        if not s:
            return ""
        return self.translate_batch([s], source_lang, target_lang)[0]
