"""Generate crisp supersampled LiveSub Local logo & multi-size Windows .ico + extension icons."""

from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(r"v:\game\translator")
DESKTOP_ASSETS = ROOT / "desktop" / "assets"
EXT_ICONS = ROOT / "extension" / "icons"

DESKTOP_ASSETS.mkdir(parents=True, exist_ok=True)
EXT_ICONS.mkdir(parents=True, exist_ok=True)

SIZE = 1024


def load_font(candidates: list[str], size: int) -> ImageFont.FreeTypeFont:
    for p in candidates:
        fp = Path(p)
        if fp.exists():
            try:
                return ImageFont.truetype(str(fp), size=size)
            except Exception:
                pass
    return ImageFont.load_default()


def draw_vertical_gradient(
    width: int, height: int, top_rgba: tuple[int, int, int, int], bot_rgba: tuple[int, int, int, int]
) -> Image.Image:
    grad = Image.new("RGBA", (width, height))
    px = grad.load()
    for y in range(height):
        t = y / max(1, height - 1)
        r = int(top_rgba[0] + (bot_rgba[0] - top_rgba[0]) * t)
        g = int(top_rgba[1] + (bot_rgba[1] - top_rgba[1]) * t)
        b = int(top_rgba[2] + (bot_rgba[2] - top_rgba[2]) * t)
        a = int(top_rgba[3] + (bot_rgba[3] - top_rgba[3]) * t)
        for x in range(width):
            px[x, y] = (r, g, b, a)
    return grad


def draw_rounded_gradient_rect(
    canvas: Image.Image,
    box: tuple[int, int, int, int],
    radius: int,
    top_rgba: tuple[int, int, int, int],
    bot_rgba: tuple[int, int, int, int],
    outline: tuple[int, int, int, int] | None = None,
    outline_width: int = 0,
) -> None:
    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    grad = draw_vertical_gradient(w, h, top_rgba, bot_rgba)
    mask = Image.new("L", (w, h), 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle((0, 0, w - 1, h - 1), radius=radius, fill=255)
    canvas.paste(grad, (x0, y0), mask)
    if outline and outline_width > 0:
        d = ImageDraw.Draw(canvas)
        d.rounded_rectangle(box, radius=radius, outline=outline, width=outline_width)


def build_logo() -> Image.Image:
    img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))

    # Subtle outer drop shadow for the main squircle
    shadow = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    sd.rounded_rectangle((46, 56, 978, 988), radius=210, fill=(0, 0, 0, 110))
    img.alpha_composite(shadow)

    # Base obsidian-slate squircle with emerald-jade rim
    draw_rounded_gradient_rect(
        img,
        (46, 40, 978, 972),
        radius=210,
        top_rgba=(20, 31, 52, 255),
        bot_rgba=(10, 14, 24, 255),
        outline=(16, 185, 129, 170),
        outline_width=14,
    )

    # Soft radial emerald glow in bottom-right corner inside the tile
    glow = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    for r, a in [(360, 18), (280, 26), (200, 34), (130, 40)]:
        gd.ellipse((680 - r, 640 - r, 680 + r, 640 + r), fill=(16, 185, 129, a))
    clip_mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(clip_mask).rounded_rectangle((54, 48, 970, 964), radius=202, fill=255)
    img.paste(Image.alpha_composite(img, glow), (0, 0), clip_mask)

    # Top-left source speech tile (slate, bold "文")
    tile1_shadow = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    ImageDraw.Draw(tile1_shadow).rounded_rectangle((146, 168, 564, 576), radius=92, fill=(0, 0, 0, 95))
    img.alpha_composite(tile1_shadow)

    draw_rounded_gradient_rect(
        img,
        (140, 154, 558, 562),
        radius=90,
        top_rgba=(51, 65, 92, 255),
        bot_rgba=(30, 41, 59, 255),
        outline=(148, 163, 184, 150),
        outline_width=8,
    )
    # Little speech tail on top-left tile
    d = ImageDraw.Draw(img)
    d.polygon([(210, 554), (275, 554), (205, 622)], fill=(30, 41, 59, 255))

    cjk_font = load_font(
        [
            r"C:\Windows\Fonts\msyhbd.ttc",
            r"C:\Windows\Fonts\msyh.ttc",
            r"C:\Windows\Fonts\YuGothB.ttc",
            r"C:\Windows\Fonts\simhei.ttf",
            r"C:\Windows\Fonts\arialbd.ttf",
        ],
        258,
    )
    d.text((349, 358), "文", font=cjk_font, fill=(241, 245, 249, 255), anchor="mm")

    # Small directional arrow pill bridging source -> VI
    draw_rounded_gradient_rect(
        img,
        (596, 224, 790, 326),
        radius=50,
        top_rgba=(16, 185, 129, 75),
        bot_rgba=(5, 150, 105, 55),
        outline=(52, 211, 153, 210),
        outline_width=7,
    )
    # Crisp right-arrow polygon
    d.line([(642, 275), (734, 275)], fill=(209, 250, 229, 255), width=18)
    d.polygon([(748, 275), (702, 236), (702, 314)], fill=(209, 250, 229, 255))

    # Bottom-right Vietnamese target speech tile (emerald-jade, bold "VI")
    tile2_shadow = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    ImageDraw.Draw(tile2_shadow).rounded_rectangle((430, 394, 892, 792), radius=98, fill=(0, 0, 0, 125))
    img.alpha_composite(tile2_shadow)

    draw_rounded_gradient_rect(
        img,
        (422, 378, 884, 776),
        radius=96,
        top_rgba=(52, 211, 153, 255),
        bot_rgba=(5, 150, 105, 255),
        outline=(236, 253, 245, 195),
        outline_width=10,
    )
    # Speech tail pointing bottom-right
    d.polygon([(730, 766), (808, 766), (826, 842)], fill=(5, 150, 105, 255))

    latin_font = load_font(
        [
            r"C:\Windows\Fonts\segoeuib.ttf",
            r"C:\Windows\Fonts\arialbd.ttf",
            r"C:\Windows\Fonts\calibrib.ttf",
        ],
        245,
    )
    d.text((653, 578), "VI", font=latin_font, fill=(255, 255, 255, 255), anchor="mm")

    # Two clean live-subtitle bars at the bottom left (signals video subtitles!)
    d.rounded_rectangle((158, 756, 370, 796), radius=20, fill=(226, 232, 240, 225))
    d.rounded_rectangle((158, 822, 560, 862), radius=20, fill=(52, 211, 153, 235))

    return img


def main() -> None:
    master = build_logo()

    # Desktop icons
    icon_512 = master.resize((512, 512), Image.Resampling.LANCZOS)
    icon_512.save(DESKTOP_ASSETS / "icon.png", format="PNG")

    ico_sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    icon_256 = master.resize((256, 256), Image.Resampling.LANCZOS)
    icon_256.save(DESKTOP_ASSETS / "icon.ico", format="ICO", sizes=ico_sizes)

    # Extension icons
    for px in (16, 48, 128):
        master.resize((px, px), Image.Resampling.LANCZOS).save(
            EXT_ICONS / f"icon{px}.png", format="PNG"
        )

    print("Generated icons:")
    for p in [
        DESKTOP_ASSETS / "icon.png",
        DESKTOP_ASSETS / "icon.ico",
        EXT_ICONS / "icon16.png",
        EXT_ICONS / "icon48.png",
        EXT_ICONS / "icon128.png",
    ]:
        print(f"  {p} ({p.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
