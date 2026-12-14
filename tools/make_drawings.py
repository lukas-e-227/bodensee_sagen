"""Prepare the user's hand drawings (bodensee/images/*.png, black lines on transparent) for the map.

For every entry in DRAWINGS: crop, remove specks, thicken the lines so that every drawing ends up with the same line
weight on the map, colour them in dark ink and save web/img/<name>.png. Also writes web/img/drawings.json, which
web/app.js reads (position, size factor, aspect ratio, anchor).

Run from bodensee/tools:  python make_drawings.py
"""
import json
from pathlib import Path

from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SRC, OUT = ROOT / "images", ROOT / "web" / "img"

INK = (30, 22, 16)
BASE_W = 140          # PNG width for size factor 1.0 (shown at 35-70 px, so sharp on high-resolution screens)
LINE = 3.4            # line width in output pixels (what the Hohentwiel test looked right with)

# name: lat/lon of the place it stands on, size (width relative to Hohentwiel), summit_x (x of the point that stands
# above the story dot, in source-image pixels), erase (boxes of stray specks, source pixels); optional: center=True
# (the picture's middle sits on lat/lon, no lift), above=True (centred horizontally, standing above the dot), line (line width instead of LINE), simplify (drop hatching: ink pieces
# smaller than this many source pixels both ways), zoomgrow (extra growth per zoom level above 10, e.g. 1.25 = +25 %),
# png (PNG resolution factor, for drawings that get large when zoomed in), map=True (drawn into the map tiles
# by render_map.py instead of being a marker)
DRAWINGS = {
    "hohentwiel":   dict(title="Hohentwiel",  lat=47.76472, lon=8.81889, size=1.0,  summit_x=648, erase=[(540, 458, 566, 480), (165, 435, 200, 465)]),
    "hohenhewen":   dict(title="Hohenhöwen",  lat=47.83612, lon=8.74726, size=1.1,  summit_x=590),
    "hohenkraehen": dict(title="Hohenkrähen", lat=47.79889, lon=8.82056, size=0.7,  summit_x=300),
    # the "Reiter über den Bodensee", standing above the lake's own story dot (moved there in export_data.py), finer lines
    # because of the hatching, specks around it erased
    "rider":        dict(title="Reiter über den Bodensee", lat=47.630, lon=9.325, size=0.8, above=True, line=1.6, simplify=90, zoomgrow=1.25, png=2,
                         erase=[(100, 650, 160, 700), (520, 560, 560, 590)]),
    # the Imperia (user 2026-12-14): NOT a marker but drawn into the map tiles as part of the Konstanz vignette
    # (render_map.py, TOWN_FIGURES), so it keeps its place and size relative to the town; map=True = not in drawings.json
    "imperia":      dict(title="Imperia", lat=47.663333, lon=9.175278, size=0.32, center=True, png=3, line=3.0, map=True),
}


def stroke_width(alpha):
    """Median length of vertical ink runs: about the line thickness of a drawing made of mostly flat lines."""
    w, h = alpha.size
    px = alpha.load()
    runs = []
    for x in range(0, w, 3):
        n = 0
        for y in range(h):
            if px[x, y] > 128:
                n += 1
            elif n:
                runs.append(n); n = 0
    runs.sort()
    return runs[len(runs) // 2] if runs else 1


def drop_small_strokes(alpha, min_extent):
    """Remove ink pieces (connected areas) whose bounding box is smaller than min_extent pixels in both directions:
    hatching and specks. Very small drawings stay readable outlines instead of filling up into a silhouette."""
    w, h = alpha.size
    px = alpha.load()
    seen = bytearray(w * h)
    for y0 in range(h):
        for x0 in range(w):
            if seen[y0 * w + x0] or px[x0, y0] <= 128:
                continue
            stack, comp = [(x0, y0)], []
            seen[y0 * w + x0] = 1
            while stack:
                x, y = stack.pop(); comp.append((x, y))
                for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
                    if 0 <= nx < w and 0 <= ny < h and not seen[ny * w + nx] and px[nx, ny] > 128:
                        seen[ny * w + nx] = 1; stack.append((nx, ny))
            xs = [c[0] for c in comp]; ys = [c[1] for c in comp]
            if max(xs) - min(xs) < min_extent and max(ys) - min(ys) < min_extent:
                for x, y in comp:
                    px[x, y] = 0
    return alpha


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    meta = []
    for name, d in DRAWINGS.items():
        a = Image.open(SRC / f"{name}.png").convert("RGBA").getchannel("A")
        for box in d.get("erase", []):
            a.paste(0, box)
        a = a.point(lambda v: 255 if v > 60 else v * 4)
        if d.get("simplify"):
            a = drop_small_strokes(a, d["simplify"])
        bb = a.getbbox()
        content_w = bb[2] - bb[0]
        out_w = round(BASE_W * d["size"] * d.get("png", 1))
        ratio = content_w / out_w                                   # source pixels per output pixel
        grow = max(1, round(d.get("line", LINE) * d.get("png", 1) * ratio - stroke_width(a)))        # how much thicker the line must get
        if grow > 1:
            a = a.filter(ImageFilter.MaxFilter(grow | 1))           # MaxFilter needs an odd size
        bb = a.getbbox()
        pad = round(2 * ratio)
        box = (bb[0] - pad, bb[1] - pad, bb[2] + pad, bb[3] + pad)
        a = a.crop(box)
        img = Image.new("RGBA", a.size, INK + (0,))
        img.putalpha(a)
        out_h = round(a.size[1] * out_w / a.size[0])
        img.resize((out_w, out_h), Image.LANCZOS).save(OUT / f"{name}.png", optimize=True)
        if d.get("map"):
            print(f"{name}: {out_w}x{out_h} (for render_map.py)"); continue
        meta.append(dict(src=f"img/{name}.png", title=d["title"], lat=d["lat"], lon=d["lon"], size=d["size"],
                         **({"zoomgrow": d["zoomgrow"]} if "zoomgrow" in d else {}),
                         aspect=round(out_h / out_w, 4),
                         **(dict(ax=0.5, ay=0.5, lift=0) if d.get("center") else
                            dict(ax=0.5, ay=0.97, lift=7) if d.get("above") else
                            dict(ax=round((d["summit_x"] - box[0]) / a.size[0], 3), ay=0.96, lift=8))))
        print(f"{name}: {out_w}x{out_h}, stroke {stroke_width(a)} src px, grown by {grow}")
    (OUT / "drawings.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
