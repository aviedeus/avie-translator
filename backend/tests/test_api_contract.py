"""Unit & API contract tests verifying 100% adherence to PROTOCOL.md."""

from __future__ import annotations

import base64
from pathlib import Path
from unittest.mock import AsyncMock, patch

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.capture.frame_diff import FrameStabilityGate
from app.capture.motion_detector import TemporalMotionDetector
from app.history import HistoryStore
from app.main import create_app
from app.manga.pipeline import _compute_slices
from app.translate.context import DialogueContext, GlossaryManager
from app.translate.lang_detect import detect_language, extract_hashtags
from app.translate.prompts import (
    build_hymt_messages,
    build_qwen_messages,
    build_reverse_messages,
    clean_llm_output,
    parse_reverse_output,
)


def _make_b64_png(w: int = 320, h: int = 120, color: tuple[int, int, int] = (20, 20, 20)) -> str:
    img = np.full((h, w, 3), color, dtype=np.uint8)
    cv2.putText(img, "HELLO WORLD", (20, 70), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (255, 255, 255), 2)
    ok, buf = cv2.imencode(".png", img)
    assert ok
    return base64.b64encode(buf.tobytes()).decode("ascii")


def test_lang_detect():
    assert detect_language("こんにちは世界") == "ja"
    assert detect_language("你好世界") == "zh"
    assert detect_language("Hello everyone") == "en"
    assert detect_language("안녕하세요") == "ko"
    assert detect_language("Привет мир") == "ru"
    assert detect_language("Xin chào các bạn") == "vi"
    assert detect_language("Bonjour tout le monde") == "fr"
    assert detect_language("Guten Morgen zusammen") == "de"
    assert detect_language("Hola, muchas gracias") == "es"
    assert detect_language("Hello", hint="fr") == "fr"


def test_hashtag_extraction_and_reverse_prompts():
    tags = extract_hashtags("Tutorial #人工智能 #anime_art #trítuệnhântạo #人工智能")
    assert tags == ["#人工智能", "#anime_art", "#trítuệnhântạo"]

    chat_msgs = build_reverse_messages("hóng biến", "vi", "zh", mode="chat", include_variants=True, uncensored_slang=True)
    assert "/no_think" in chat_msgs[1]["content"]
    assert "ZERO censorship" in chat_msgs[0]["content"]
    assert "STRICT JSON" in chat_msgs[0]["content"]

    search_msgs = build_reverse_messages("hướng dẫn vẽ anime", "vi", "zh", mode="search", include_variants=False)
    assert "MODE=search" in search_msgs[0]["content"]

    tag_msgs = build_reverse_messages("#trí tuệ nhân tạo", "vi", "zh", mode="hashtag", include_variants=False)
    assert "MODE=hashtag" in tag_msgs[0]["content"]

    p, vs = parse_reverse_output('```json\n{"primary":"吃瓜","variants":[{"text":"吃瓜","note":"slang"},{"text":"看热闹","note":"đời thường"}]}\n```', mode="chat", include_variants=True)
    assert p == "吃瓜"
    assert len(vs) == 2

    p_tag, _ = parse_reverse_output("# 人工智能", mode="hashtag", include_variants=False)
    assert p_tag == "#人工智能"


def test_hymt_and_qwen_prompts():
    g = GlossaryManager(Path("v:/game/translator/backend/tests/_tmp_gloss.json"))
    hits = g.match_entries("师兄你好")
    assert any(h.target == "sư huynh" for h in hits)

    zh_msgs = build_hymt_messages("师兄你好", "zh", glossary=hits, context_pairs=[("你好", "Xin chào")])
    assert "参考下面的翻译：" in zh_msgs[0]["content"]
    assert "参考上面的信息，把下面的文本翻译为越南语，注意不需要翻译上文，也不要额外解释：" in zh_msgs[0]["content"]

    en_msgs = build_hymt_messages("Hello world", "en")
    assert "Translate the following segment into Vietnamese, without additional explanation." in en_msgs[0]["content"]

    q_msgs = build_qwen_messages("お前はもう死んでいる", "ja", tamkun_style="auto", is_manga=True)
    assert "/no_think" in q_msgs[1]["content"]
    assert "Tamkun" in q_msgs[0]["content"]

    assert clean_llm_output('<think>\nreasoning\n</think>\n"Xin chào"') == "Xin chào"
    g._path.unlink(missing_ok=True)


