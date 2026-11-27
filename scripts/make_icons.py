#!/usr/bin/env python3
"""Render the app icons (Bloch-sphere motif) into icons/. Requires Pillow."""

import math
import os

from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "icons")
SS = 4  # supersampling factor


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def render(size, pad_ratio=0.0, rounded=False):
    S = size * SS
    top, bottom = (47, 42, 122), (108, 76, 196)
    img = Image.new("RGB", (S, S))
    px = ImageDraw.Draw(img)
    for y in range(S):
        px.line([(0, y), (S, y)], fill=lerp(top, bottom, y / S))
    d = ImageDraw.Draw(img)
    c = S / 2
    r = S * (0.30 - pad_ratio * 0.30)
    w = max(2, round(S * 0.022))
    ivory, teal, amber = (250, 246, 238), (64, 214, 190), (244, 180, 82)
    d.ellipse([c - r, c - r, c + r, c + r], outline=ivory, width=w)
    d.ellipse([c - r, c - r * 0.32, c + r, c + r * 0.32], outline=(*ivory,), width=max(1, w // 2))
    ang = math.radians(-52)
    tip = (c + r * 0.78 * math.cos(ang), c + r * 0.78 * math.sin(ang))
    d.line([(c, c), tip], fill=teal, width=round(w * 1.3))
    dot = S * 0.045
    d.ellipse([tip[0] - dot, tip[1] - dot, tip[0] + dot, tip[1] + dot], fill=amber)
    cd = S * 0.022
    d.ellipse([c - cd, c - cd, c + cd, c + cd], fill=ivory)
    img = img.resize((size, size), Image.LANCZOS)
    if rounded:
        mask = Image.new("L", (S, S), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, S, S], radius=S * 0.22, fill=255)
        rgba = img.convert("RGBA")
        rgba.putalpha(mask.resize((size, size), Image.LANCZOS))
        return rgba
    return img


def main():
    os.makedirs(OUT, exist_ok=True)
    render(512).save(os.path.join(OUT, "icon-512.png"))
    render(192).save(os.path.join(OUT, "icon-192.png"))
    render(512, pad_ratio=0.25).save(os.path.join(OUT, "icon-maskable-512.png"))
    render(180).save(os.path.join(OUT, "apple-touch-icon.png"))
    render(64, rounded=True).save(os.path.join(OUT, "favicon-64.png"))
    print("icons written to", OUT)


if __name__ == "__main__":
    main()
