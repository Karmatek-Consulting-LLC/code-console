"""Draws the app icon to build/icon.png (1024x1024) with no dependencies.

A terminal prompt whose cursor is the amber "needs you" lamp. Replace
build/icon.png with any 1024x1024 PNG to change the icon, then run `pnpm package`.
"""
import math, struct, sys, zlib

S = 1024
NAVY, EDGE, FOG, AMBER = (28, 35, 49), (50, 61, 84), (213, 219, 230), (240, 179, 84)

def rounded_rect(x, y, cx, cy, half, r):
    dx, dy = abs(x - cx) - (half - r), abs(y - cy) - (half - r)
    return math.hypot(max(dx, 0), max(dy, 0)) + min(max(dx, dy), 0) - r

def segment(x, y, ax, ay, bx, by):
    px, py, vx, vy = x - ax, y - ay, bx - ax, by - ay
    t = max(0.0, min(1.0, (px * vx + py * vy) / (vx * vx + vy * vy)))
    return math.hypot(px - vx * t, py - vy * t)

def cover(d):  # signed distance in pixels -> coverage, for smooth edges
    return max(0.0, min(1.0, 0.5 - d))

def over(dst, src, a):
    return tuple(dst[i] + (src[i] - dst[i]) * a for i in range(3))

rows = []
for y in range(S):
    row = bytearray([0])
    for x in range(S):
        px, py = x + 0.5, y + 0.5
        body = rounded_rect(px, py, 512, 512, 412, 184)   # the standard macOS icon shape and margin
        alpha = cover(body)
        if alpha <= 0:
            row += b'\0\0\0\0'
            continue
        c = over(EDGE, NAVY, cover(body + 10))             # thin lighter rim
        chevron = min(segment(px, py, 300, 372, 452, 512), segment(px, py, 452, 512, 300, 652)) - 38
        c = over(c, FOG, cover(chevron))
        lamp = math.hypot(px - 660, py - 512)
        c = over(c, AMBER, 0.22 * cover(lamp - 128))        # halo
        c = over(c, AMBER, cover(lamp - 78))
        row += bytes((round(c[0]), round(c[1]), round(c[2]), round(alpha * 255)))
    rows.append(bytes(row))

def chunk(kind, data):
    return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))

png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', S, S, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(b''.join(rows), 9)) + chunk(b'IEND', b'')
open(sys.argv[1] if len(sys.argv) > 1 else 'build/icon.png', 'wb').write(png)