def test_dialogue_context_rolling_5():
    ctx = DialogueContext(max_pairs=5)
    for i in range(8):
        ctx.add(f"s{i}", f"t{i}")
    pairs = ctx.get_pairs()
    assert len(pairs) == 5
    assert pairs[0] == ("s3", "t3")
    assert pairs[-1] == ("s7", "t7")
    ctx.clear()
    assert ctx.get_pairs() == []


def test_frame_stability_and_motion_detector():
    gate = FrameStabilityGate(stability_ms=100, dedup_ratio=88.0)
    a = np.zeros((100, 200, 3), dtype=np.uint8)
    assert gate.should_run_ocr(a, now=0.0) is True
    b = a.copy()
    cv2.rectangle(b, (20, 20), (180, 80), (255, 255, 255), 3)
    assert gate.should_run_ocr(b, now=0.05) is False
    assert gate.should_run_ocr(b, now=0.20) is True

    gate.update_cache("v1", "Hello everyone", [])
    assert gate.is_duplicate_text("v1", "Hello everyone!") is True
    assert gate.is_duplicate_text("v1", "Completely different sentence") is False

    det = TemporalMotionDetector()
    for i in range(4):
        frame = np.zeros((360, 640, 3), dtype=np.uint8)
        x = 120 + i * 24
        cv2.rectangle(frame, (x, 80), (x + 260, 280), (220, 220, 220), -1)
        rect, conf = det.update(frame)
    assert rect is not None and len(rect) == 4 and conf > 0.3


def test_webtoon_slicing():
    assert _compute_slices(1200, 800, True) == [(0, 1200)]
    slices = _compute_slices(4000, 800, True)
    assert len(slices) >= 3
    assert slices[0][0] == 0
    assert slices[-1][1] == 4000


def test_history_srt_txt_export():
    h = HistoryStore()
    h.add("audio", "en", "Hello", "Xin chào", ts=100.0, end_ts=102.0)
    srt = h.export("srt")
    assert "00:00:00,000 --> 00:00:02,000" in srt
    assert "Xin chào" in srt
    txt = h.export("txt")
    assert "Hello -> Xin chào" in txt


