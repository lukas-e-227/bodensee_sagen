"""Render the drawn ("old style") base map from real geodata, in Web Mercator so it lines up with Leaflet exactly.

Layers, bottom to top: parchment -> relief shading (style dependent) -> lakes with shore lines ("Wasserlinien") ->
rivers -> forests (wash + tree symbols) -> hill symbols -> towns (little town vignettes) -> lettering.

Usage (from bodensee/tools):
  python render_map.py --zoom 12 --crop 8.7,47.62,9.35,47.85 --out ../geo/test.png     (a test section)
  python render_map.py --zoom 12                                                     (whole area)
Style: "colored" (hand-coloured, no hill symbols, trees only in larger forests; user's choice 2026-11-29).
The woodcut and engraving styles were tried and removed; STYLES can take new variants.
Hand-drawn elements can be added later as separate image layers (see bodensee/README.md).
"""
import argparse, csv, json, math, random
import numpy as np, tifffile
from PIL import Image, ImageDraw, ImageFilter
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager
from matplotlib.collections import LineCollection, PolyCollection
from matplotlib.patches import PathPatch
from matplotlib.path import Path
import matplotlib.patheffects as pe
import shapely
from shapely.geometry import Polygon, MultiPolygon, LineString
from shapely.ops import polygonize, linemerge, unary_union
from area import BBOX, GEO_RAW, DATA, ROOT, merc

FONTS = ROOT / "fonts"
for f in FONTS.glob("*.ttf"): font_manager.fontManager.addfont(str(f))
FRAKTUR, FELL, FELL_IT = "UnifrakturMaguntia", "IM FELL English", "IM FELL English"

STYLES = {
    "colored": dict(bg=(236, 224, 194), grain=8, ink="#3a2a1c", water="#a9c3bd", water_lines=4, water_ink="#4d6f73",
                    river="#4d6f73", forest_wash=(0.45, 0.55, 0.30, 0.28), tree="#38492a", hill="#5a4026", hill_fill="#e3d3ad",
                    shade=0.35, stipple=0.0, town_roof="#9b3a26", town_wall="#efe3c6", label="#3a2a1c",
                    font=FRAKTUR, sketch=(0.7, 50, 2), hills=False, tree_spacing=26, tree_min_forest=1500),
}

# ------------------------------------------------------------------ args / pixel frame
ap = argparse.ArgumentParser()
ap.add_argument("--zoom", type=int, default=12)
ap.add_argument("--style", default="colored", choices=STYLES)
ap.add_argument("--crop", default="", help="lon1,lat1,lon2,lat2 (default: whole area)")
ap.add_argument("--out", default="")
ap.add_argument("--seed", type=int, default=7)
ap.add_argument("--scale", type=int, default=1, help="2 = the map of zoom-1 at double resolution (zoom 13 tiles)")
a = ap.parse_args()
ST = STYLES[a.style]
random.seed(a.seed); rng = np.random.default_rng(a.seed)
Z = a.zoom
WORLD = 256 * 2 ** Z
W0, S0, E0, N0 = [float(x) for x in a.crop.split(",")] if a.crop else BBOX
x0 = math.floor(merc(W0, N0)[0] * WORLD / 256) * 256          # aligned to the tile grid -> tiles can be cut directly
y0 = math.floor(merc(W0, N0)[1] * WORLD / 256) * 256
x1 = math.ceil(merc(E0, S0)[0] * WORLD / 256) * 256
y1 = math.ceil(merc(E0, S0)[1] * WORLD / 256) * 256
WPX, HPX = x1 - x0, y1 - y0
SC = float(a.scale)  # symbols, lines and lettering keep their size on screen at every zoom; more detail shows up when zooming in
# --scale 2 (zoom 13): everything twice as large, so it looks exactly like zoom 12 enlarged but sharp. ZD = the zoom
# whose level of detail is drawn (which towns, streams, lake names); pixel thresholds below are scaled with SC.
ZD = Z - int(round(math.log2(a.scale)))
AREA = 4.0 ** (Z - 12)                                       # area thresholds (px^2) relative to zoom 12
print(f"zoom {Z}, {WPX} x {HPX} px, style {a.style}")

