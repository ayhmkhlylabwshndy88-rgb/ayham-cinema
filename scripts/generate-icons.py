#!/usr/bin/env python3
"""Generate the AYHAM CINEMA icon set (PNG + multi-resolution Windows ICO).

Usage: python scripts/generate-icons.py
Requires: Pillow
"""

from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SIZE = 512
SS = 3  # supersampling factor for crisp anti-aliased edges
W = SIZE * SS

STOPS = [
    (0.0, (139, 92, 246)),   # violet
    (0.5, (91, 91, 246)),    # indigo
    (1.0, (14, 165, 233)),   # sky
]


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def gradient_at(t: float) -> tuple[int, int, int]:
    t = max(0.0, min(1.0, t))
    for i in range(len(STOPS) - 1):
        t0, c0 = STOPS[i]
        t1, c1 = STOPS[i + 1]
        if t <= t1:
            local = (t - t0) / (t1 - t0) if t1 > t0 else 0.0
            return (
                int(round(lerp(c0[0], c1[0], local))),
                int(round(lerp(c0[1], c1[1], local))),
                int(round(lerp(c0[2], c1[2], local))),
            )
    return STOPS[-1][1]


def build() -> Image.Image:
    # Diagonal gradient background
    small = Image.new("RGB", (96, 96))
    px = small.load()
    for y in range(96):
        for x in range(96):
            t = (x / 95.0) * 0.62 + (y / 95.0) * 0.38
            px[x, y] = gradient_at(t)
    bg = small.resize((W, W), Image.Resampling.BICUBIC).convert("RGBA")

    # Rounded-square mask
    radius = int(W * 0.27)
    mask = Image.new("L", (W, W), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, W - 1, W - 1), radius=radius, fill=255)
    icon = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    icon.paste(bg, (0, 0), mask)

    draw = ImageDraw.Draw(icon, "RGBA")

    # Top glossy sheen
    sheen = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sheen, "RGBA")
    for y in range(int(W * 0.5)):
        alpha = int(70 * (1 - y / (W * 0.5)) ** 1.6)
        sd.line([(0, y), (W, y)], fill=(255, 255, 255, alpha))
    icon.alpha_composite(Image.composite(sheen, Image.new("RGBA", (W, W), (0, 0, 0, 0)), mask))

    # Inner rim
    draw.rounded_rectangle(
        (int(W * 0.012), int(W * 0.012), W - int(W * 0.012), W - int(W * 0.012)),
        radius=int(radius * 0.985),
        outline=(255, 255, 255, 70),
        width=int(W * 0.012),
    )

    # Film-strip perforations
    perf_w = W * 0.056
    perf_h = W * 0.07
    cols = [W * 0.155, W * 0.789]
    rows = 7
    top = W * 0.2
    gap = (W * 0.6) / rows
    for col in cols:
        for row in range(rows):
            y0 = top + row * gap
            draw.rounded_rectangle(
                (col, y0, col + perf_w, y0 + perf_h),
                radius=perf_w * 0.34,
                fill=(255, 255, 255, 78),
            )

    # Soft glow behind the play triangle
    glow = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow, "RGBA")
    tri = [
        (W * 0.395, W * 0.292),
        (W * 0.69, W * 0.5),
        (W * 0.395, W * 0.708),
    ]
    gd.polygon(tri, fill=(255, 255, 255, 150))
    glow = glow.filter(ImageFilter.GaussianBlur(W * 0.028))
    icon.alpha_composite(Image.composite(glow, Image.new("RGBA", (W, W), (0, 0, 0, 0)), mask))

    # Crisp play triangle with softly rounded corners
    draw = ImageDraw.Draw(icon, "RGBA")
    draw.polygon(tri, fill=(255, 255, 255, 255))
    corner_r = W * 0.022
    for cx, cy in tri:
        draw.ellipse((cx - corner_r, cy - corner_r, cx + corner_r, cy + corner_r), fill=(255, 255, 255, 255))

    # Gold sparkle at upper-left of the triangle
    sx, sy = W * 0.3, W * 0.265
    outer = W * 0.062
    inner = W * 0.02
    star = []
    for i in range(8):
        angle = -math.pi / 2 + i * math.pi / 4
        r = outer if i % 2 == 0 else inner
        star.append((sx + math.cos(angle) * r, sy + math.sin(angle) * r))
    draw.polygon(star, fill=(253, 230, 138, 255))
    draw.ellipse((sx - inner * 0.55, sy - inner * 0.55, sx + inner * 0.55, sy + inner * 0.55), fill=(255, 251, 235, 255))

    return icon.resize((SIZE, SIZE), Image.Resampling.LANCZOS)


def main() -> None:
    icon = build()
    (ROOT / "build").mkdir(parents=True, exist_ok=True)
    (ROOT / "client" / "public").mkdir(parents=True, exist_ok=True)

    png_path = ROOT / "build" / "icon.png"
    icon.save(png_path, "PNG")
    icon.save(ROOT / "client" / "public" / "icon.png", "PNG")
    icon.resize((64, 64), Image.Resampling.LANCZOS).save(ROOT / "client" / "public" / "favicon.png", "PNG")
    icon.resize((32, 32), Image.Resampling.LANCZOS).save(ROOT / "client" / "public" / "favicon-32.png", "PNG")

    ico_path = ROOT / "build" / "icon.ico"
    ico_base = icon.resize((256, 256), Image.Resampling.LANCZOS)
    ico_base.save(
        ico_path,
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    print(f"Icons written: {png_path}, {ico_path}, client/public/icon.png, client/public/favicon.png")


if __name__ == "__main__":
    main()