def test_rest_and_ws_contract():
    app = create_app()
    state = app.state.livesub
    # Mock heavy GPU/audio engines for fast unit contract verification
    state.translator.translate_batch = AsyncMock(
        side_effect=lambda texts, **kw: ([f"VI:{t}" for t in texts], ["en"] * len(texts), 12)
    )
    state.translator.translate_reverse = AsyncMock(
        return_value=(
            "吃瓜",
            [{"text": "吃瓜", "note": "slang phổ biến"}, {"text": "看热闹", "note": "đời thường"}],
            "zh",
            45,
        )
    )
    state.ocr.recognize_blocks = lambda bgr: (
        [
            {
                "id": "b1",
                "bbox": [10, 20, 120, 30],
                "bbox_norm": [0.03125, 0.16667, 0.375, 0.25],
                "original": "Hello world",
                "translated": "",
                "bg_color": [20, 20, 20, 220],
                "text_color": [255, 255, 255],
                "confidence": 0.96,
            }
        ],
        18,
    )
    state.manga.process_page = AsyncMock(
        return_value={
            "page_id": "p-01",
            "width": 320,
            "height": 120,
            "inpainted_image_base64": _make_b64_png(),
            "inpainted_mime": "image/jpeg",
            "bubbles": [
                {
                    "id": "m1",
                    "bbox": [10, 10, 100, 120],
                    "orientation": "vertical",
                    "original": "お前はもう死んでいる",
                    "translated": "Ngươi đã chết rồi.",
                    "is_solid_bg": True,
                    "bg_color": [255, 255, 255],
                    "text_color": [15, 15, 15],
                    "inpaint_method": "solid_fill",
                }
            ],
            "latency_ms": {"detect": 20, "ocr": 30, "inpaint": 5, "translate": 40, "total": 95},
        }
    )

    with TestClient(app) as client:
        # Health
        r = client.get("/api/health")
        assert r.status_code == 200
        h = r.json()
        for key in ("status", "offline_locked", "active_llm", "active_asr", "autopilot_enabled", "vram_used_mb", "vram_total_mb", "last_error", "fallback_active"):
            assert key in h

        # CORS Private Network Access (PNA) preflight OPTIONS
        opt = client.options(
            "/api/web/translate_batch",
            headers={
                "Origin": "chrome-extension://abcdef123456",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
                "Access-Control-Request-Private-Network": "true",
            },
        )
        assert opt.status_code == 200, f"Unexpected preflight status {opt.status_code}: {opt.text}"
        assert opt.headers.get("access-control-allow-private-network") == "true"

        # Config (including new v2 fields)
        c = client.get("/api/config").json()
        assert c["target_lang"] == "vi"
        assert c["manga_translation_model"] == "hy-mt-1.8b"
        assert c["reverse_model"] == "qwen3-8b-abliterated"
        assert c["reverse_target_lang"] == "auto"
        assert c["web_bilingual_mode"] is False
        assert c["uncensored_slang_mode"] is True
        c2 = client.post("/api/config", json={"video_preset": "ultra_light", "web_bilingual_mode": True}).json()
        assert c2["translation_model"] == "nllb-600m"
        assert c2["web_bilingual_mode"] is True
        # Restore default
        client.post("/api/config", json={"video_preset": "livestream_fast", "web_bilingual_mode": False, "offline_locked": True})

        # Autopilot
        ap = client.post("/api/autopilot/toggle", json={"enabled": True, "context_hint": "browser"}).json()
        assert ap["autopilot_enabled"] is True

        # Audio devices
        devs = client.get("/api/audio/devices").json()
        assert "devices" in devs and isinstance(devs["devices"], list)

        # Video OCR + dedup
        b64 = _make_b64_png()
        v1 = client.post("/api/video/ocr", json={"image_base64": b64, "frame_id": "f1", "video_id": "test-v1"}).json()
        assert v1["changed"] is True
        assert v1["blocks"][0]["translated"] == "VI:Hello world"
        v2 = client.post("/api/video/ocr", json={"image_base64": b64, "frame_id": "f2", "video_id": "test-v1"}).json()
        assert v2["changed"] is False

        # Manga translate
        m = client.post("/api/manga/translate", json={"image_base64": b64, "page_id": "p-01"}).json()
        assert m["page_id"] == "p-01"
        assert m["bubbles"][0]["inpaint_method"] == "solid_fill"

        # Web batch (+ hashtags_orig extraction)
        wb = client.post(
            "/api/web/translate_batch",
            json={"items": [{"id": "n1", "text": "Chapter 42: The Awakening #action #漫画"}]},
        ).json()
        assert wb["items"][0]["translated"] == "VI:Chapter 42: The Awakening #action #漫画"
        assert wb["items"][0]["hashtags_orig"] == ["#action", "#漫画"]

        # Reverse native slang endpoint
        rev = client.post(
            "/api/translate/reverse",
            json={"text": "hóng biến", "source_lang": "vi", "target_lang": "zh", "mode": "chat", "include_variants": True},
        ).json()
        assert rev["primary"] == "吃瓜"
        assert rev["bilingual_text"] == "hóng biến\n吃瓜"
        assert rev["target_lang"] == "zh"
        assert rev["model_used"] == "qwen3-8b-abliterated"
        assert len(rev["variants"]) == 2

        # Glossary
        g = client.get("/api/glossary").json()
        assert "active_profile" in g and "profiles" in g
        g["profiles"]["testprof"] = [{"source": "宗主", "target": "tông chủ", "note": ""}]
        g["active_profile"] = "testprof"
        gs = client.post("/api/glossary", json=g).json()
        assert "testprof" in gs["profiles"]
        gd = client.delete("/api/glossary/testprof").json()
        assert "testprof" not in gd["profiles"]

        # Context clear
        assert client.post("/api/context/clear").json()["status"] == "cleared"

        # History & export (+ hashtags_orig field)
        hist = client.get("/api/history").json()
        assert len(hist["entries"]) >= 1
        assert "hashtags_orig" in hist["entries"][0]
        srt = client.get("/api/history/export?format=srt")
        assert srt.status_code == 200 and "text/plain" in srt.headers["content-type"]

        # Models status (12 packs incl qwen3-8b-abliterated)
        ms = client.get("/api/models/status").json()
        assert "models" in ms and len(ms["models"]) >= 12
        assert any(m["id"] == "qwen3-8b-abliterated" for m in ms["models"])

        # WebSocket ping/pong & initial autopilot_state
        with client.websocket_connect("/ws") as ws:
            init_msg = ws.receive_json()
            assert init_msg["type"] == "autopilot_state"
            ws.send_json({"type": "ping"})
            pong = ws.receive_json()
            assert pong["type"] == "pong"


