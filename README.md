# Sagenkarte Bodensee

A second, separate website for a smaller area, on a **drawn map in old style**. It uses the legend data of the main
project but changes nothing there: `data/` and `site/` are only read.

**Area** (`tools/area.py`, the only place it is defined): Freiburg is the north-west corner and Bregenz the south-east
corner, plus ~5 km margin. Extended north on 2026-12-13 (user) to include Beuron and Sigmaringen on the upper Danube:
lon 7.78–9.81 and lat 47.46–48.13: the southern Black Forest, the Baar, the Hochrhein, the Hegau, the upper Danube
valley and Heuberg, Lake Constance, Linzgau, Thurgau and the southern part of Upper Swabia (with the Federsee).
The area also appears in `web/app.js` (`AREA`); change both together. After a change: move the old `geo/raw/osm_*.json`
aside (fetch_geo.py skips existing files), rerun fetch_geo.py, make_tiles.py and export_data.py.

## Folders
```
bodensee/
├── tools/        Python scripts (run from this folder with ../../.venv/Scripts/python.exe)
│   ├── area.py          the map area + Web Mercator helper, imported by all tools
│   ├── fetch_geo.py     downloads elevation (Copernicus DEM) and OpenStreetMap lakes/rivers/forests -> geo/raw/
│   ├── render_map.py    draws the map for one zoom level and style -> geo/map_z<zoom>_<style>.png
│   ├── make_tiles.py    renders all zoom levels and cuts Leaflet tiles -> web/tiles/colored/
│   └── export_data.py   cuts the main site's data (site/data/*.json) to the area -> web/data/
├── geo/
│   ├── raw/             downloads (~170 MB, never edited; re-download with fetch_geo.py)
│   └── map_z*_*.png     full rendered maps (intermediate; tiles are cut from these)
├── fonts/        UnifrakturMaguntia (Fraktur) and IM FELL English, SIL Open Font License
└── web/          the website (static: index.html, app.js, style.css, data/, tiles/, fonts/)
```

## Rebuild
```
cd bodensee/tools
python fetch_geo.py          # once (skips files that exist)
python export_data.py        # after the main data changed (data/scripts/export_site.py)
python make_tiles.py         # zoom 9-12 (a few minutes); or e.g. "python make_tiles.py 12"
```
Look at it locally: `cd bodensee/web && python -m http.server 8766`, then open http://localhost:8766.

## The drawn map (render_map.py)
- It is rendered in **Web Mercator**, aligned to the tile grid, so every lake, river and town sits exactly where Leaflet
  puts the story markers.
- **Layers:**
  - parchment (generated noise)
  - relief shading or stippling from the DEM
  - lakes with shore lines ("Wasserlinien")
  - rivers
  - forests: a green wash, plus sparse tree symbols in larger forests (conifers above 650 m)
  - little town vignettes for the towns of 1520 (`data/world/towns.csv`), with lettering
  - region and lake names (`REGIONS` list)
- **Style:** `colored` (hand-coloured), chosen by the user on 2026-11-29: no hill symbols, few trees.
  Woodcut and engraving variants were tried and removed. The code can still draw hill symbols (`hills=True` in a style).
- **Map window:** the view always stays inside the area. The smallest zoom is the one at which the area just fills the
  window (recomputed on resize), so no empty borders show and nothing outside the drawn area is visible.
- Symbols and lettering keep their size on screen. Higher zoom levels show more of them (more trees, smaller towns).
- Zoom 12 is the most detailed rendered level; the site enlarges it for zoom 13.

## Website behaviour (web/app.js, 2026-11-29)
- **Selection:** clicking a dot opens the place. Selected places get a thick dark outline and are drawn on top; all other
  dots keep their normal look (no dimming). With a filter, places without a match are hidden as before.
- **Clicking empty map** undoes the selection (place, story, figure or search) and returns to the start view; on phones it
  also closes the panel.
- **Active selection** (2026-12-06): opening a figure selects it (= figure filter). The map then shows only its places and
  every place only its stories. A bar on top of the panel lists the whole selection (figure, motifs, source) with "×"
  chips and "alle aufheben"; the home link clears everything, clicking empty map keeps it.
  - It lives in the address after "?" (`#ort/<id>?gestalt=teufel&motiv=…&quelle=…`, start view `#?…`), so reload,
    shared links and Zurück/Vorwärts keep it. `route()` reads it, `syncUrl()` rewrites it on every change (no new
    history entry). Internal `#…` links are caught and keep it as well.
  - In a place, the figure chips select/unselect figures (several possible) right there (with a "Mehr über …" link to its page).
  - With a selection, a place shows "‹ previous · 3 / 17 · next ›" through the matching places (alphabetical, wraps).
  - Search only finds places/stories inside the selection; Enter opens the first result.
