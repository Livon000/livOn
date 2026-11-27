#!/usr/bin/env python3
"""Generate every launcher/app icon from one source image.

Usage:
    python3 tools/make_icons.py assets/logo-source.png

macOS in this project has no ImageMagick or Pillow, so this does the work with
the standard library only: it decodes a 24/32-bit BMP (convert the source with
`sips -s format bmp`), lifts the artwork off its black background onto white,
finds the mark's bounding box, centres it on a square canvas at ART_FILL, and
writes PNGs itself.

Usage flags
    (default)   crop to the mark, centre it at ART_FILL (0.56) of the canvas
    --asis      keep the source's own margins untouched

Outputs
    android/app/src/main/res/mipmap-*/ic_launcher.png          rounded square
    android/app/src/main/res/mipmap-*/ic_launcher_round.png    circle
    android/app/src/main/res/mipmap-*/ic_launcher_background.png  full-bleed
    ios/livOn/Images.xcassets/AppIcon.appiconset/*.png         opaque square
"""

import json
import os
import struct
import sys
import zlib

MASTER = 1024
# Share of the canvas the mark occupies. Android shows only the middle ~66% of
# an adaptive icon, so this lands near 84% of the visible circle.
ART_FILL = 0.48
SOURCE_BG = (0, 0, 0)
BACKGROUND = (255, 255, 255)
DENSITIES = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
IOS = [
    ("Icon-20@2x.png", 40),
    ("Icon-20@3x.png", 60),
    ("Icon-29@2x.png", 58),
    ("Icon-29@3x.png", 87),
    ("Icon-40@2x.png", 80),
    ("Icon-40@3x.png", 120),
    ("Icon-60@2x.png", 120),
    ("Icon-60@3x.png", 180),
    ("Icon-1024.png", 1024),
]


# ── BMP in ────────────────────────────────────────────────────────────────