@pytest.mark.asyncio
async def test_llama_oom_auto_fallback_to_nllb_and_recovery():
    """Verify llama bad allocation falls back cleanly to NLLB-600M and resets on recovery."""
    g = GlossaryManager(Path("v:/game/translator/backend/tests/_tmp_gloss_fb.json"))
    ctx = DialogueContext(max_pairs=5)
    from app.translate.router import TranslationRouter

    router = TranslationRouter(g, ctx)
    try:
        with patch.object(
            router.llama,
            "chat_complete",
            new=AsyncMock(side_effect=RuntimeError("llama-server exited early (code=1, hy-mt-1.8b): error loading model vocabulary: bad allocation")),
        ), patch.object(
            router.llama,
            "stop",
            new=AsyncMock(),
        ), patch.object(
            router.nllb,
            "translate_batch",
            return_value=["Trang chủ", "Thẻ phổ biến"],
        ) as mock_nllb_batch, patch.object(
            router.nllb,
            "translate",
            return_value="吃瓜",
        ):
            outs, langs, _ = await router.translate_batch(
                ["首页", "热门标签"],
                model_id="hy-mt-1.8b",
                source_lang="auto",
                target_lang="vi",
            )
            assert outs == ["Trang chủ", "Thẻ phổ biến"]
            assert langs == ["zh", "zh"]
            assert mock_nllb_batch.call_count == 1
            assert router.fallback_active is True
            assert router.active_model == "nllb-600m"
            assert router.last_error is not None and "bad allocation" in router.last_error

            # While in cooldown, reverse translation also stays smoothly on NLLB
            primary, variants, tgt, _ = await router.translate_reverse(
                "hóng biến", model_id="qwen3-8b-abliterated", source_lang="vi", target_lang="zh", mode="chat"
            )
            assert primary == "吃瓜"
            assert tgt == "zh"
            assert router.last_model_used == "nllb-600m"
            assert len(variants) == 1

        # Simulate cooldown expired and llama healthy again -> error/fallback reset
        router.llama.clear_error()
        with patch.object(
            router.llama,
            "chat_complete",
            new=AsyncMock(return_value="Trang chủ"),
        ):
            tr, _, _ = await router.translate_one("首页", model_id="hy-mt-1.8b", source_lang="zh", target_lang="vi")
            assert tr == "Trang chủ"
            assert router.fallback_active is False
            assert router.last_error is None
            assert router.last_model_used == "hy-mt-1.8b"
    finally:
        await router.llama.close()
        g._path.unlink(missing_ok=True)