- **Filter view** (2026-12-15): below the controls it lists all entries that match the filters (title, places, source,
  motifs; alphabetical, 100 at a time), updated on every change. With the motif Hexenprozesse the places with recorded
  trials come first (`filterResults()`). **Gestalten = who appears, Motive = what it is about**: nothing is in both lists
  (`tools/export_data.py` leaves general beings out of the motifs and treasures out of the figures). Several choices in
  one group mean "oder", the groups together "und"; rare figures (under 7 entries) are folded away. Old links such as
  `?motiv=Teufel` or `?gestalt=treasure_guardians` are translated (`OLD_MOTIF`, `OLD_FIGURE` in app.js). The numbers behind motifs, figures and sources follow the selection in the
  other two groups (`filterCounts()`; choices without entries are dimmed). Hexenprozesse counts places and stays fixed.
- **Stories:** places, figures and search show lists of titles. Clicking a title opens the story alone in the panel
  (`#sage/<id>`); there the title is plain text and a back button ("← Radolfzell", "← Suche »…«") goes one step back
  in the history (opened directly: to the story's place). Coming back restores the list's scroll position, and search
  results come back too. The figure list marks the selected figure and shows places per figure.
- **Keyboard:** Esc empties the search field; otherwise it closes the panel (phones) or returns to the start view.
  ← / → = Zurück / Vorwärts, except while typing or when the map has the focus (arrows pan the map there).
- **Back / forward:** "← Zurück" and "Vorwärts →" at the top of the text panel (sticky). They use the browser history;
  each entry gets an index in `history.state` (highest index per tab in sessionStorage), so the buttons are greyed out at
  the ends and "Zurück" never leaves the site.
- Panel width `clamp(440px, 40vw, 660px)`, 16 px text; on phones up to 70 % of the screen height.
- Not checked in a browser yet by Claude; the user tests at http://localhost:8766.

## Title and colour themes (2026-12-13)
- Title "Sagenkarte Bodensee" in IM FELL English SC (`fonts/IMFeENsc28P.ttf`); the Fraktur font is no longer used.
- **Colour themes:** a select in the top bar switches between Nacht (default since 2026-12-13, user's choice; the
  select stays on the site), Pergament, Seeblau, Schwarzwald, Rötel, Holzschnitt and Verblasst. The choice is kept in localStorage (`sk-palette`) and set on `<html
  data-palette>` before the page paints. Each theme is a block of CSS variables at the end of `web/style.css`;
  `--tile-filter` tints the drawn map with a CSS filter (the tiles themselves are unchanged), `--mark-line` is the dot
  outline. The default is set in the inline script in `index.html`; "pergament" = the plain
  `:root` values.

## Open / next
- More legend sources for this area: see "Candidate sources" in `data/README.md` (Schreiber Freiburg 1867 and the
  Alemannia texts first, then Bächtold for the Untersee/Hegau/Swiss shore). New sources go through the main pipeline
  (`data/`), then `tools/export_data.py`.
- Map: Hegau volcanoes not emphasized; Bregenz has no town vignette (not in towns.csv); rivers heavy at low zoom.
- Hand-drawn elements (below).

## Hand-drawn pictures on the map (2026-12-13)
- The user's drawings live in `images/` (black lines on transparent PNG): Hohentwiel, Hohenhöwen, Hohenkrähen, and a
  rider standing above the lake's story dot (the dot is moved for this map only, `MOVED` in `tools/export_data.py`; the "Bodensee" lettering sits right of them) (decoration for the "Reiter über den Bodensee"; about 28 px wide zoomed out, growing faster than the hills when zoomed in (`zoomgrow`, up to ~110 px), hatching
  dropped with `simplify` so it stays an outline at that size).
  The Imperia (2026-12-14) belongs to the Konstanz town vignette (`TOWN_FIGURES` in `render_map.py`): right of the
  wall, a bit taller than the towers (3.0 u, ~29 px at scale 1). It is NOT baked into the tiles (tried: smudged,
  because zoom 13 is zoom 12 enlarged and screens are high-resolution). The tiles only keep its room free (the label
  moves right); `render_map.py` writes its offset and size to `web/img/town_figures.json`, and `app.js` draws the
  full-resolution PNG on top. Its position follows the tile scale (2^(z - tile zoom)), so it stays next to the wall;
  its size only grows (1x up to zoom 12, then 2^(z - 12)): following the tiles' ±41 % steps between whole zooms made
  it jump back and forth while zooming (user, 2026-12-14). `make_drawings.py` only prepares its PNG (`map=True`);
  rerun it before `make_tiles.py`.