def px(lon, lat):
    lon, lat = np.asarray(lon, float), np.asarray(lat, float)
    x = (lon + 180.0) / 360.0 * WORLD - x0
    y = (1.0 - np.log(np.tan(np.radians(lat)) + 1.0 / np.cos(np.radians(lat))) / math.pi) / 2.0 * WORLD - y0
    return x, y

def lonlat(x, y):
    lon = (x + x0) / WORLD * 360.0 - 180.0
    lat = np.degrees(np.arctan(np.sinh(math.pi * (1 - 2 * (y + y0) / WORLD))))
    return lon, lat

# ------------------------------------------------------------------ elevation on the output grid
def dem_grid(step):
    """elevation (m) sampled bilinearly at every `step`-th output pixel"""
    xs, ys = np.arange(0, WPX, step) + step / 2, np.arange(0, HPX, step) + step / 2
    lon, lat = lonlat(xs[None, :], ys[:, None])
    lon, lat = np.broadcast_to(lon, (len(ys), len(xs))), np.broadcast_to(lat, (len(ys), len(xs)))
    out = np.full(lon.shape, np.nan, np.float32)
    for f in GEO_RAW.glob("Copernicus_DSM_COG_30_N*_E*_DEM.tif"):
        la0, lo0 = int(f.name.split("_N")[1][:2]), int(f.name.split("_E")[1][:3])
        t = tifffile.imread(f).astype(np.float32)
        h, w = t.shape
        m = (lon >= lo0) & (lon < lo0 + 1) & (lat >= la0) & (lat < la0 + 1)
        if not m.any(): continue
        c, r = (lon[m] - lo0) * w - 0.5, (la0 + 1 - lat[m]) * h - 0.5
        c0, r0 = np.clip(np.floor(c).astype(int), 0, w - 2), np.clip(np.floor(r).astype(int), 0, h - 2)
        fc, fr = np.clip(c - c0, 0, 1), np.clip(r - r0, 0, 1)
        out[m] = (t[r0, c0] * (1 - fc) * (1 - fr) + t[r0, c0 + 1] * fc * (1 - fr) + t[r0 + 1, c0] * (1 - fc) * fr + t[r0 + 1, c0 + 1] * fc * fr)
    return np.nan_to_num(out, nan=400.0)

def hillshade(el, mpp, az=315, alt=40):
    gy, gx = np.gradient(el, mpp)
    slope = np.arctan(np.hypot(gx, gy) * 1.6)
    aspect = np.arctan2(-gx, gy)
    a_, z_ = math.radians(az), math.radians(90 - alt)
    return np.clip(np.cos(z_) * np.cos(slope) + np.sin(z_) * np.sin(slope) * np.cos(a_ - aspect), 0, 1)

# ------------------------------------------------------------------ OSM geometry
def osm(name):
    p = GEO_RAW / f"{name}.json"
    return json.load(open(p, encoding="utf-8"))["elements"] if p.exists() else []

def ring(geom):
    x, y = px([g["lon"] for g in geom], [g["lat"] for g in geom])
    return np.column_stack([x, y])

def polygons(elements):
    """OSM ways/relations -> shapely polygons in pixel coordinates (with holes)"""
    out = []
    for e in elements:
        try:
            if e["type"] == "way" and len(e.get("geometry", [])) >= 4 and e["nodes"][0] == e["nodes"][-1]:
                out.append(Polygon(ring(e["geometry"])))
            elif e["type"] == "relation":
                outer = [LineString(ring(m["geometry"])) for m in e["members"] if m.get("role") == "outer" and len(m.get("geometry", [])) >= 2]
                inner = [LineString(ring(m["geometry"])) for m in e["members"] if m.get("role") == "inner" and len(m.get("geometry", [])) >= 2]
                po = list(polygonize(linemerge(outer))) if outer else []
                pi = list(polygonize(linemerge(inner))) if inner else []
                if po:
                    g = unary_union(po)
                    if pi: g = g.difference(unary_union(pi))
                    out.append(g)
        except Exception:
            pass
    res = []
    for g in out:
        if not g.is_valid: g = g.buffer(0)
        res += list(g.geoms) if isinstance(g, MultiPolygon) else [g]
    return [g for g in res if not g.is_empty]

