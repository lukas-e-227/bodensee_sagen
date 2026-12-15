"""Cut the story data of the existing site (site/data/*.json, read only) down to the Bodensee area -> bodensee/web/data/.

A place is in the area if it lies inside the box (area.py). A story is kept if at least one of its places is in the
area; places outside the area are removed from it (and from its "mentions"). Figures and sources are recounted.
Run it again whenever the main site data was rebuilt (data/scripts/export_site.py).

Usage (from the repo root): .venv/Scripts/python.exe bodensee/tools/export_data.py
"""
import json
from area import SITE_DATA, WEB, inside, BBOX

# General beings are shown as figures only, themes as motifs only (user 2026-12-15). build_myth.py gives a being's motif
# and its figure to the same stories, so leaving one of the two out loses nothing.
FIGURE_NOT_MOTIF = {"Teufel", "Hexen", "Riesen", "Drachen", "Wildes Heer", "Weiße Frauen", "Wassergeister", "Zwerge & Erdmännle"}
MOTIF_NOT_FIGURE = {"treasure_guardians"}     # = motif "Schätze"

load = lambda n: json.load(open(SITE_DATA / f"{n}.json", encoding="utf-8"))
places, stories, figures, meta = load("places"), load("stories"), load("figures"), load("meta")

figures = [f for f in figures if f["id"] not in MOTIF_NOT_FIGURE]
for s in stories:
    s["tags"] = [t for t in s["tags"] if t not in FIGURE_NOT_MOTIF]
    s["figures"] = [f for f in s["figures"] if f not in MOTIF_NOT_FIGURE]
for p in places: p["figures"] = [f for f in p["figures"] if f not in MOTIF_NOT_FIGURE]
meta["tags"] = [t for t in meta["tags"] if t not in FIGURE_NOT_MOTIF]

# Positions moved for this map only (the main data stays as it is), e.g. a dot placed for the drawn map's layout
MOVED = {
    "site:bodensee": (47.630, 9.325),   # the lake as a whole: with the rider drawing, left of the "Bodensee" lettering (user 2026-12-13)
}
places = [dict(p, lat=MOVED[p["id"]][0], lon=MOVED[p["id"]][1]) if p["id"] in MOVED else p for p in places]
keep_p = {p["id"]: p for p in places if inside(p["lon"], p["lat"])}
out_s = []
for s in stories:
    ps = [pid for pid in s["places"] if pid in keep_p]
    if not ps: continue
    s = dict(s, places=ps, mentions=[m for m in s.get("mentions", []) if m in keep_p])
    if s.get("flags"): s["flags"] = [f for f in s["flags"] if f["p"] in keep_p] or None
    if not s.get("flags"): s.pop("flags", None)
    out_s.append(s)

n_at = {}
for s in out_s:
    for pid in s["places"]: n_at[pid] = n_at.get(pid, 0) + 1
out_p = [dict(p, n=n_at.get(p["id"], 0)) for p in keep_p.values() if n_at.get(p["id"]) or p.get("witch")]

fig_n = {}
for s in out_s:
    for f in s["figures"]: fig_n[f] = fig_n.get(f, 0) + 1
used = {p["id"] for p in out_p}
out_f = [dict(f, n=fig_n.get(f["id"], 0), home=[h for h in f.get("home", []) if h in used]) for f in figures if fig_n.get(f["id"])]

meta = dict(meta, area={"west": BBOX[0], "south": BBOX[1], "east": BBOX[2], "north": BBOX[3]})
for src in meta["sources"]: src["n"] = sum(1 for s in out_s if s["src"] == src["id"])
meta["sources"] = [x for x in meta["sources"] if x["n"]]

(WEB / "data").mkdir(parents=True, exist_ok=True)
for name, obj in (("places", out_p), ("stories", out_s), ("figures", out_f), ("meta", meta)):
    json.dump(obj, open(WEB / "data" / f"{name}.json", "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print(f"{len(out_s)} stories at {len(out_p)} places, {len(out_f)} figures, sources: " +
      ", ".join(f"{x['id']} {x['n']}" for x in meta["sources"]))