- Smooth zooming (2026-12-14): during a zoom Leaflet only stretches the map, so pictures resized late and the story
  dots (canvas) grew/shrank with the map and snapped back. `app.js` now runs a frame loop from zoomstart to zoomend:
  it reads the current stretch of the dot canvas, resizes the pictures for that fractional zoom and redraws the dots
  at their on-screen size (one full canvas redraw per frame; uses Leaflet internals `_radius`, `_redraw`). The
  canvas's `_updateCircle` is replaced by one that does not round the radius (rounding made the dots jitter).
- Zoom 13 tiles (2026-12-14) are the zoom 12 map rendered at double resolution (`render_map.py --zoom 13 --scale 2`:
  `SC` = 2, level of detail `ZD` = 12), so the closest view looks as before (zoom 12 enlarged) but the lettering is
  sharp. `make_tiles.py` renders zoom 9-13.
- Place names (2026-12-15): town names are no longer drawn into the tiles. `web/app.js` (`buildLabels`,
  `layoutLabels`) sets the names of the towns and of the story places in Fraktur, after every zoom and filter change:
  most important first (towns by size, then places by number of stories; Stadt counts extra), each right of its
  vignette or dot, else left, and only where it overlaps no other name, no vignette and none of the region/lake
  lettering. `minZ` keeps small places out of the far zooms. Inputs written by `render_map.py`:
  `web/data/town_labels.json` (vignette geometry, first tile zoom with a vignette) and
  `web/data/label_obstacles.json` (boxes of the region and lake lettering per tile zoom). Not labelled: places of kind
  See/Landschaft (lettered in the tiles) and only roughly located ones ("zwischen …").
- Lake names (`REGIONS` with rotation, point inside a lake) are checked against the lake outline in `render_map.py`
  and shrunk down to half or left out where they would spill over the shore. Untersee and Überlinger See are only in
  the zoom 12-13 tiles (`REGION_MINZOOM`; the user did not want them in the most zoomed-out view, about zoom 10.5 on a
  desktop window, which shows the zoom 11 tiles shrunk).
- `tools/make_drawings.py` prepares them: crop, erase specks, thicken the lines so all drawings get the same line
  weight on the map, dark-brown ink, 140 px × size factor wide (shown at about half that, sharp on high-resolution
  screens). It writes `web/img/<name>.png` and `web/img/drawings.json`. **A new drawing = one entry in its `DRAWINGS`**
  (position, size relative to the Hohentwiel, x of the summit in the source image), then rerun it.
- `web/app.js` loads `drawings.json` and shows them as Leaflet markers in their own pane above the tiles and below the
  dots; they get the theme's `--tile-filter`, stand 8 px above their story dot and grow with the zoom (35–70 px × size;
  the user found 90–240 and 55–110 too big).

## Adding hand-drawn elements later
Planned: cartouche, compass rose, sea creatures, drawings of particular castles or towns. Two ways:
1. **Into the map image:** draw on a transparent PNG with the exact size of `geo/map_z<zoom>_<style>.png`, using its
   `.json` file for the size and pixel origin. Then composite it in `make_tiles.py` before cutting. Best for
   decoration that belongs to the map itself, such as a cartouche or sea monsters.
2. **As a Leaflet layer:** `L.imageOverlay(png, bounds)` or markers with icons for single drawings at real coordinates
   (for example a castle drawing at its position). Best for things that should stay sharp or be clickable.

## Repository and deploy (GitHub Pages, 2026-12-15)
`bodensee/` is its own git repository (the parent `C:\dev\hrr` is not one and is not published; the main
Sagenatlas in `site/` stays private, user decision 2026-12-15). `.github/workflows/pages.yml` publishes `web/` at the
Pages root on every push to `master` that changes `web/`. One-time setting on GitHub: Settings → Pages → Source
"GitHub Actions". `.gitignore` keeps out `geo/` (~430 MB of downloads and full renders).
The tools still read the parent project: `../data/world/towns.csv` and `../site/data/*.json` (see `tools/area.py`), and
run with `../.venv`. So rebuilding needs the whole `C:\dev\hrr` folder; the repository holds the tools, the drawings
and the built site, and GitHub only serves what is built locally.

## Licenses / credits (shown in the site's "Über" view)
- OpenStreetMap data: ODbL, "© OpenStreetMap contributors".
- Copernicus DEM GLO-90: © DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH 2014–2018, provided under COPERNICUS
  by the European Union and ESA.
- Fonts: SIL OFL (license texts in `fonts/`).
- Legend texts and place data: as in the main project (`data/README.md`).