def test_subtitle_only_filtering_and_tight_merging():
    from app.ocr.rapid_engine import OcrLine, RapidOcrEngine

    eng = RapidOcrEngine()
    synthetic = np.zeros((720, 1280, 3), dtype=np.uint8)
    fake_lines = [
        # Giant calligraphy art in the center -> MUST be rejected (> 11.5% height)
        OcrLine(text="Sau khi", bbox=(360, 160, 560, 180), confidence=0.95),
        # Top promo URL watermark -> MUST be rejected (URL/domain + above lower band)
        OcrLine(text="黄果短剧 hgai51.com", bbox=(320, 40, 420, 38), confidence=0.97),
        # Top-right YouTube card -> MUST be rejected
        OcrLine(text="Đăng ký kênh để xem thêm", bbox=(1010, 30, 240, 48), confidence=0.96),
        # Lower-band promo URL -> MUST be rejected even inside lower band
        OcrLine(text="访问 huangguoai.com 观看更多", bbox=(320, 510, 520, 32), confidence=0.96),
        # Bottom-right tiny "AI生成" watermark -> MUST be rejected
        OcrLine(text="AI生成", bbox=(1120, 620, 90, 28), confidence=0.95),
        # Already-Vietnamese text in lower band -> MUST be rejected
        OcrLine(text="Phiên bản cảm động nhất", bbox=(420, 500, 420, 34), confidence=0.94),
        # Actual 2-line Chinese subtitle at the bottom -> MUST be kept and merged tightly
        OcrLine(text="我走后你会不会想起我", bbox=(380, 590, 520, 36), confidence=0.97),
        OcrLine(text="也许爱让此刻变成灰色", bbox=(390, 632, 500, 34), confidence=0.96),
    ]
    with patch.object(eng, "recognize", return_value=(fake_lines, 12)):
        blocks, ms = eng.recognize_blocks(synthetic, subtitle_only=True)
    assert ms == 12
    assert len(blocks) == 1
    blk = blocks[0]
    assert "我走后" in blk["original"] and "也许爱" in blk["original"]
    assert blk["bbox_norm"][1] >= 0.58
    assert blk["bbox_norm"][3] <= 0.16
    assert blk["bbox_norm"][2] * blk["bbox_norm"][3] <= 0.22


def test_dual_language_hardsub_collapse_and_latin_noise_rejection():
    from app.ocr.rapid_engine import OcrLine, RapidOcrEngine

    eng = RapidOcrEngine()
    # Cropped lower strip (y: 0.55..0.96 -> span=0.41)
    strip = np.zeros((295, 720, 3), dtype=np.uint8)
    fake_lines = [
        # Tiny fragmented Latin cover art noise -> MUST be rejected
        OcrLine(text="Ho u", bbox=(280, 120, 56, 26), confidence=0.90),
        OcrLine(text="w o", bbox=(240, 140, 42, 24), confidence=0.88),
        OcrLine(text="en", bbox=(330, 210, 34, 24), confidence=0.85),
        # Stacked dual-language hardsub: ZH above + EN below
        OcrLine(text="厨房那几个碗也顺手洗一下", bbox=(120, 140, 480, 36), confidence=0.97),
        OcrLine(text="Wash the dishes in the kitchen while you're at it.", bbox=(100, 184, 520, 32), confidence=0.95),
    ]
    with patch.object(eng, "recognize", return_value=(fake_lines, 14)):
        blocks_zh, ms = eng.recognize_blocks(
            strip, subtitle_only=True, crop_y_range=(0.55, 0.96), source_lang="auto"
        )
    assert ms == 14
    assert len(blocks_zh) == 1
    blk = blocks_zh[0]
    assert blk["original"] == "厨房那几个碗也顺手洗一下"
    # Unified cover bbox spans BOTH the ZH line (y=140) and EN line (y=184+32=216)
    assert blk["bbox"][1] == 140
    assert blk["bbox"][1] + blk["bbox"][3] == 216
    assert blk["bbox"][0] == 100
    assert blk["bbox"][0] + blk["bbox"][2] == 620
    # Mapped back to full-frame normalized coordinates
    expected_ny = round(0.55 + (140 / 295) * 0.41, 5)
    expected_nh = round((76 / 295) * 0.41, 5)
    assert abs(blk["bbox_norm"][1] - expected_ny) < 1e-4
    assert abs(blk["bbox_norm"][3] - expected_nh) < 1e-4

    # When user explicitly selects English, keep the English text but still cover both lines
    with patch.object(eng, "recognize", return_value=(fake_lines, 14)):
        blocks_en, _ = eng.recognize_blocks(
            strip, subtitle_only=True, crop_y_range=(0.55, 0.96), source_lang="en"
        )
    assert len(blocks_en) == 1
    assert "Wash the dishes" in blocks_en[0]["original"]
    assert blocks_en[0]["bbox"] == blk["bbox"]


