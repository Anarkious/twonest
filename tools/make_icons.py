#!/usr/bin/env python3
"""Draws the TwoNest app icons as PNG files, using only Python's standard library.

Run from anywhere:  python3 tools/make_icons.py
Writes into ../icons/:
  icon-192.png, icon-512.png            rounded purple square (Android "any" icon)
  maskable-192.png, maskable-512.png    full-bleed square; Android crops it to its own shape
  apple-touch-icon.png (180)            full-bleed square; iOS rounds the corners itself
"""
import os
import struct
import zlib

PURPLE = (0x6B, 0x3F, 0xA0)
WHITE = (0xFF, 0xFF, 0xFF)
SS = 4  # supersampling per axis, for smooth edges

# House outline in 0..1 coordinates, kept inside the centre 80% so maskable crops never cut it.
HOUSE = [(0.50, 0.23), (0.81, 0.50), (0.72, 0.50), (0.72, 0.77),
         (0.28, 0.77), (0.28, 0.50), (0.19, 0.50)]
HEART_C = (0.50, 0.615)
HEART_R = 0.105


def in_poly(x, y, pts):
    inside = False
    j = len(pts) - 1
    for i in range(len(pts)):
        xi, yi = pts[i]
        xj, yj = pts[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def in_heart(x, y):
    hx = (x - HEART_C[0]) / HEART_R
    hy = -(y - HEART_C[1]) / HEART_R + 0.15
    return (hx * hx + hy * hy - 1) ** 3 - hx * hx * hy ** 3 <= 0


def in_round_rect(x, y, r):
    cx = min(max(x, r), 1 - r)
    cy = min(max(y, r), 1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def pixel(x, y, rounded):
    """Returns (rgb, alpha) for one sample point."""
    if rounded and not in_round_rect(x, y, 0.22):
        return None
    if in_poly(x, y, HOUSE) and not in_heart(x, y):
        return WHITE
    return PURPLE


def render(size, rounded):
    rows = []
    n = SS * SS
    for py in range(size):
        row = bytearray([0])  # PNG filter byte
        for px in range(size):
            r = g = b = a = 0
            for sy in range(SS):
                for sx in range(SS):
                    c = pixel((px + (sx + 0.5) / SS) / size, (py + (sy + 0.5) / SS) / size, rounded)
                    if c is not None:
                        r += c[0]; g += c[1]; b += c[2]; a += 1
            if a:
                row += bytes((r // a, g // a, b // a, 255 * a // n))
            else:
                row += b"\0\0\0\0"
        rows.append(bytes(row))
    return b"".join(rows)


def write_png(path, size, raw):
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(raw, 9))
    png += chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)


def main():
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "icons")
    os.makedirs(out, exist_ok=True)
    jobs = [("icon-192.png", 192, True), ("icon-512.png", 512, True),
            ("maskable-192.png", 192, False), ("maskable-512.png", 512, False),
            ("apple-touch-icon.png", 180, False)]
    for name, size, rounded in jobs:
        write_png(os.path.join(out, name), size, render(size, rounded))
        print("wrote", name)


if __name__ == "__main__":
    main()
