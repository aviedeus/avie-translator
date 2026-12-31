"""Lightweight deterministic language detection & hashtag extraction."""

from __future__ import annotations

import re

_HIRAGANA_KATAKANA = re.compile(r"[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF]")
_HANGUL = re.compile(r"[\uAC00-\uD7AF\u1100-\u11FF]")
_CYRILLIC = re.compile(r"[\u0400-\u04FF]")
_THAI = re.compile(r"[\u0E00-\u0E7F]")
_ARABIC = re.compile(r"[\u0600-\u06FF]")
_CJK = re.compile(r"[\u4E00-\u9FFF\u3400-\u4DBF]")
_VI_DIACRITICS = re.compile(
    r"[ăâđêôơưĂÂĐÊÔƠƯàáạảãầấậẩẫằắặẳẵèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ]"
)
_DE_SPECIAL = re.compile(r"[ßäöüÄÖÜ]")
_FR_SPECIAL = re.compile(r"[œæçÇ]")
_ES_SPECIAL = re.compile(r"[ñÑ¿¡]")
_DE_STRONG_RE = re.compile(
    r"\b(guten\s+morgen|guten\s+tag|guten\s+abend|vielen\s+dank|auf\s+wiedersehen|wie\s+geht|danke\s+schön|entschuldigung)\b",
    re.IGNORECASE,
)
_FR_STRONG_RE = re.compile(
    r"\b(bonjour|bonsoir|merci\s+beaucoup|tout\s+le\s+monde|s['’]il\s+vous\s+pla[îi]t|au\s+revoir|salut)\b",
    re.IGNORECASE,
)
_ES_STRONG_RE = re.compile(
    r"\b(hola|buenos\s+d[íi]as|buenas\s+tardes|buenas\s+noches|muchas\s+gracias|gracias)\b",
    re.IGNORECASE,
)
_DE_WORDS = {"ich", "nicht", "und", "das", "die", "der", "ein", "eine", "zusammen", "hallo", "danke", "bitte", "ist", "sind", "für", "mit", "guten", "morgen", "abend"}
_FR_WORDS = {"merci", "avec", "dans", "pour", "très", "vous", "nous", "tout", "monde", "est", "sont", "les", "des", "une", "pas", "plus", "sur", "bien", "suis"}
_WORD_RE = re.compile(r"[a-zA-Z\u00C0-\u024F']+")
_HASHTAG_RE = re.compile(r"#[\w\u00C0-\u024F\u1E00-\u1EFF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]+")

LANG_NAMES: dict[str, str] = {
    "vi": "Vietnamese",
    "en": "English",
    "zh": "Simplified Chinese",
    "ja": "Japanese",
    "ko": "Korean",
    "ru": "Russian",
    "fr": "French",
    "de": "German",
    "es": "Spanish",
    "th": "Thai",
    "id": "Indonesian",
    "pt": "Portuguese",
    "it": "Italian",
    "ar": "Arabic",
    "nl": "Dutch",
    "pl": "Polish",
    "tr": "Turkish",
    "uk": "Ukrainian",
    "hi": "Hindi",
    "ms": "Malay",
}


def detect_language(text: str, hint: str = "auto") -> str:
    """Return ISO-639-1 code; honors explicit hint when not 'auto'."""
    h = (hint or "auto").strip().lower()
    if h and h != "auto":
        return h
    s = (text or "").strip()
    if not s:
        return "en"
    if _HIRAGANA_KATAKANA.search(s):
        return "ja"
    if _HANGUL.search(s):
        return "ko"
    if _CYRILLIC.search(s):
        return "ru"
    if _THAI.search(s):
        return "th"
    if _ARABIC.search(s):
        return "ar"
    cjk_count = len(_CJK.findall(s))
    if cjk_count >= 1:
        return "zh"
    if _VI_DIACRITICS.search(s):
        return "vi"
    if _DE_SPECIAL.search(s) or _DE_STRONG_RE.search(s):
        return "de"
    if _FR_SPECIAL.search(s) or _FR_STRONG_RE.search(s):
        return "fr"
    if _ES_SPECIAL.search(s) or _ES_STRONG_RE.search(s):
        return "es"
    low_words = {w.lower() for w in _WORD_RE.findall(s)}
    if len(low_words & _DE_WORDS) >= 2:
        return "de"
    if len(low_words & _FR_WORDS) >= 2:
        return "fr"
    return "en"


def extract_hashtags(text: str) -> list[str]:
    """Extract unique hashtags in order of appearance preserving original script."""
    if not text or "#" not in text:
        return []
    seen: set[str] = set()
    out: list[str] = []
    for match in _HASHTAG_RE.findall(text):
        if match not in seen:
            seen.add(match)
            out.append(match)
    return out


def language_name(code: str) -> str:
    c = (code or "en").strip().lower()
    return LANG_NAMES.get(c, c)