def read_bmp(path):
    data = open(path, "rb").read()
    offset = struct.unpack("<I", data[10:14])[0]
    width = struct.unpack("<i", data[18:22])[0]
    height = struct.unpack("<i", data[22:26])[0]
    bpp = struct.unpack("<H", data[28:30])[0]
    if bpp not in (24, 32):
        raise SystemExit("need a 24 or 32-bit BMP, got %d bpp" % bpp)
    top_down = height < 0
    height = abs(height)
    stride = ((width * bpp // 8 + 3) // 4) * 4
    step = bpp // 8
    rows = []
    for y in range(height):
        src_y = y if top_down else height - 1 - y
        base = offset + src_y * stride
        row = []
        for x in range(width):
            p = base + x * step
            row.append((data[p + 2], data[p + 1], data[p]))
        rows.append(row)
    return width, height, rows


# ── resampling ────────────────────────────────────────────────────────────


def crop(rows, x0, y0, w, h):
    return [row[x0:x0 + w] for row in rows[y0:y0 + h]]


def resize(rows, out_w, out_h):
    """Box filter when shrinking, bilinear when growing; no aliasing on logos."""
    src_h = len(rows)
    src_w = len(rows[0])
    if out_w == src_w and out_h == src_h:
        return [row[:] for row in rows]
    out = []
    for oy in range(out_h):
        fy = (oy + 0.5) * src_h / out_h - 0.5
        y0 = max(0, min(src_h - 1, int(fy)))
        y1 = max(0, min(src_h - 1, y0 + 1))
        wy = fy - int(fy) if 0 <= int(fy) < src_h - 1 else 0
        row = []
        for ox in range(out_w):
            fx = (ox + 0.5) * src_w / out_w - 0.5
            x0 = max(0, min(src_w - 1, int(fx)))
            x1 = max(0, min(src_w - 1, x0 + 1))
            wx = fx - int(fx) if 0 <= int(fx) < src_w - 1 else 0
            a = rows[y0][x0]
            b = rows[y0][x1]
            c = rows[y1][x0]
            d = rows[y1][x1]
            row.append(
                tuple(
                    int(
                        a[i] * (1 - wx) * (1 - wy)
                        + b[i] * wx * (1 - wy)
                        + c[i] * (1 - wx) * wy
                        + d[i] * wx * wy
                        + 0.5
                    )
                    for i in range(3)
                )
            )
        out.append(row)
    return out


def flatten_white(rows, lo=4, hi=40):
    """Put the black-background artwork on white.

    The source is a mark rendered on black, so its edge pixels fade towards
    black. Interpolating that fade towards white instead keeps the silhouette
    without a dark rim, while every pixel bright enough to be artwork keeps its
    exact colour (the darkest interior tones sit well above `hi`).
    """
    out = []
    for row in rows:
        out_row = []
        for (r, g, b) in row:
            lum = max(r, g, b)
            if lum <= lo:
                out_row.append(BACKGROUND)
                continue
            if lum < hi:
                w = (lum - lo) / float(hi - lo)
                out_row.append(
                    tuple(int(BACKGROUND[i] * (1 - w) + c * w + 0.5) for i, c in enumerate((r, g, b)))
                )
                continue
            out_row.append((r, g, b))
        out.append(out_row)
    return out


def content_box(rows, threshold=18):
    """Bounding box of everything that differs from the white background."""
    top = bottom = None
    left, right = len(rows[0]), 0
    for y, row in enumerate(rows):
        hit = False
        for x, (r, g, b) in enumerate(row):
            if abs(r - BACKGROUND[0]) + abs(g - BACKGROUND[1]) + abs(b - BACKGROUND[2]) > threshold:
                hit = True
                if x < left:
                    left = x
                if x > right:
                    right = x
        if hit:
            if top is None:
                top = y
            bottom = y
    if top is None:
        raise SystemExit("source looks empty — no artwork found above the background")
    return left, top, right - left + 1, bottom - top + 1


# ── composition ───────────────────────────────────────────────────────────


def square_master(rows, mode="fit"):
    """Square canvas for the icons.

    `fit` crops to the mark and scales it to ART_FILL, so the padding around it
    is exactly the same on every side. `asis` keeps the source's own margins —
    what the designer drew is what the launcher shows.
    """
    if mode == "asis":
        h, w = len(rows), len(rows[0])
        side = max(w, h)
        canvas = [[BACKGROUND] * side for _ in range(side)]
        ox, oy = (side - w) // 2, (side - h) // 2
        for j, row in enumerate(rows):
            canvas[oy + j][ox:ox + w] = row
        return canvas if side == MASTER else resize(canvas, MASTER, MASTER)

    x, y, w, h = content_box(rows)
    art = crop(rows, x, y, w, h)
    scale = (MASTER * ART_FILL) / max(w, h)
    art = resize(art, max(1, round(w * scale)), max(1, round(h * scale)))
    aw, ah = len(art[0]), len(art)
    canvas = [[BACKGROUND] * MASTER for _ in range(MASTER)]
    ox = (MASTER - aw) // 2
    oy = (MASTER - ah) // 2
    for j in range(ah):
        canvas[oy + j][ox:ox + aw] = art[j]
    return canvas


def with_mask(rows, kind):
    """Return an RGBA copy masked to a circle or a rounded square."""
    size = len(rows)
    radius = size * 0.18  # launcher-like corner radius
    half = size / 2.0
    out = []
    for y, row in enumerate(rows):
        out_row = []
        for x, (r, g, b) in enumerate(row):
            if kind == "circle":
                dx, dy = x + 0.5 - half, y + 0.5 - half
                inside = (dx * dx + dy * dy) ** 0.5 <= half - 0.5
            else:
                # distance into the corner arcs only
                cx = min(max(x + 0.5, radius), size - radius)
                cy = min(max(y + 0.5, radius), size - radius)
                dx, dy = x + 0.5 - cx, y + 0.5 - cy
                inside = (dx * dx + dy * dy) ** 0.5 <= radius
            out_row.append((r, g, b, 255 if inside else 0))
        out.append(out_row)
    return out


# ── PNG out ───────────────────────────────────────────────────────────────


def write_png(path, rows, alpha=None):
    height = len(rows)
    width = len(rows[0])
    color_type = 6 if alpha == "rgba" else 2
    channels = 4 if color_type == 6 else 3
    raw = bytearray()
    for row in rows:
        raw.append(0)  # filter: none
        for px in row:
            raw.extend(px[:channels])

    def chunk(tag, payload):
        body = tag + payload
        return struct.pack(">I", len(payload)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, color_type, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(bytes(raw), 9))
    png += chunk(b"IEND", b"")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as fh:
        fh.write(png)


# ── main ──────────────────────────────────────────────────────────────────


def main():
    if len(sys.argv) < 2:
        raise SystemExit("usage: make_icons.py <source.bmp>")
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    src = sys.argv[1]
    if src.lower().endswith(".bmp") is False:
        raise SystemExit("convert the source first: sips -s format bmp <image> --out /tmp/src.bmp")

    width, height, rows = read_bmp(src)
    print("source %dx%d" % (width, height))
    rows = flatten_white(rows)
    mode = "asis" if "--asis" in sys.argv else "fit"
    master = square_master(rows, mode)
    print("mode %s fill %.2f" % (mode, ART_FILL))

    # Android: legacy square-ish icons, adaptive background, and the iOS set.
    for density, size in DENSITIES.items():
        path = os.path.join(root, "android/app/src/main/res/mipmap-%s" % density)
        scaled = resize(master, size, size)
        write_png(os.path.join(path, "ic_launcher.png"), with_mask(scaled, "rounded"), "rgba")
        write_png(os.path.join(path, "ic_launcher_round.png"), with_mask(scaled, "circle"), "rgba")
        write_png(os.path.join(path, "ic_launcher_background.png"), scaled, "rgb")
        print("android %-8s %dpx" % (density, size))

    icons_dir = os.path.join(root, "ios/livOn/Images.xcassets/AppIcon.appiconset")
    images = []
    for name, size in IOS:
        write_png(os.path.join(icons_dir, name), resize(master, size, size), "rgb")
        images.append((name, size))
    print("ios %d files" % len(images))

    # Keep the asset catalogue pointing at the files we just wrote.
    catalog = {
        "images": [
            {"filename": "Icon-20@2x.png", "idiom": "iphone", "scale": "2x", "size": "20x20"},
            {"filename": "Icon-20@3x.png", "idiom": "iphone", "scale": "3x", "size": "20x20"},
            {"filename": "Icon-29@2x.png", "idiom": "iphone", "scale": "2x", "size": "29x29"},
            {"filename": "Icon-29@3x.png", "idiom": "iphone", "scale": "3x", "size": "29x29"},
            {"filename": "Icon-40@2x.png", "idiom": "iphone", "scale": "2x", "size": "40x40"},
            {"filename": "Icon-40@3x.png", "idiom": "iphone", "scale": "3x", "size": "40x40"},
            {"filename": "Icon-60@2x.png", "idiom": "iphone", "scale": "2x", "size": "60x60"},
            {"filename": "Icon-60@3x.png", "idiom": "iphone", "scale": "3x", "size": "60x60"},
            {"filename": "Icon-1024.png", "idiom": "ios-marketing", "scale": "1x", "size": "1024x1024"},
        ],
        "info": {"author": "xcode", "version": 1},
    }
    with open(os.path.join(icons_dir, "Contents.json"), "w") as fh:
        json.dump(catalog, fh, indent=2)
        fh.write("\n")
    print("wrote Contents.json")


if __name__ == "__main__":
    main()