@pytest.mark.asyncio
async def test_hallucination_guard_and_lru_cache():
    from app.translate.prompts import is_likely_hallucination
    from app.translate.router import TranslationRouter

    assert is_likely_hallucination("English", "Blue -> Màu xanh\nRed -> Màu đỏ") is True
    assert is_likely_hallucination("A -> B", "A -> B") is False
    assert is_likely_hallucination("Hi", "x" * 100) is True
    assert is_likely_hallucination("English", "Tiếng Anh") is False

    g = GlossaryManager(Path("v:/game/translator/backend/tests/_tmp_gloss_hg.json"))
    ctx = DialogueContext(max_pairs=5)
    ctx.add("Blue", "Màu xanh")
    router = TranslationRouter(g, ctx)
    try:
        mock_chat = AsyncMock(
            side_effect=[
                "Blue -> Màu xanh\nEnglish -> Tiếng Anh",
                "Tiếng Anh",
            ]
        )
        with patch.object(router.llama, "chat_complete", new=mock_chat):
            outs, _, _ = await router.translate_batch(
                ["English"], model_id="hy-mt-1.8b", source_lang="auto", target_lang="vi", use_context=False
            )
            assert outs == ["Tiếng Anh"]
            assert mock_chat.call_count == 2  # initial hallucination + 1 clean retry

            # Second identical call MUST hit LRU cache without calling llama again
            outs2, _, ms2 = await router.translate_batch(
                ["English"], model_id="hy-mt-1.8b", source_lang="auto", target_lang="vi", use_context=False
            )
            assert outs2 == ["Tiếng Anh"]
            assert ms2 < 50
            assert mock_chat.call_count == 2
    finally:
        await router.llama.close()
        g._path.unlink(missing_ok=True)


def test_audio_start_idempotent_and_latest_endpoint():
    app = create_app()
    state = app.state.livesub
    with TestClient(app) as client:
        r = client.get("/api/audio/latest")
        assert r.status_code == 200
        data = r.json()
        assert set(("running", "asr_engine", "last_error", "subtitle")).issubset(data.keys())
        assert data["running"] is False
        assert data["subtitle"] is None

        # Simulate active external overlay -> browser audio stop keeps it running
        with patch.object(type(state.external_video), "is_running", new_callable=lambda: property(lambda _s: True)):
            st = client.post("/api/audio/stop?source=browser")
            assert st.status_code == 200
            assert st.json()["status"] == "kept_for_external"

        # Normal stop succeeds
        st2 = client.post("/api/audio/stop")
        assert st2.status_code == 200
        assert st2.json()["status"] == "stopped"