def lines(elements):
    return [(e.get("tags", {}).get("name", ""), ring(e["geometry"])) for e in elements if e["type"] == "way" and len(e.get("geometry", [])) >= 2]

frame = shapely.box(-50, -50, WPX + 50, HPX + 50)
print("reading geodata ...")
water = [g.intersection(frame) for g in polygons(osm("osm_water")) if g.intersects(frame)]
water = [g for g in water if g.area > 400 * AREA]                       # drop ponds
forest_el = [e for k in range(4) for e in osm(f"osm_forest_{k}")]
forest = [g for g in polygons(forest_el) if g.intersects(frame) and g.area > 150 * AREA]
rivers = [(n, r) for n, r in lines(osm("osm_rivers"))]
streams = [(n, r) for n, r in lines(osm("osm_streams"))] if ZD >= 13 else []

def mask_of(polys, scale=1):
    im = Image.new("L", (WPX // scale, HPX // scale), 0); d = ImageDraw.Draw(im)
    for g in polys:
        for p in (g.geoms if hasattr(g, "geoms") else [g]):
            d.polygon([tuple(c) for c in np.asarray(p.exterior.coords) / scale], fill=255)
            for h in p.interiors: d.polygon([tuple(c) for c in np.asarray(h.coords) / scale], fill=0)
    return np.asarray(im) > 0

WMASK, FMASK = mask_of(water, 4), mask_of(forest, 4)                      # quarter resolution is enough for placing symbols
def in_mask(m, x, y):
    xi, yi = np.clip((x / 4).astype(int), 0, m.shape[1] - 1), np.clip((y / 4).astype(int), 0, m.shape[0] - 1)
    return m[yi, xi]

# ------------------------------------------------------------------ 1) parchment + relief (raster)
print("parchment and relief ...")
bg = np.ones((HPX, WPX, 3), np.float32) * np.array(ST["bg"], np.float32)
for size, amp in ((max(2, WPX // 300), 1.0), (max(2, WPX // 60), 0.5)):        # blotchy, slightly uneven paper
    n = Image.fromarray((rng.random((max(2, HPX * size // WPX), size)) * 255).astype(np.uint8)).resize((WPX, HPX), Image.BICUBIC)
    bg += ((np.asarray(n, np.float32) / 255 - 0.5) * ST["grain"] * 2 * amp)[..., None]
bg += (rng.random((HPX, WPX)) - 0.5)[..., None] * ST["grain"] * 0.8          # fine grain
if ST["shade"] or ST["stipple"]:
    step = 2
    el = dem_grid(step)
    mpp = 156543.03 * math.cos(math.radians((S0 + N0) / 2)) / 2 ** Z * step
    hs = hillshade(el, mpp)
    hs = np.asarray(Image.fromarray((hs * 255).astype(np.uint8)).resize((WPX, HPX), Image.BILINEAR), np.float32) / 255
    wm = np.asarray(Image.fromarray(WMASK.astype(np.uint8) * 255).resize((WPX, HPX)), np.float32) / 255
    dark = np.clip(0.72 - hs, 0, 1) * (1 - wm)                                 # only the shadow side
    if ST["shade"]: bg *= (1 - ST["shade"] * dark)[..., None]
    if ST["stipple"]:                                                          # engraving: dots, denser in the shadows
        dots = rng.random((HPX, WPX)) < (dark ** 1.3) * ST["stipple"] * 0.5
        bg[dots] *= 0.45
bg = np.clip(bg, 0, 255).astype(np.uint8)

# ------------------------------------------------------------------ 2) vector layers (matplotlib, transparent)
fig = plt.figure(figsize=(WPX / 100, HPX / 100), dpi=100, facecolor="none")
ax = fig.add_axes([0, 0, 1, 1]); ax.set_xlim(0, WPX); ax.set_ylim(HPX, 0); ax.axis("off"); ax.set_facecolor("none")
SK = (ST["sketch"][0] * SC, ST["sketch"][1] * SC, ST["sketch"][2])

def draw_poly(g, **kw):
    for p in (g.geoms if hasattr(g, "geoms") else [g]):
        if p.is_empty or p.geom_type != "Polygon": continue
        verts, codes = [], []
        for r in [p.exterior] + list(p.interiors):
            c = np.asarray(r.coords); verts += list(c); codes += [Path.MOVETO] + [Path.LINETO] * (len(c) - 2) + [Path.CLOSEPOLY]
        patch = PathPatch(Path(verts, codes), **kw); patch.set_sketch_params(*SK); ax.add_patch(patch)

print("water ...")
for g in water:
    draw_poly(g, facecolor=ST["water"], edgecolor=ST["water_ink"], lw=1.3 * SC, zorder=2)
    big = g.area > 3e4 * SC ** 2
    for i in range(1, (ST["water_lines"] if big else 2) + 1):                   # "Wasserlinien" along the shore
        s = g.buffer(-(2.2 + i * 2.6) * SC * (1 + i * 0.12), join_style=2)
        if s.is_empty: break
        for p in (s.geoms if hasattr(s, "geoms") else [s]):
            for r in [p.exterior] + list(p.interiors):
                c = np.asarray(r.coords)
                lc = LineCollection([c], colors=ST["water_ink"], linewidths=0.45 * SC, alpha=max(0.12, 0.75 - i * 0.1), zorder=3)
                lc.set_sketch_params(*SK); ax.add_collection(lc)

print("rivers ...")
BIG = ("Rhein", "Hochrhein", "Seerhein", "Alpenrhein", "Donau")
for n, r in rivers:
    w = 2.4 if any(b in n for b in BIG) else 1.1
    lc = LineCollection([r], colors=ST["river"], linewidths=w * SC, zorder=4, capstyle="round"); lc.set_sketch_params(*SK); ax.add_collection(lc)
for n, r in streams:
    lc = LineCollection([r], colors=ST["river"], linewidths=0.5 * SC, zorder=4, alpha=0.8); ax.add_collection(lc)

print("forests ...")
if ST["forest_wash"]:
    for g in forest: draw_poly(g, facecolor=ST["forest_wash"], edgecolor="none", zorder=5)
sp = ST.get("tree_spacing", 14) * SC                                         # tree spacing (px)
gx, gy = np.meshgrid(np.arange(sp / 2, WPX, sp), np.arange(sp / 2, HPX, sp))
gx = gx + (np.arange(gy.shape[0]) % 2 * sp / 2)[:, None]                     # staggered rows
tx, ty = (gx + rng.uniform(-0.3, 0.3, gx.shape) * sp).ravel(), (gy + rng.uniform(-0.3, 0.3, gy.shape) * sp).ravel()
keep = in_mask(FMASK, tx, ty) & ~in_mask(WMASK, tx, ty)
if ST.get("tree_min_forest"):        # trees only in larger forests; small woods keep just the green wash
    BIGF = mask_of([g for g in forest if g.area > ST["tree_min_forest"] * AREA], 4)
    keep &= in_mask(BIGF, tx, ty)
tx, ty = tx[keep], ty[keep]
if len(tx):
    lon_t, lat_t = lonlat(tx, ty)
    el_t = None
    try:
        elg = dem_grid(8); el_t = elg[np.clip((ty / 8).astype(int), 0, elg.shape[0] - 1), np.clip((tx / 8).astype(int), 0, elg.shape[1] - 1)]
    except Exception: pass
    conifer = (el_t > 650) if el_t is not None else np.zeros(len(tx), bool)
    o = np.argsort(ty); tx, ty, conifer = tx[o], ty[o], conifer[o]
    h = 9.0 * SC
    tri = [[(x - h * 0.38, y), (x, y - h), (x + h * 0.38, y)] for x, y in zip(tx[conifer], ty[conifer])]
    ax.add_collection(PolyCollection(tri, facecolors=ST["hill_fill"], edgecolors=ST["tree"], linewidths=0.55 * SC, zorder=6))
    ax.add_collection(LineCollection([[(x, y + h * 0.15), (x, y - h * 0.2)] for x, y in zip(tx[conifer], ty[conifer])], colors=ST["tree"], linewidths=0.5 * SC, zorder=6))
    dx, dy = tx[~conifer], ty[~conifer]
    ax.add_collection(LineCollection([[(x, y), (x, y - h * 0.45)] for x, y in zip(dx, dy)], colors=ST["tree"], linewidths=0.6 * SC, zorder=6))
    ax.scatter(dx, dy - h * 0.62, s=(3.6 * SC) ** 2, facecolors=ST["hill_fill"], edgecolors=ST["tree"], linewidths=0.55 * SC, zorder=6.1)
    print(f"   {len(tx)} trees")

print("hills ...")
hills = []
if ST.get("hills", True):
    hs_step = int(16 * SC)
    elh = dem_grid(hs_step)
    k = 3                                                                        # neighbourhood ~ 7 cells
    pad = np.pad(elh, k, mode="edge")
    win = np.lib.stride_tricks.sliding_window_view(pad, (2 * k + 1, 2 * k + 1))
    relief = win.max(axis=(2, 3)) - win.min(axis=(2, 3))
    is_peak = elh >= win.max(axis=(2, 3)) - 1
    prom = elh - win.min(axis=(2, 3))
    for (r, c) in zip(*np.nonzero((is_peak & (prom > 70)) | ((relief > 250) & (rng.random(elh.shape) < 0.12)))):
        x, y = (c + 0.5 + rng.uniform(-0.3, 0.3)) * hs_step, (r + 0.5 + rng.uniform(-0.3, 0.3)) * hs_step
        if in_mask(WMASK, np.array([x]), np.array([y]))[0]: continue
        size = min(1.0, 0.25 + relief[r, c] / 500) * (1.2 if is_peak[r, c] else 0.85)
        hills.append((y, x, size))
    hills.sort()
    for y, x, s in hills:                                                        # "molehill" symbols, lit from the left
        w, h = (12 + 20 * s) * SC, (5 + 13 * s) * SC
        verts = [(x - w / 2, y), (x - w * 0.25, y - h * 0.9), (x, y - h), (x + w * 0.22, y - h * 0.95), (x + w / 2, y), (x - w / 2, y)]
        path = Path([(x - w / 2, y), (x - w * 0.2, y - h * 1.05), (x + w * 0.2, y - h * 1.05), (x + w / 2, y), (x - w / 2, y)],
                    [Path.MOVETO, Path.CURVE4, Path.CURVE4, Path.CURVE4, Path.CLOSEPOLY])
        p = PathPatch(path, facecolor=ST["hill_fill"], edgecolor=ST["hill"], lw=0.8 * SC, zorder=7); p.set_sketch_params(*SK); ax.add_patch(p)
        nh = 3 + int(4 * s)                                                      # shading strokes on the right (shadow) side
        segs = [[(x + w * (0.05 + 0.4 * j / nh), y - h * (0.85 - 0.75 * j / nh)), (x + w * (0.12 + 0.36 * j / nh), y - 0.5 * SC)] for j in range(nh)]
        lc = LineCollection(segs, colors=ST["hill"], linewidths=0.45 * SC, zorder=7.1); lc.set_sketch_params(*SK); ax.add_collection(lc)
print(f"   {len(hills)} hills")

print("towns ...")
# hand drawings that belong to a town vignette (prepared by make_drawings.py into web/img/): town id -> (name, height in u)
TOWN_FIGURES = {"konstanz": ("imperia", 3.0)}      # the Imperia, right of Konstanz (user 2026-12-14; 2.3 -> 3.0 same day)
towns = [r for r in csv.DictReader(open(DATA / "world/towns.csv", encoding="utf-8")) if r["lon"]]
town_figs = []                                                              # -> web/img/town_figures.json (app.js)
town_labels = []                                                            # -> web/data/town_labels.json (app.js)
def vignette_minzoom(size):
    """first tile zoom (level of detail) at which a town gets its vignette"""
    return 9 if size >= 3 else 11 if size == 2 else 12
for t in sorted(towns, key=lambda t: -int(t["size"] or 1)):
    x, y = px(float(t["lon"]), float(t["lat"])); x, y = float(x), float(y)
    if not (0 <= x < WPX and 0 <= y < HPX): continue
    size = int(t["size"] or 1)
    u1 = 3.2 + 1.3 * size                                                   # (u at scale 1)
    label = dict(id=t["id"], name=t["name"], lat=float(t["lat"]), lon=float(t["lon"]), size=size, u=round(u1, 2),
                 vz=vignette_minzoom(size), extra=0.0)
    town_labels.append(label)
    if ZD < vignette_minzoom(size): continue
    u = (3.2 + 1.3 * size) * SC
    n_t = 1 + min(size, 4)                                                  # towers: more for bigger towns
    wall = [(x - u * 1.1, y + u * 0.35), (x + u * 1.1, y + u * 0.35), (x + u * 1.1, y - u * 0.4), (x - u * 1.1, y - u * 0.4)]
    ax.add_patch(plt.Polygon(wall, closed=True, facecolor=ST["town_wall"], edgecolor=ST["ink"], lw=0.7 * SC, zorder=8))
    for j in range(n_t):
        tx_ = x - u * 0.9 + 1.8 * u * (j + 0.5) / n_t; th = u * (1.1 + 0.5 * ((j * 7) % 3) / 2)
        tw = u * 0.42
        ax.add_patch(plt.Polygon([(tx_ - tw / 2, y - u * 0.4), (tx_ - tw / 2, y - th), (tx_ + tw / 2, y - th), (tx_ + tw / 2, y - u * 0.4)],
                                 closed=True, facecolor=ST["town_wall"], edgecolor=ST["ink"], lw=0.6 * SC, zorder=8.1))
        ax.add_patch(plt.Polygon([(tx_ - tw * 0.7, y - th), (tx_, y - th - u * 0.6), (tx_ + tw * 0.7, y - th)], closed=True,
                                 facecolor=ST["town_roof"], edgecolor=ST["ink"], lw=0.6 * SC, zorder=8.2))
    extra = 0.0                                                             # room taken by a figure right of the vignette
    if t["id"] in TOWN_FIGURES:
        # NOT drawn into the tiles: baked in at ~29 px it was smudged at zoom 13 (= zoom 12 tiles enlarged) and on
        # high-resolution screens. The tiles only keep its room free (label moved right); web/app.js draws the full-
        # resolution PNG on top, at this offset from the town point and scaled exactly like the tiles, so it stays
        # glued to the vignette at every zoom. The geometry is the same at every zoom (SC = 1), so writing it on every
        # render is harmless.
        name, hu = TOWN_FIGURES[t["id"]]
        fig_img = Image.open(ROOT / "web" / "img" / f"{name}.png")
        fh = u * hu; fw = fh * fig_img.width / fig_img.height
        town_figs.append(dict(src=f"img/{name}.png", title=name.capitalize(), lat=float(t["lat"]), lon=float(t["lon"]),
                              dx=round((u * 1.1 + 1.5 * SC) / SC, 2), dy=round(u * 0.35 / SC, 2), w=round(fw / SC, 2), h=round(fh / SC, 2)))
        extra = fw + 4.5 * SC   # stands on the wall's base line, just right of it; 3 px more than needed because app.js
                                # does not shrink it with the tiles between whole zooms (down to 0.71x)
    label["extra"] = round(extra / SC, 2)
    # The town NAMES are not drawn into the tiles (user 2026-12-15): web/app.js sets all names (towns and story places)
    # itself, after every zoom, the more important first and only where they overlap nothing (town_labels.json).
if town_figs:                                                               # (a test crop without them keeps the file)
    json.dump(town_figs, open(ROOT / "web" / "img" / "town_figures.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
if not a.crop and SC == 1:                                                  # the same at every zoom
    json.dump(town_labels, open(ROOT / "web" / "data" / "town_labels.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)

# region names: large, spaced lettering
REGIONS = [("Schwarzwald", 8.05, 47.82, 0, 2.2), ("Hegau", 8.78, 47.80, 0, 1.6), ("Linzgau", 9.33, 47.80, 0, 1.4),
           ("Thurgau", 9.1, 47.55, 0, 1.6), ("Klettgau", 8.42, 47.67, 0, 1.2), ("Baar", 8.55, 47.97, 0, 1.3),
           ("Allgäu", 9.75, 47.68, 0, 1.3), ("Bodensee", 9.47, 47.583, -22, 2.6), ("Untersee", 9.02, 47.685, -10, 1.3),
           ("Überlinger See", 9.18, 47.75, -32, 1.2),
           # northern strip, added 2026-12-13 when the area was extended to Beuron and Sigmaringen
           ("Heuberg", 8.88, 48.105, 0, 1.1), ("Oberschwaben", 9.58, 47.98, 0, 1.4), ("Donau", 9.40, 48.062, 3, 1.0),
           ("Federsee", 9.632, 48.086, -1, 0.8)]   # rotation != 0 = water lettering
WATER_ALL = unary_union(water).buffer(1.5 * SC) if water else None            # lettering may just touch the shore line
_renderer = fig.canvas.get_renderer()
def water_fit(name, x, y, rot, fs):
    """Largest font size (fs, then smaller steps down to half) at which the rotated lettering lies inside its lake;
    None if it fits at none. Lake names have a fixed size on screen, so at zoom 9-10 they would spill over the shores."""
    from shapely.affinity import rotate
    for f in (1.0, 0.85, 0.72, 0.6, 0.5):
        t = ax.text(x, y, name, fontsize=fs * f, family=ST["font"]); bb = t.get_window_extent(_renderer); t.remove()
        w, h = bb.width / 2, bb.height * 0.36                               # (the text box includes descender room)
        box = rotate(Polygon([(x - w, y - h), (x + w, y - h), (x + w, y + h), (x - w, y + h)]), -rot, origin=(x, y))
        if WATER_ALL.contains(box):                                         # (y points down here, hence -rot)
            return fs * f
    return None
# names shown only from this tile zoom on (user 2026-12-14: not in the most zoomed-out view, which on a desktop window
# is about zoom 10.5 and so shows the zoom 11 tiles shrunk)
REGION_MINZOOM = {"Untersee": 12, "Überlinger See": 12}
region_boxes = []
for name, lo, la, rot, s in REGIONS:
    x, y = px(lo, la); x, y = float(x), float(y)
    if ZD < REGION_MINZOOM.get(name, 0): continue
    if 0 <= x < WPX and 0 <= y < HPX:
        fsz = 14 * s * SC
        if rot != 0 and WATER_ALL is not None and WATER_ALL.contains(shapely.Point(x, y)):   # a lake name (not "Donau")
            fsz = water_fit(name, x, y, rot, fsz)
            if fsz is None: continue
        txt = ax.text(x, y, " ".join(name) if rot == 0 else name, ha="center", va="center", rotation=rot, fontsize=fsz,
                family=FELL_IT if rot == 0 else ST["font"], style="italic" if rot == 0 else "normal", color=ST["label"], alpha=0.85, zorder=9.5,
                path_effects=[pe.withStroke(linewidth=3 * SC, foreground=ST["hill_fill"] if rot == 0 else ST["water"])])
        # the lettering's box (centre, width and height in px at scale 1, unrotated, plus rotation) for web/app.js,
        # which keeps its place names clear of it
        txt.set_rotation(0); bb = txt.get_window_extent(_renderer); txt.set_rotation(rot)
        lo_c, la_c = lonlat(x, y)
        region_boxes.append([round(float(lo_c), 5), round(float(la_c), 5), round(bb.width / SC, 1), round(bb.height * 0.75 / SC, 1), rot])
if not a.crop and SC == 1:                                                  # per tile zoom (lake names differ)
    obs_p = ROOT / "web" / "data" / "label_obstacles.json"
    obs = json.load(open(obs_p, encoding="utf-8")) if obs_p.exists() else {}
    obs[str(Z)] = region_boxes
    json.dump(obs, open(obs_p, "w", encoding="utf-8"), ensure_ascii=False)

fig.canvas.draw()
vec = np.asarray(fig.canvas.buffer_rgba()).copy()
plt.close(fig)

# ------------------------------------------------------------------ 3) composite + ink texture
alpha = vec[..., 3:4].astype(np.float32) / 255
ink_tex = 1 - (rng.random((HPX, WPX, 1)) < 0.06) * 0.25                     # ink is not perfectly even
out = bg.astype(np.float32) * (1 - alpha) + vec[..., :3].astype(np.float32) * alpha * np.where(alpha > 0.5, ink_tex, 1)
img = Image.fromarray(np.clip(out, 0, 255).astype(np.uint8))
dst = a.out or str(ROOT / "geo" / f"map_z{Z}_{a.style}.png")
img.save(dst); print("->", dst, f"(origin {x0},{y0} px at zoom {Z})")
json.dump({"zoom": Z, "x0": x0, "y0": y0, "w": WPX, "h": HPX, "style": a.style}, open(dst.rsplit(".", 1)[0] + ".json", "w"))
