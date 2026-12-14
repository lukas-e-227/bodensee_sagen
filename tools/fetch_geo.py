"""Download the base geodata for the drawn map into bodensee/geo/raw/ (skips files that already exist).

- Elevation: Copernicus DEM GLO-90 (90 m), public tiles on AWS. License: free use with attribution
  ("produced using Copernicus WorldDEM-90 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided
  under COPERNICUS by the European Union and ESA; all rights reserved" -> see the site's credits).
- Lakes, rivers, forests: OpenStreetMap via the Overpass API (ODbL, "© OpenStreetMap contributors").

Usage (from the repo root): .venv/Scripts/python.exe bodensee/tools/fetch_geo.py
"""
import json, math, subprocess, sys, time, urllib.parse, urllib.request
from area import BBOX, GEO_RAW

UA = {"User-Agent": "hrr-sagenkarte/0.1 (local research project)"}
W, S, E, N = BBOX
PAD = 0.02
bb = f"{S - PAD},{W - PAD},{N + PAD},{E + PAD}"   # Overpass order: south,west,north,east

def get(url, data=None, timeout=600):
    req = urllib.request.Request(url, data=data, headers=UA)
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r: return r.read()
        except Exception as e:
            print("   retry:", e); time.sleep(10 * (attempt + 1))
    raise SystemExit(f"failed: {url}")

def overpass(query, timeout=900):
    """Overpass via curl: Python's certificate check fails on overpass-api.de's chain on this machine (2026-11-29),
    curl (Windows certificate store) verifies it fine. Certificate checking stays on."""
    for attempt in range(4):
        r = subprocess.run(["curl", "-sS", "--fail", "--max-time", str(timeout), "-A", UA["User-Agent"],
                            "--data-urlencode", "data@-", "https://overpass-api.de/api/interpreter"],
                           input=query.encode(), capture_output=True)
        if r.returncode == 0: return r.stdout
        print("   retry:", r.stderr.decode(errors="replace").strip()[:200]); time.sleep(20 * (attempt + 1))
    raise SystemExit("failed: overpass")

GEO_RAW.mkdir(parents=True, exist_ok=True)

# ---------------------------------------------------------------- DEM tiles (1 x 1 degree)
for lat in range(math.floor(S - PAD), math.floor(N + PAD) + 1):
    for lon in range(math.floor(W - PAD), math.floor(E + PAD) + 1):
        name = f"Copernicus_DSM_COG_30_N{lat:02d}_00_E{lon:03d}_00_DEM"
        out = GEO_RAW / f"{name}.tif"
        if out.exists(): continue
        print("DEM", name)
        out.write_bytes(get(f"https://copernicus-dem-90m.s3.amazonaws.com/{name}/{name}.tif"))

# ---------------------------------------------------------------- OpenStreetMap (Overpass)
QUERIES = {
    "osm_water": f'[out:json][timeout:300];(way["natural"="water"]({bb});relation["natural"="water"]({bb}););out geom qt;',
    "osm_rivers": f'[out:json][timeout:300];way["waterway"="river"]({bb});out geom qt;',
    "osm_streams": f'[out:json][timeout:300];way["waterway"="stream"]["name"]({bb});out geom qt;',
}
# forests are many polygons: four quarters keep each answer small enough
mx, my = (W + E) / 2, (S + N) / 2
for k, (s, w, n, e) in enumerate([(S - PAD, W - PAD, my, mx), (S - PAD, mx, my, E + PAD), (my, W - PAD, N + PAD, mx), (my, mx, N + PAD, E + PAD)]):
    q = f"{s},{w},{n},{e}"
    QUERIES[f"osm_forest_{k}"] = (f'[out:json][timeout:600];(way["landuse"="forest"]({q});way["natural"="wood"]({q});'
                                  f'relation["landuse"="forest"]({q});relation["natural"="wood"]({q}););out geom qt;')
for name, q in QUERIES.items():
    out = GEO_RAW / f"{name}.json"
    if out.exists(): continue
    print("OSM", name)
    raw = overpass(q)
    json.loads(raw)            # fail loudly on an error page instead of saving it
    out.write_bytes(raw); print(f"   {len(raw) / 1e6:.1f} MB"); time.sleep(5)
print("done")
