#!/usr/bin/env python3
"""Render the livOn mark into Android's SplashScreen API drawables.

Android 12 draws `windowSplashScreenAnimatedIcon` inside a circle that covers
roughly 192dp of a 288dp square, so the mark is placed at SPLASH_FILL of a 288dp
canvas and everything around it stays transparent. One transparent asset works
for both themes — light and dark only differ in the background colour
(`values/colors.xml` and `values-night/colors.xml`).

The source is the mark rendered on black, so the coverage alpha is taken from
how bright each pixel is: pixels near the black background become transparent
and the mark's edges fade out instead of keeping a dark rim.

Usage:
    python3 tools/make_splash.py /tmp/logo.bmp
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from make_icons import read_bmp, write_png  # noqa: E402

# 288dp canvas at xxxhdpi (4x) is the master; densities are downscaled from it.
MASTER = 1152
SPLASH_FILL = 0.48
ALPHA_SOFT = 40
DENSITIES = {"mdpi": 288, "hdpi": 432, "xhdpi": 576, "xxhdpi": 864, "xxxhdpi": 1152}


def premultiplied_rgba(rows):
    """Straight-colour rows -> premultiplied RGBA, so scaling cannot drag the
    transparent border's black into the mark's edges."""
    out = []
    for row in rows:
        out_row = []
        for (r, g, b) in row:
            lum = max(r, g, b)
            if lum <= 2:
                out_row.append((0, 0, 0, 0))
                continue
            a = min(255, int(255 * min(1.0, lum / float(ALPHA_SOFT)) + 0.5))
            out_row.append((r * a // 255, g * a // 255, b * a // 255, a))
        out.append(out_row)
    return out


def resize_rgba(rows, out_w, out_h):
    src_h, src_w = len(rows), len(rows[0])
    out = []
    for oy in range(out_h):
        fy = (oy + 0.5) * src_h / out_h - 0.5
        y0 = max(0, min(src_h - 1, int(fy)))
        y1 = max(0, min(src_h - 1, y0 + 1))
        wy = fy - int(fy) if 0 <= int(fy) < src_h - 1 else 0.0
        row = []
        for ox in range(out_w):
            fx = (ox + 0.5) * src_w / out_w - 0.5
            x0 = max(0, min(src_w - 1, int(fx)))
            x1 = max(0, min(src_w - 1, x0 + 1))
            wx = fx - int(fx) if 0 <= int(fx) < src_w - 1 else 0.0
            a, b_, c, d = rows[y0][x0], rows[y0][x1], rows[y1][x0], rows[y1][x1]
            row.append(
                tuple(
                    int(
                        a[i] * (1 - wx) * (1 - wy)
                        + b_[i] * wx * (1 - wy)
                        + c[i] * (1 - wx) * wy
                        + d[i] * wx * wy
                        + 0.5
                    )
                    for i in range(4)
                )
            )
        out.append(row)
    return out


def unpremultiply(rows):
    out = []
    for row in rows:
        out_row = []
        for (r, g, b, a) in row:
            if a == 0:
                out_row.append((0, 0, 0, 0))
            else:
                out_row.append((min(255, r * 255 // a), min(255, g * 255 // a), min(255, b * 255 // a), a))
        out.append(out_row)
    return out


def content_box(rows, threshold=8):
    left, top, right, bottom = len(rows[0]), len(rows), 0, 0
    for y, row in enumerate(rows):
        for x, (r, g, b) in enumerate(row):
            if max(r, g, b) > threshold:
                left, right = min(left, x), max(right, x)
                top, bottom = min(top, y), max(bottom, y)
    if right < left:
        raise SystemExit("source looks empty — no artwork found")
    return left, top, right - left + 1, bottom - top + 1


def master_canvas(rows):
    x, y, w, h = content_box(rows)
    art = [row[x:x + w] for row in rows[y:y + h]]
    art = premultiplied_rgba(art)
    scale = (MASTER * SPLASH_FILL) / max(w, h)
    art = resize_rgba(art, max(1, round(w * scale)), max(1, round(h * scale)))
    canvas = [[(0, 0, 0, 0)] * MASTER for _ in range(MASTER)]
    ox, oy = (MASTER - len(art[0])) // 2, (MASTER - len(art)) // 2
    for j, row in enumerate(art):
        canvas[oy + j][ox:ox + len(row)] = row
    return canvas


def main():
    if len(sys.argv) < 2:
        raise SystemExit("usage: make_splash.py <source.bmp>")
    src = sys.argv[1]
    if not src.lower().endswith(".bmp"):
        raise SystemExit("convert the source first: sips -s format bmp <image> --out /tmp/src.bmp")

    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    width, height, rows = read_bmp(src)
    print("source %dx%d" % (width, height))
    master = master_canvas(rows)
    print("splash mark at %.0f%% of the 288dp canvas" % (SPLASH_FILL * 100))

    for density, size in DENSITIES.items():
        scaled = master if size == MASTER else resize_rgba(master, size, size)
        path = os.path.join(root, "android/app/src/main/res/drawable-%s/splash_logo.png" % density)
        write_png(path, unpremultiply(scaled), "rgba")
        print("drawable-%-8s %dpx" % (density, size))


if __name__ == "__main__":
    main()
