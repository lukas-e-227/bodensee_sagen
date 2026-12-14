"""Render the drawn map for every style and zoom level and cut it into Leaflet tiles: web/tiles/<style>/<z>/<x>/<y>.jpg

Usage (from bodensee/tools):  python make_tiles.py                      zoom 9-13
                              python make_tiles.py 11 12                  some zoom levels
Zoom 13 is the zoom 12 map rendered at double resolution (render_map.py --scale 2): it looks like zoom 12 enlarged, as
the site showed it before, but lines and lettering stay sharp (user 2026-12-14).
"""
import json, re, shutil, subprocess, sys, time
from PIL import Image
from area import ROOT, WEB

STYLES = ["colored"]
ZOOMS = [9, 10, 11, 12, 13]
SCALE = {13: 2}
args = sys.argv[1:]
styles = [x for x in args if x in STYLES] or STYLES
zooms = [int(x) for x in args if x.isdigit()] or ZOOMS
py = sys.executable
Image.MAX_IMAGE_PIXELS = None

for st in styles:
    for z in zooms:
        png = ROOT / "geo" / f"map_z{z}_{st}.png"
        r = subprocess.run([py, "-X", "utf8", "render_map.py", "--zoom", str(z), "--scale", str(SCALE.get(z, 1)), "--style", st, "--out", str(png)], capture_output=True, text=True)
        if r.returncode: print(r.stdout[-2000:], r.stderr[-3000:]); raise SystemExit(f"render failed: {st} z{z}")
        info = json.load(open(png.with_suffix(".json")))
        img = Image.open(png).convert("RGB")
        out = WEB / "tiles" / st / str(z)
        if out.exists(): shutil.rmtree(out)
        n = 0
        for i in range(info["w"] // 256):
            for j in range(info["h"] // 256):
                d = out / str(info["x0"] // 256 + i); d.mkdir(parents=True, exist_ok=True)
                img.crop((i * 256, j * 256, i * 256 + 256, j * 256 + 256)).save(d / f"{info['y0'] // 256 + j}.jpg", quality=84, optimize=True)
                n += 1
        print(f"{st} z{z}: {info['w']}x{info['h']} px, {n} tiles", flush=True)

# new version stamp in the site's tile URLs, so browsers do not mix cached tiles of an earlier render with the new ones
app = WEB / "app.js"
src = app.read_text(encoding="utf-8")
app.write_text(re.sub(r'const TILES_V = "[^"]*";', f'const TILES_V = "{time.strftime("%Y%m%d-%H%M")}";', src, count=1), encoding="utf-8")
print("tile version stamp updated in app.js")