def test_dual_language_overlap_survives_nms():
    """Exact 640px JPEG strip overlap geometry (inter/min_area=0.167 > 0.15) must NOT drop EN line."""
    from app.ocr.rapid_engine import OcrLine, RapidOcrEngine

    eng = RapidOcrEngine()
    strip = np.zeros((147, 640, 3), dtype=np.uint8)
    fake_lines = [
        OcrLine(text="厨房那几个碗也顺手洗一下", bbox=(197, 76, 247, 27), confidence=0.998),
        OcrLine(text="Wash the dishes in the kitchen while you're at it.", bbox=(155, 99, 329, 18), confidence=0.978),
    ]
    with patch.object(eng, "recognize", return_value=(fake_lines, 10)):
        blks_auto, _ = eng.recognize_blocks(strip, subtitle_only=True, crop_y_range=(0.55, 0.96), source_lang="auto")
    assert len(blks_auto) == 1
    assert blks_auto[0]["original"] == "厨房那几个碗也顺手洗一下"
    assert blks_auto[0]["bbox"] == [155, 76, 329, 41]

    with patch.object(eng, "recognize", return_value=(fake_lines, 10)):
        blks_en, _ = eng.recognize_blocks(strip, subtitle_only=True, crop_y_range=(0.55, 0.96), source_lang="en")
    assert len(blks_en) == 1
    assert "Wash the dishes" in blks_en[0]["original"]
    assert blks_en[0]["bbox"] == [155, 76, 329, 41]

    # Same-script duplicate overlap MUST still be suppressed by NMS
    dup_lines = [
        OcrLine(text="厨房那几个碗也顺手洗一下", bbox=(197, 76, 247, 27), confidence=0.998),
        OcrLine(text="厨房那几个碗也顺手洗一下", bbox=(199, 80, 245, 25), confidence=0.800),
    ]
    with patch.object(eng, "recognize", return_value=(dup_lines, 10)):
        blks_dup, _ = eng.recognize_blocks(strip, subtitle_only=True, crop_y_range=(0.55, 0.96), source_lang="auto")
    assert len(blks_dup) == 1
    assert blks_dup[0]["confidence"] == 0.998


def test_sensevoice_english_lang_override():
    from app.asr.engines import SenseVoiceEngine

    class _FakeRes:
        def __init__(self, text: str, lang: str) -> None:
            self.text = text
            self.lang = lang

    class _FakeStream:
        def __init__(self, res: _FakeRes) -> None:
            self.result = res

        def accept_waveform(self, _sr: int, _wav: np.ndarray) -> None:
            pass

    class _FakeRec:
        def __init__(self, text: str, lang: str) -> None:
            self._res = _FakeRes(text, lang)

        def create_stream(self) -> _FakeStream:
            return _FakeStream(self._res)

        def decode_stream(self, _s: _FakeStream) -> None:
            pass

    audio = np.zeros(16000, dtype=np.float32)
    eng = SenseVoiceEngine()
    eng._load = lambda: None  # type: ignore[method-assign]

    eng._recognizer = _FakeRec("<|zh|>HELLO EVERYONE WELCOME TO THE LIVESTREAM", "<|zh|>")
    txt, lang, _ = eng.transcribe(audio, 16000)
    assert txt == "HELLO EVERYONE WELCOME TO THE LIVESTREAM"
    assert lang == "en"

    eng._recognizer = _FakeRec("<|zh|>今日はいい天気ですね", "<|zh|>")
    _, lang_ja, _ = eng.transcribe(audio, 16000)
    assert lang_ja == "ja"

    eng._recognizer = _FakeRec("<|zh|>今天天气很好", "<|zh|>")
    _, lang_zh, _ = eng.transcribe(audio, 16000)
    assert lang_zh == "zh"


def test_full_region_roi_ocr_skips_vietnamese_and_keeps_columns_separate():
    from app.ocr.rapid_engine import OcrLine, RapidOcrEngine

    eng = RapidOcrEngine()
    img = np.zeros((900, 1200, 3), dtype=np.uint8)
    fake_lines = [
        # Top chat message in right pane -> MUST be kept (not discarded by 58% video band!)
        OcrLine(text="打赏群！限时优惠！", bbox=(420, 80, 300, 30), confidence=0.97),
        # Second line of same message -> merged with first
        OcrLine(text="加入会员带你进入世界", bbox=(420, 118, 320, 30), confidence=0.96),
        # Timestamp -> skipped
        OcrLine(text="12:48 AM", bbox=(680, 152, 70, 18), confidence=0.94),
        # Already Vietnamese UI label -> skipped when skip_vietnamese=True
        OcrLine(text="Hãy viết một thông điệp đi...", bbox=(420, 840, 260, 26), confidence=0.95),
        # Separate left sidebar item -> must NOT merge horizontally with right chat pane
        OcrLine(text="马碧修仙群", bbox=(60, 80, 160, 28), confidence=0.96),
    ]
    with patch.object(eng, "recognize", return_value=(fake_lines, 15)):
        blocks, _ = eng.recognize_blocks(img, subtitle_only=False, source_lang="auto", skip_vietnamese=True)
    texts = [b["original"] for b in blocks]
    assert len(blocks) == 2
    assert any("打赏群" in t and "加入会员" in t for t in texts)
    assert any("马碧修仙群" in t for t in texts)
    assert not any("12:48" in t or "Hãy viết" in t for t in texts)


