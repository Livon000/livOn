#!/usr/bin/env python3
"""Generates the white chat-bubble notification icon for livOn.

Notification small icons must be a flat white silhouette on transparency, so we
render the shape ourselves at every Android density instead of shipping a
pre-rendered asset.
"""
import math
import os
import struct
import zlib

# Shape is authored in a 24x24 unit grid (Material icons convention).
BUBBLE = dict(cx=11.5, cy=9.5, hw=8.0, hh=5.5, r=3.0)
TAIL = ((6.0, 14.0), (6.0, 20.0), (11.5, 14.0))

DENSITIES = {
    "mdpi": 24,
    "hdpi": 36,
    "xhdpi": 48,
    "xxhdpi": 72,
    "xxxhdpi": 96,
}

RES_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "android", "app", "src", "main", "res",
)


def rounded_rect_sdf(px, py, b):
    """Signed distance to a rounded rectangle (negative = inside)."""
    qx = abs(px - b["cx"]) - (b["hw"] - b["r"])
    qy = abs(py - b["cy"]) - (b["hh"] - b["r"])
    outside = math.hypot(max(qx, 0.0), max(qy, 0.0))
    inside = min(max(qx, qy), 0.0)
    return outside + inside - b["r"]


def point_in_triangle(px, py, tri):
    (ax, ay), (bx, by), (cx, cy) = tri

    def sign(p1x, p1y, p2x, p2y, p3x, p3y):
        return (p1x - p3x) * (p2y - p3y) - (p2x - p3x) * (p1y - p3y)

    d1 = sign(px, py, ax, ay, bx, by)
    d2 = sign(px, py, bx, by, cx, cy)
    d3 = sign(px, py, cx, cy, ax, ay)
    has_neg = (d1 < 0) or (d2 < 0) or (d3 < 0)
    has_pos = (d1 > 0) or (d2 > 0) or (d3 > 0)
    return not (has_neg and has_pos)


def inside_shape(px, py):
    if rounded_rect_sdf(px, py, BUBBLE) <= 0:
        return True
    return point_in_triangle(px, py, TAIL)


def render(size, samples=4):
    """Renders the icon at `size` px with 4x4 supersampled anti-aliasing."""
    scale = 24.0 / size
    rows = []
    for y in range(size):
        row = []
        for x in range(size):
            hits = 0
            for sy in range(samples):
                for sx in range(samples):
                    px = (x + (sx + 0.5) / samples) * scale
                    py = (y + (sy + 0.5) / samples) * scale
                    if inside_shape(px, py):
                        hits += 1
            alpha = int(round(255 * hits / (samples * samples)))
            row.append((255, 255, 255, alpha))
        rows.append(row)
    return rows


def write_png(path, rows):
    height = len(rows)
    width = len(rows[0])
    raw = b""
    for row in rows:
        raw += b"\x00" + b"".join(struct.pack("BBBB", *px) for px in row)

    def chunk(tag, data):
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    header = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as fh:
        fh.write(png)


def main():
    for density, size in DENSITIES.items():
        out = os.path.join(RES_DIR, f"drawable-{density}", "ic_notification.png")
        write_png(out, render(size))
        print("wrote", out)


if __name__ == "__main__":
    main()
