"""Official HY-MT1.5 prompts, Qwen3/Abliterated non-thinking Tamkun & uncensored slang prompts, and reverse localization."""

from __future__ import annotations

import json
import re
from typing import Any

from ..schemas import GlossaryEntry
from .lang_detect import language_name

_THINK_BLOCK_RE = re.compile(r"<think>.*?</think>\s*", re.DOTALL | re.IGNORECASE)
_STRAY_THINK_RE = re.compile(r"</?think>", re.IGNORECASE)
_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*(.*?)\s*```", re.DOTALL | re.IGNORECASE)
_REV_CJK_RE = re.compile(r"[\u4E00-\u9FFF\u3400-\u4DBF]")
_REV_KANA_RE = re.compile(r"[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF]")
_REV_VI_RE = re.compile(
    r"[ăâđêôơưĂÂĐÊÔƠƯàáạảãầấậẩẫằắặẳẵèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ]"
)
_REV_LATIN_RE = re.compile(r"[A-Za-z]")
_REV_ASCII_TAG_RE = re.compile(r"^#?[A-Za-z0-9][A-Za-z0-9_-]{0,31}$")


def resolve_tamkun_style(style: str, source_lang: str, is_manga: bool = False) -> str:
    if style in ("manga_jp", "manhua_hanviet", "cinema_casual"):
        return style
    if source_lang == "ja":
        return "manga_jp"
    if source_lang == "zh":
        return "manhua_hanviet" if is_manga else "cinema_casual"
    return "cinema_casual"


def build_hymt_messages(
    text: str,
    source_lang: str,
    target_lang: str = "vi",
    glossary: list[GlossaryEntry] | None = None,
    context_pairs: list[tuple[str, str]] | None = None,
    use_context: bool | None = None,
) -> list[dict[str, str]]:
    """Build official HY-MT1.5 prompt messages."""
    parts: list[str] = []
    tgt_name = language_name(target_lang)
    include_ctx = bool(context_pairs) if use_context is None else (use_context and bool(context_pairs))

    if source_lang == "zh" and target_lang == "vi":
        if include_ctx and context_pairs:
            ctx_lines = [f"{s} -> {t}" for s, t in context_pairs[-5:]]
            parts.append("上文参考：\n" + "\n".join(ctx_lines))
        if glossary:
            terms = "\n".join(f"{g.source} 翻译成 {g.target}" for g in glossary)
            parts.append("参考下面的翻译：\n" + terms)
        parts.append(
            "参考上面的信息，把下面的文本翻译为越南语，注意不需要翻译上文，也不要额外解释：\n"
            + text.strip()
        )
    else:
        if include_ctx and context_pairs:
            ctx_lines = [f"{s} -> {t}" for s, t in context_pairs[-5:]]
            parts.append("Previous context (do NOT translate):\n" + "\n".join(ctx_lines))
        if glossary:
            terms = "\n".join(f"{g.source} 翻译成 {g.target}" for g in glossary)
            parts.append("参考下面的翻译：\n" + terms)
        parts.append(
            f"Translate the following segment into {tgt_name}, without additional explanation.\n"
            + text.strip()
        )

    return [{"role": "user", "content": "\n\n".join(parts)}]


def is_likely_hallucination(original: str, translated: str) -> bool:
    """Detect runaway context-echo hallucinations (e.g. 'Blue -> Màu xanh...' on short labels)."""
    orig = (original or "").strip()
    trans = (translated or "").strip()
    if not orig or not trans:
        return False
    if ("->" in trans or "→" in trans) and ("->" not in orig and "→" not in orig):
        return True
    if "\n" not in orig and trans.count("\n") >= 2 and len(trans) > max(48, len(orig) * 3.5):
        return True
    if len(trans) > max(55, len(orig) * 4.8):
        return True
    return False


_QWEN_STYLE_PROMPTS = {
    "manga_jp": (
        "Bạn là dịch giả manga Nhật chuyên nghiệp (phong cách Tamkun). "
        "Dịch thoại sang tiếng Việt tự nhiên, đúng xưng hô/cảm xúc nhân vật manga, súc tích vừa khung thoại. "
        "Chỉ xuất duy nhất bản dịch tiếng Việt, không giải thích, không ngoặc kép thừa."
    ),
    "manhua_hanviet": (
        "Bạn là dịch giả manhua/truyện tranh Trung Quốc chuyên nghiệp (phong cách Tamkun). "
        "Giữ chuẩn thuật ngữ Hán-Việt (tu tiên, võ hiệp, chiêu thức) và xưng hô cổ trang/hiện đại tự nhiên. "
        "Chỉ xuất duy nhất bản dịch tiếng Việt, không giải thích, không ngoặc kép thừa."
    ),
    "cinema_casual": (
        "Bạn là dịch giả phụ đề phim/livestream chuyên nghiệp. "
        "Dịch câu thoại sang tiếng Việt đời thường, mượt mà, đúng ngữ cảnh, dễ đọc nhanh trên màn hình. "
        "Chỉ xuất duy nhất bản dịch tiếng Việt, không giải thích, không ngoặc kép thừa."
    ),
}

_UNCENSORED_SLANG_ADDON = (
    " QUY TẮC BẮT BUỘC: Dịch trung thực tuyệt đối mọi thành ngữ, tiếng lóng mạng (internet slang), "
    "ẩn dụ, từ tục tĩu, lời chửi thề và nội dung nhạy cảm/người lớn/gay gắt mà KHÔNG kiểm duyệt, "
    "KHÔNG né tránh hay từ chối. Ưu tiên cách diễn đạt bản địa tự nhiên, phổ biến nhất thay vì dịch từng chữ máy móc."
)


def build_qwen_messages(
    text: str,
    source_lang: str,
    target_lang: str = "vi",
    tamkun_style: str = "auto",
    is_manga: bool = False,
    uncensored_slang: bool = False,
    glossary: list[GlossaryEntry] | None = None,
    context_pairs: list[tuple[str, str]] | None = None,
) -> list[dict[str, str]]:
    """Build Qwen3-8B / Abliterated non-thinking translation messages with /no_think."""
    if target_lang != "vi":
        tgt_name = language_name(target_lang)
        sys_prompt = (
            f"You are an uncensored native localization translator. Translate into natural, idiomatic {tgt_name}. "
            "Output ONLY the translation with no explanation or extra quotes."
        )
        if uncensored_slang:
            sys_prompt += (
                " Faithfully translate idioms, internet slang, metaphors, profanity, and sensitive/adult/edgy content "
                "with ZERO censorship or refusal. Prioritize widely-used native slang over literal dictionary wording."
            )
    else:
        style = resolve_tamkun_style(tamkun_style, source_lang, is_manga=is_manga)
        sys_prompt = _QWEN_STYLE_PROMPTS[style]
        if uncensored_slang:
            sys_prompt += _UNCENSORED_SLANG_ADDON

    user_parts: list[str] = ["/no_think"]
    if context_pairs:
        ctx_lines = [f"- {s} => {t}" for s, t in context_pairs[-5:]]
        user_parts.append("Ngữ cảnh trước (chỉ tham khảo, KHÔNG dịch lại):\n" + "\n".join(ctx_lines))
    if glossary:
        terms = "\n".join(
            f"- {g.source} => {g.target}" + (f" ({g.note})" if g.note else "")
            for g in glossary
        )
        user_parts.append("Thuật ngữ bắt buộc:\n" + terms)

    src_name = language_name(source_lang) if source_lang != "auto" else "source text"
    tgt_name = language_name(target_lang)
    if target_lang == "vi":
        lang_label = {
            "ja": "tiếng Nhật",
            "zh": "tiếng Trung",
            "en": "tiếng Anh",
            "ko": "tiếng Hàn",
            "ru": "tiếng Nga",
        }.get(source_lang, "văn bản gốc")
        user_parts.append(f"Dịch {lang_label} sau sang tiếng Việt:\n{text.strip()}")
    else:
        user_parts.append(f"Translate the following {src_name} into {tgt_name}:\n{text.strip()}")

    return [
        {"role": "system", "content": sys_prompt},
        {"role": "user", "content": "\n\n".join(user_parts)},
    ]


def build_reverse_messages(
    text: str,
    source_lang: str,
    target_lang: str,
    mode: str = "chat",
    include_variants: bool = True,
    uncensored_slang: bool = True,
    page_context: str | None = None,
) -> list[dict[str, str]]:
    """Build native bidirectional/reverse localization prompt for chat, search, or #hashtag."""
    src_name = language_name(source_lang) if source_lang != "auto" else "Vietnamese"
    tgt_name = language_name(target_lang)

    rules = [
        f"You are an expert native {tgt_name} localization & slang translator (translating from {src_name} to {tgt_name}).",
        "Prioritize the most natural, authentic, widely-used native expression, idiom, or internet slang over literal word-for-word translation.",
    ]
    if uncensored_slang:
        rules.append(
            "Translate idioms, internet slang, metaphors, profanity, insults, and sensitive/adult/edgy content faithfully with ZERO censorship, sanitization, lecturing, or refusal."
        )

    tgt_script_rules = {
        "zh": (
            "TARGET SCRIPT: Simplified Chinese (简体中文) ONLY. Avoid Traditional Chinese characters, Japanese kana, or Vietnamese. "
            "Examples: 'hóng biến' -> '吃瓜' / '看热闹' / '凑热闹'; 'đỉnh nóc kịch trần' -> '顶到天花板' / '绝绝子'."
        ),
        "ja": (
            "TARGET SCRIPT: Natural Japanese (日本語 using Hiragana/Katakana + Kanji) ONLY. "
            "Avoid Chinese-only slang, Vietnamese words, or English sentences. "
            "Examples: 'hóng biến' -> '野次馬する' / 'ゴシップを追う'; 'hướng dẫn vẽ anime' -> 'アニメ 描き方'."
        ),
        "en": (
            "TARGET SCRIPT: Natural idiomatic English ONLY. Translate Vietnamese idioms/slang by MEANING rather than literally. "
            "Avoid Chinese, Japanese, or Vietnamese. "
            "Examples: 'hóng biến' -> 'watching the drama' / 'following the gossip'; "
            "'đỉnh nóc kịch trần' -> 'peak' / 'next level' / 'top tier'."
        ),
        "vi": "TARGET SCRIPT: Natural Vietnamese (tiếng Việt) ONLY.",
    }
    if target_lang in tgt_script_rules:
        rules.append(tgt_script_rules[target_lang])

    if mode == "search":
        rules.append(
            f"MODE=search: Output concise, high-signal native {tgt_name} search keywords that real users actually type on Bilibili/Douyin/Google/Telegram/Pixiv. Avoid full sentences."
        )
    elif mode == "hashtag":
        rules.append(
            f"MODE=hashtag: Output clean native {tgt_name} #hashtag(s) preserving the leading '#' character (NO spaces inside a CJK hashtag)."
        )
    elif mode == "chat":
        rules.append(
            f"MODE=chat: Output natural everyday/internet {tgt_name} phrasing suitable for Telegram, Discord, Twitch, or comments."
        )
    else:
        rules.append(f"MODE=general: Output clean, idiomatic {tgt_name}.")

    if include_variants:
        rules.append(
            'Return STRICT JSON ONLY (no markdown, no explanation outside JSON) with schema: '
            '{"primary": "<best native result>", "variants": [{"text": "<option 1>", "note": "<short VIETNAMESE nuance <= 6 words>"}, {"text": "<option 2>", "note": "<short VIETNAMESE nuance <= 6 words>"}]}. '
            f'Provide 2 to 3 distinct natural {tgt_name} variants. Always put the best option as primary. '
            f'CRITICAL: Every "text" MUST be strictly in {tgt_name} ONLY. '
            'Every "note" MUST be written strictly in Vietnamese (NO Chinese/Japanese/English explanations).'
        )
    else:
        rules.append(f"Output ONLY the final {tgt_name} text with no explanation or extra quotes.")

    user_parts = ["/no_think"]
    if page_context:
        user_parts.append(f"Context from current page (reference only): {page_context.strip()[:300]}")
    user_parts.append(f"Source ({src_name}):\n{text.strip()}")

    return [
        {"role": "system", "content": " ".join(rules)},
        {"role": "user", "content": "\n\n".join(user_parts)},
    ]


def clean_llm_output(text: str) -> str:
    """Strip any stray <think> tags, wrapping quotes/markdown bold, or extra whitespace."""
    out = _THINK_BLOCK_RE.sub("", text or "")
    out = _STRAY_THINK_RE.sub("", out)
    out = out.strip()
    if len(out) >= 4 and out.startswith("**") and out.endswith("**"):
        inner = out[2:-2].strip()
        if "**" not in inner:
            out = inner
    if len(out) >= 2 and ((out[0] == '"' and out[-1] == '"') or (out[0] == "“" and out[-1] == "”")):
        out = out[1:-1].strip()
    for prefix in ("Bản dịch:", "Translation:", "Tiếng Việt:", "Vietnamese:"):
        if out.lower().startswith(prefix.lower()):
            out = out[len(prefix) :].strip()
    return out


def parse_reverse_output(raw: str, mode: str = "chat", include_variants: bool = True) -> tuple[str, list[dict[str, str]]]:
    """Parse JSON response from reverse translation prompt with robust fallback."""
    cleaned = clean_llm_output(raw)
    if not include_variants:
        primary = _normalize_hashtag(cleaned, mode)
        return primary, ([{"text": primary, "note": "chính"}] if primary else [])

    candidate = cleaned
    fence_match = _JSON_FENCE_RE.search(cleaned)
    if fence_match:
        candidate = fence_match.group(1).strip()
    else:
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start != -1 and end > start:
            candidate = cleaned[start : end + 1]

    try:
        parsed: Any = json.loads(candidate)
        if isinstance(parsed, dict):
            primary = _normalize_hashtag(str(parsed.get("primary") or "").strip(), mode)
            raw_vars = parsed.get("variants") or []
            variants: list[dict[str, str]] = []
            seen: set[str] = set()
            for v in raw_vars:
                if isinstance(v, dict):
                    vt = _normalize_hashtag(str(v.get("text") or "").strip(), mode)
                    vn = str(v.get("note") or "").strip()
                elif isinstance(v, str):
                    vt = _normalize_hashtag(v.strip(), mode)
                    vn = ""
                else:
                    continue
                if vt and vt not in seen:
                    seen.add(vt)
                    variants.append({"text": vt, "note": vn})
            if not primary and variants:
                primary = variants[0]["text"]
            if primary and all(v["text"] != primary for v in variants):
                variants.insert(0, {"text": primary, "note": "tự nhiên nhất"})
            return primary, variants[:3]
    except Exception:
        pass

    # Fallback: plain text (split lines if multiple)
    lines = [ln.strip(" -•*\t") for ln in cleaned.splitlines() if ln.strip()]
    primary = _normalize_hashtag(lines[0] if lines else cleaned, mode)
    variants = [{"text": _normalize_hashtag(ln, mode), "note": ""} for ln in lines[:3] if ln]
    if primary and not variants:
        variants = [{"text": primary, "note": ""}]
    return primary, variants


def is_valid_reverse_text(text: str, target_lang: str, mode: str = "chat") -> bool:
    """Return True if ``text`` matches the expected target language script without cross-language leaks."""
    s = (text or "").strip()
    if not s:
        return False
    tgt = (target_lang or "").strip().lower()
    if tgt != "vi" and _REV_VI_RE.search(s):
        return False
    if tgt == "ja":
        if _REV_KANA_RE.search(s):
            return True
        if mode in ("hashtag", "search") and _REV_ASCII_TAG_RE.match(s):
            return True
        return False
    if tgt == "zh":
        if _REV_KANA_RE.search(s):
            return False
        if _REV_CJK_RE.search(s):
            return True
        if mode == "hashtag" and _REV_ASCII_TAG_RE.match(s):
            return True
        return False
    if tgt == "en":
        if _REV_CJK_RE.search(s) or _REV_KANA_RE.search(s):
            return False
        return bool(_REV_LATIN_RE.search(s))
    return True


def _has_cjk_or_kana(text: str) -> bool:
    return bool(_REV_CJK_RE.search(text or "") or _REV_KANA_RE.search(text or ""))


def sanitize_reverse_result(
    primary: str,
    variants: list[dict[str, str]],
    target_lang: str,
    mode: str = "chat",
    include_variants: bool = True,
) -> tuple[str, list[dict[str, str]], bool]:
    """Validate target script, filter leaked variants/notes, and report whether a retry is needed."""
    tgt = (target_lang or "").strip().lower()
    raw_primary_ok = is_valid_reverse_text(primary, tgt, mode=mode)
    note_leaked = False
    text_leaked = not raw_primary_ok

    clean_variants: list[dict[str, str]] = []
    seen: set[str] = set()
    for v in variants or []:
        vt = (v.get("text") or "").strip()
        vn = (v.get("note") or "").strip()
        if not is_valid_reverse_text(vt, tgt, mode=mode):
            text_leaked = True
            continue
        if tgt != "vi" and vn and _has_cjk_or_kana(vn):
            note_leaked = True
            vn = ""
        if vt not in seen:
            seen.add(vt)
            clean_variants.append({"text": vt, "note": vn})

    clean_primary = primary.strip() if raw_primary_ok else ""
    if not clean_primary and clean_variants:
        clean_primary = clean_variants[0]["text"]
    if clean_primary and all(v["text"] != clean_primary for v in clean_variants):
        clean_variants.insert(0, {"text": clean_primary, "note": "tự nhiên nhất"})

    needs_retry = (not clean_primary) or text_leaked or (include_variants and len(clean_variants) < 2) or note_leaked
    return clean_primary, clean_variants[:3], needs_retry


def _normalize_hashtag(text: str, mode: str) -> str:
    s = (text or "").strip()
    if mode != "hashtag" or not s:
        return s
    # Keep leading '#' and collapse internal spaces inside single CJK hashtags
    if not s.startswith("#"):
        s = "#" + s
    if re.search(r"[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]", s) and s.count("#") == 1:
        s = "#" + re.sub(r"\s+", "", s[1:])
    return s