@pytest.mark.asyncio
async def test_reverse_slang_target_script_validation_and_retry():
    from app.translate.prompts import is_valid_reverse_text, sanitize_reverse_result
    from app.translate.router import TranslationRouter

    # Prompts must NOT contaminate JA/EN with Chinese example 吃瓜
    ja_msgs = build_reverse_messages("hóng biến", "vi", "ja", mode="chat", include_variants=True)
    assert "野次馬する" in ja_msgs[0]["content"]
    assert "吃瓜" not in ja_msgs[0]["content"]
    assert "Avoid Chinese-only" in ja_msgs[0]["content"]
    en_msgs = build_reverse_messages("đỉnh nóc kịch trần", "vi", "en", mode="chat", include_variants=True)
    assert "吃瓜" not in en_msgs[0]["content"]
    assert "next level" in en_msgs[0]["content"]

    assert is_valid_reverse_text("吃瓜", "ja", mode="chat") is False
    assert is_valid_reverse_text("ゴシップを追う", "ja", mode="chat") is True
    assert is_valid_reverse_text("anime vẽ như thế nào?", "ja", mode="search") is False
    assert is_valid_reverse_text("吃瓜", "zh", mode="chat") is True
    assert is_valid_reverse_text("watching drama", "en", mode="chat") is True
    assert is_valid_reverse_text("hóng biến", "en", mode="chat") is False

    cp, cvs, retry = sanitize_reverse_result(
        "吃瓜",
        [{"text": "吃瓜", "note": "tự nhiên"}, {"text": "hóng biến", "note": "nghe tin"}],
        target_lang="ja",
        mode="chat",
    )
    assert cp == "" and cvs == [] and retry is True

    # CJK notes must be stripped and flagged for retry
    cp_zh, cvs_zh, retry_zh = sanitize_reverse_result(
        "吃瓜",
        [{"text": "吃瓜", "note": "tự nhiên"}, {"text": "看热闹", "note": "强调观看动作"}],
        target_lang="zh",
        mode="chat",
    )
    assert cp_zh == "吃瓜"
    assert cvs_zh[1]["note"] == ""
    assert retry_zh is True

    g = GlossaryManager(Path("v:/game/translator/backend/tests/_tmp_gloss_rev.json"))
    ctx = DialogueContext(max_pairs=5)
    router = TranslationRouter(g, ctx)
    try:
        mock_chat = AsyncMock(
            side_effect=[
                '{"primary":"吃瓜","variants":[{"text":"吃瓜","note":"sai"},{"text":"hóng biến","note":"lộ tiếng Việt"}]}',
                '{"primary":"ゴシップを追う","variants":[{"text":"ゴシップを追う","note":"hóng drama"},{"text":"野次馬する","note":"xem náo nhiệt"}]}',
            ]
        )
        with patch.object(router.llama, "chat_complete", new=mock_chat):
            primary, variants, tgt, _ = await router.translate_reverse(
                "hóng biến",
                model_id="qwen3-8b-abliterated",
                source_lang="vi",
                target_lang="ja",
                mode="chat",
                include_variants=True,
            )
            assert mock_chat.call_count == 2
            assert tgt == "ja"
            assert primary == "ゴシップを追う"
            assert len(variants) == 2
            assert all(is_valid_reverse_text(v["text"], "ja", "chat") for v in variants)
    finally:
        await router.llama.close()
        g._path.unlink(missing_ok=True)
