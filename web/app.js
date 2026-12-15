/* Sagenkarte Bodensee – the Sagenatlas interface on a drawn map in old style.
   Data: bodensee/tools/export_data.py (cut from the main site's data); map tiles: bodensee/tools/make_tiles.py. */
(() => {
  "use strict";
  const $ = (sel, el = document) => el.querySelector(sel);
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") n.className = v; else if (k === "text") n.textContent = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else if (v !== null && v !== undefined) n.setAttribute(k, v);
    }
    for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) n.append(k.nodeType ? k : document.createTextNode(k));
    return n;
  };
  const norm = s => (s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss");

  // the selection: motifs and figures (several each), one source
  const noFilters = () => ({ tags: new Set(), figures: new Set(), source: "" });
  const S = { places: [], placeById: {}, stories: [], storyById: {}, figures: [], figById: {}, meta: null,
              storiesByPlace: {}, mentionsByPlace: {}, filters: noFilters(), view: "intro", markers: {}, storiesLoaded: false, labels: {}, scrolls: {}, hiddenPlaces: new Set() };
  const FIG_GROUPS = [
    ["Teufel, Hexen und Zauberer", ["devil", "witch", "witch_hunter", "occult_person"]],
    ["Geister und Spuk", ["ghost", "spirit_host", "spirit"]],
    ["Naturgeister, Zwerge, Riesen und Drachen", ["dwarf", "water_spirit", "mythic_being", "giant", "dragon", "treasure"]],
    ["Heilige und Reliquien", ["saint", "relic"]],
    ["Menschen und Schwänke", ["heretic", "historical_villain", "folk_heroes", "folk_tale"]],
  ];

  // ---------------------------------------------------------------- map
  // map area = bodensee/tools/area.py (Freiburg north-west, Bregenz south-east, ~5 km margin)
  const AREA = L.latLngBounds([47.4581, 7.7771], [48.1317, 9.8121]);   // north edge: Sigmaringen + margin (2026-12-13)
  // The view always stays inside the drawn area: no empty borders, no zooming out beyond it.
  // minZoom = the zoom at which the area just covers the whole map window (recomputed when the window changes size).
  const map = L.map("map", { zoomControl: true, preferCanvas: true, zoomSnap: 0.25, zoomDelta: 0.5, maxZoom: 13,
                             maxBounds: AREA, maxBoundsViscosity: 1.0 });
  const MAPDATA = 'Gezeichnet nach Daten von &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>-Mitwirkenden und Copernicus DEM';
  // TILES_V is set by tools/make_tiles.py after each render: a new value makes browsers load the new tiles instead of
  // mixing in cached ones from an earlier render (each render differs slightly, so mixed tiles show seams).
  const TILES_V = "20261215-0026";
  L.tileLayer(`tiles/colored/{z}/{x}/{y}.jpg?v=${TILES_V}`, { minNativeZoom: 9, maxNativeZoom: 13, maxZoom: 13, attribution: MAPDATA }).addTo(map);
  function fitArea(first) {
    const z = map.getBoundsZoom(AREA, true);          // true: the area fills the window completely
    map.setMinZoom(z);
    if (first) map.setView(AREA.getCenter(), z, { animate: false });
    else if (map.getZoom() < z) map.setZoom(z, { animate: false });
    map.panInsideBounds(AREA, { animate: false });
  }
  fitArea(true);
  map.on("resize", () => fitArea(false));
  const renderer = L.canvas({ padding: 0.3 });
  // Leaflet rounds a circle's radius to whole pixels; while zooming (see the frame loop below) the dots are redrawn
  // with fractional radii every frame, and the rounding made them jitter in 1 px steps. Same drawing, no rounding.
  renderer._updateCircle = function (layer) {
    if (!this._drawing || layer._empty()) return;
    const p = layer._point, ctx = this._ctx;
    ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(layer._radius, 0.5), 0, Math.PI * 2, false);
    this._fillStroke(ctx, layer);
  };

  // ---------------------------------------------------------------- hand-drawn pictures (bodensee/images -> web/img)
  // Prepared by tools/make_drawings.py, which also writes img/drawings.json: position, size (width relative to the
  // Hohentwiel), aspect = height / width, ax/ay = the point of the picture (fraction of width/height) that sits on
  // lat/lon, lift = extra pixels upwards (clear of the story dot). Drawn above the map tiles and below the story dots;
  // like the other map symbols they keep roughly the same size on screen and grow a little with the zoom.
  map.createPane("drawings").style.zIndex = 350;      // tiles 200 < drawings < story dots (overlay pane 400)
  //
  // Smooth zooming (user 2026-12-14): Leaflet only stretches the map during a zoom animation (and while pinching);
  // marker pictures got their new size only afterwards (they lagged behind), and the story dots, drawn on a canvas that
  // is stretched with the map, grew or shrank with it and then snapped back. So on every frame of a zoom the current
  // (fractional) zoom is read from the stretch of the dot canvas, and the pictures are resized and the dots redrawn
  // for it. Pictures: sizeAt(z, p) -> [w, h, anchorX, anchorY], p = current stretch of the tiles (for the Imperia).
  const sized = [];                                   // { marker, sizeAt }
  function sizeMarker(s, z, p) {
    const el = s.marker._icon; if (!el) return;
    const [w, h, ax, ay] = s.sizeAt(z, p);
    el.style.width = w + "px"; el.style.height = h + "px"; el.style.marginLeft = -ax + "px"; el.style.marginTop = -ay + "px";
  }
  function addSized(d, sizeAt) {
    const [w, h, ax, ay] = sizeAt(map.getZoom(), tileScale(map.getZoom())).map(Math.round);
    const marker = L.marker([d.lat, d.lon], { icon: L.icon({ iconUrl: d.src, iconSize: [w, h], iconAnchor: [ax, ay], className: "drawing" }),
      pane: "drawings", interactive: false, keyboard: false, alt: d.title }).addTo(map);
    sized.push({ marker, sizeAt });
  }
  const drawingWidth = (d, z) => d.size * Math.max(35, Math.min(70, 35 + 10 * (z - 9)))
    * (d.zoomgrow ? Math.pow(d.zoomgrow, Math.max(0, z - 10)) : 1);    // zoomgrow: grows faster when zoomed in
  const drawingSize = d => z => { const w = drawingWidth(d, z), h = w * d.aspect; return [w, h, w * d.ax, h * d.ay + (d.lift || 0)]; };
  fetch("img/drawings.json").then(r => r.json()).then(list => list.forEach(d => addSized(d, drawingSize(d))))
    .catch(() => {});   // the map works without them
  // Pictures that belong to a town vignette (the Imperia at Konstanz): img/town_figures.json from tools/render_map.py
  // gives their offset (dx right, dy down from the town point to the picture's bottom-left) and size in tile pixels.
  // The tiles keep their room free; here the full-resolution PNG is drawn and scaled exactly like the tiles (Leaflet
  // shows the tiles of zoom round(z), clamped to the rendered 9-12, enlarged by 2^(z - that)), so it stays glued to
  // the vignette at every zoom but stays sharp at zoom 13 and on high-resolution screens.
  // Its SIZE does not follow those steps (between whole zooms the tiles are stretched by up to ±41 %, so the picture
  // jumped back and forth while zooming in; user 2026-12-14): like the other drawings it only grows, 1x up to zoom 12,
  // then 2^(z - 12), which is exactly the enlargement of the zoom 12 tiles. Only its POSITION follows the tile scale,
  // so it never runs into the town wall (the tiles keep a little extra room for it).
  // (zoom 13 tiles are the zoom 12 map at double resolution, so for the vignettes they count as zoom 12 enlarged 2x)
  const tileScale = z => Math.pow(2, z - Math.min(12, Math.max(9, Math.round(z))));
  const townFigSize = d => (z, p) => { const s = Math.max(1, Math.pow(2, z - 12)), w = d.w * s, h = d.h * s;
    return [w, h, -d.dx * p, h - d.dy * p]; };
  fetch("img/town_figures.json").then(r => r.json()).then(list => list.forEach(d => addSized(d, townFigSize(d))))
    .catch(() => {});

  // the frame loop: runs from zoomstart to zoomend (animated zooms, wheel and pinch)
  // dots: radius and line width times f, then ONE full redraw of the canvas (redrawing dot by dot would only clear
  // each dot's new, smaller area and leave rings of the old one)
  function setDots(f) {
    for (const [m, r, w] of dotBase) { m._radius = r * f; m.options.weight = w * f; m._updateBounds(); }
    if (renderer._redrawRequest) { L.Util.cancelAnimFrame(renderer._redrawRequest); renderer._redrawRequest = null; }
    renderer._redrawBounds = null; renderer._redraw();
  }
  let zoomRaf = 0, zoom0 = 0, dotBase = null;
  function zoomFrame() {
    const el = renderer._container;                     // the dot canvas: Leaflet stretches it exactly like the map
    const k = el ? new DOMMatrixReadOnly(getComputedStyle(el).transform).a || 1 : 1;
    const z = zoom0 + Math.log2(k), p = tileScale(zoom0) * k;
    for (const s of sized) sizeMarker(s, z, p);
    if (dotBase) setDots(1 / k);                        // same size on screen
    zoomRaf = requestAnimationFrame(zoomFrame);
  }
  map.on("zoomstart", () => {
    cancelAnimationFrame(zoomRaf); zoom0 = map.getZoom();
    dotBase = Object.values(S.markers).map(m => [m, m.options.radius, m.options.weight]);
    zoomRaf = requestAnimationFrame(zoomFrame);
  });
  map.on("zoomend", () => {
    cancelAnimationFrame(zoomRaf); zoomRaf = 0;
    if (dotBase) setDots(1);
    dotBase = null;
    const z = map.getZoom();
    for (const s of sized) sizeMarker(s, z, tileScale(z));
  });

  const radius = p => 4 + Math.min(14, Math.sqrt(Math.max(p.n, 1)) * 1.6);
  function styleFor(p, state) {
    const witchOnly = p.n === 0 && p.witch;
    const color = witchOnly ? cssVar("--witch") : cssVar("--accent");
    if (state === "hidden") return { radius: radius(p), opacity: 0, fillOpacity: 0, interactive: false };
    if (p.approx)   // only roughly located: a larger, soft, dashed circle instead of a sharp dot
      return { radius: radius(p) + 5, color: state === "sel" ? cssVar("--mark-line") : color, weight: state === "sel" ? 3 : 1.5, dashArray: "3 3", fillColor: color,
               fillOpacity: state === "sel" ? 0.6 : state === "hl" ? 0.5 : 0.28, opacity: 0.9, interactive: true, bubblingMouseEvents: false };
    return { radius: radius(p) + (state === "sel" ? 2 : 0), color: state === "sel" ? cssVar("--mark-line") : p.witch ? cssVar("--witch") : cssVar("--mark-line"),
             weight: state === "sel" ? 3.5 : p.witch ? 2.5 : 1.2, fillColor: color,
             fillOpacity: state === "sel" || state === "hl" ? 0.95 : 0.75, opacity: 1, interactive: true, bubblingMouseEvents: false };
  }
  const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  // centre a place in the part of the map that is not covered by the bottom sheet (phones)
  function focus(lat, lon, zoom) {
    let target = L.latLng(lat, lon);
    if (window.innerWidth <= 760) {
      const sheet = Math.min(window.innerHeight * 0.58, document.getElementById("panel").offsetHeight || 0);
      const pt = map.project(target, zoom).add([0, sheet / 2]);
      target = map.unproject(pt, zoom);
    }
    moveTo(target, zoom);
  }
  // Move the view without ever leaving the drawn area. flyTo ignores maxBounds during its flight (and zooms out on the
  // way), so a click near the edge overshot and then snapped back. Instead the target view is clamped to AREA first and
  // reached with a direct pan/zoom animation: start and end view both lie inside AREA, so every frame in between does too.
  function clampCenter(center, zoom) {
    const half = map.getSize().divideBy(2);
    const nw = map.project(AREA.getNorthWest(), zoom), se = map.project(AREA.getSouthEast(), zoom);
    const c = map.project(center, zoom);
    const fit = (v, lo, hi, h) => hi - lo <= 2 * h ? (lo + hi) / 2 : Math.min(Math.max(v, lo + h), hi - h);
    return map.unproject(L.point(fit(c.x, nw.x, se.x, half.x), fit(c.y, nw.y, se.y, half.y)), zoom);
  }
  function moveTo(center, zoom) {
    const z = Math.min(Math.max(zoom, map.getMinZoom()), map.getMaxZoom());
    map.setView(clampCenter(L.latLng(center), z), z, { animate: true, pan: { duration: 0.6 } });
  }

  // ---------------------------------------------------------------- data
  async function load() {
    const get = f => fetch(`data/${f}.json`, { cache: "no-cache" })   // ask the server whether the data changed (else old tags stay for days)
      .then(r => { if (!r.ok) throw new Error(f); return r.json(); });
    const [places, figures, meta] = await Promise.all([get("places"), get("figures"), get("meta")]);
    Object.assign(S, { places, figures, meta });
    places.forEach(p => { S.placeById[p.id] = p; });
    figures.forEach(f => { S.figById[f.id] = f; });
    drawMarkers();
    // place names: need the town geometry, the lettering boxes and the Fraktur font (for measuring) first
    Promise.all([get("town_labels"), get("label_obstacles"), document.fonts.load("16px Fraktur")])
      .then(([towns, obstacles]) => buildLabels(towns, obstacles)).catch(() => {});   // the map works without them
    $("#load-status").textContent = "Lade Sagentexte …";
    const stories = await get("stories");
    S.stories = stories;
    stories.forEach(s => { S.storyById[s.id] = s; s._q = norm(s.title + " " + s.text + " " + s.summary); s.places.forEach(pid => (S.storiesByPlace[pid] ||= []).push(s)); (s.mentions || []).forEach(pid => (S.mentionsByPlace[pid] ||= []).push(s)); });
    S.figures.forEach(f => {      // number of places per figure (for the figure list)
      const ids = new Set((f.home || []).filter(id => S.placeById[id]));
      stories.forEach(s => { if (s.figures.includes(f.id)) s.places.forEach(id => { if (S.placeById[id]) ids.add(id); }); });
      f._np = ids.size;
    });
    S.storiesLoaded = true;
    $("#load-status").textContent = `${stories.length} Sagen und Berichte an ${places.length} Orten.`;
    route();       // reads the selection from the address and draws the map
  }

  // Keep a hover label inside the visible map: below the dot instead of above it at the top edge, shifted sideways at
  // the left/right edge, and above the bottom sheet on phones (it covers the lower part of the map).
  function placeTip(t) {
    const el = t.getElement(); if (!el) return;
    const M = 6, size = map.getSize(), p = map.latLngToContainerPoint(t.getLatLng());
    const w = el.offsetWidth, h = el.offsetHeight;
    const panel = document.getElementById("panel");
    const sheet = window.innerWidth <= 760 && panel && !panel.classList.contains("collapsed") ? panel.offsetHeight : 0;
    const bottom = size.y - sheet;
    const dir = p.y - 4 - h - M < 0 && p.y + 4 + h + M <= bottom ? "bottom" : "top";
    let dx = 0;
    if (p.x - w / 2 < M) dx = M - (p.x - w / 2);
    else if (p.x + w / 2 > size.x - M) dx = size.x - M - (p.x + w / 2);
    t.options.direction = dir;
    t.options.offset = L.point(dx, dir === "top" ? -4 : 4);
    el.classList.toggle("shifted", dx !== 0);
    t.update();
  }

  function drawMarkers() {
    for (const p of S.places) {
      const m = L.circleMarker([p.lat, p.lon], { renderer, ...styleFor(p, "normal") }).addTo(map);
      m.bindTooltip(p.name, { className: "place-tip", direction: "top", offset: [0, -4] });
      m.on("tooltipopen", e => placeTip(e.tooltip));
      m.on("click", () => go(`ort/${p.id}`));
      S.markers[p.id] = m;
    }
  }

  // ---------------------------------------------------------------- place names (user 2026-12-15)
  // All names, of the towns and of the story places, are set here and no longer drawn into the tiles: after every zoom
  // (and filter change) they are laid out again, the most important first (towns by size, then places by their number
  // of stories), and a name is only shown where it overlaps no other name, no town vignette and none of the region and
  // lake lettering in the tiles (data/label_obstacles.json, per tile zoom). Big towns and places with many stories may
  // show from the furthest zoom, small ones only closer in (minZ). Fraktur, as the lettering in the tiles.
  // Town geometry: data/town_labels.json from tools/render_map.py (u = vignette unit, vz = first tile zoom with the
  // vignette, extra = room taken by a picture right of it, the Imperia).
  map.createPane("labels").style.zIndex = 450;        // above the dots (400), below tooltips and popups
  const LBL = { items: [], towns: [], obstacles: {}, markers: new Map(), ready: false };
  const measure = document.createElement("canvas").getContext("2d");
  const LABEL_SKIP_KINDS = new Set(["See", "Landschaft"]);   // already lettered in the tiles
  function buildLabels(towns, obstacles) {
    LBL.towns = towns; LBL.obstacles = obstacles;
    const items = [], townPlace = new Set();
    for (const t of towns) {
      const place = S.placeById[`town:${t.id}`] || null;
      if (place) townPlace.add(place.id);
      items.push({ name: t.name, lat: t.lat, lon: t.lon, town: t, place, fs: Math.round((10 + 2 * t.size) * 1.15),
        prio: 1000 + 100 * t.size + (place ? place.n : 0), minZ: t.size >= 3 ? 0 : t.size === 2 ? 10 : 10.5 });
    }
    for (const p of S.places) {
      if (townPlace.has(p.id) || p.approx || LABEL_SKIP_KINDS.has(p.kind)) continue;
      const n = p.n + (p.kind === "Stadt" ? 5 : 0);
      items.push({ name: p.name, lat: p.lat, lon: p.lon, town: null, place: p, fs: n >= 20 ? 15 : n >= 5 ? 14 : 13,
        prio: 20 * Math.sqrt(n) + (p.kind === "Stadt" ? 200 : 0), minZ: n >= 3 ? 0 : n >= 2 ? 10.25 : 11 });
    }
    for (const it of items) { measure.font = `${it.fs}px Fraktur`; it.w = measure.measureText(it.name).width + 4; }
    items.sort((a, b) => b.prio - a.prio);
    LBL.items = items; LBL.ready = true;
    layoutLabels();
  }
  function labelMarker(it) {
    let m = LBL.markers.get(it);
    if (!m) {
      m = L.marker([it.lat, it.lon], { pane: "labels", interactive: false, keyboard: false,
        icon: L.divIcon({ className: "plabel", iconSize: [0, 0], html: "<span></span>" }) });
      LBL.markers.set(it, m);
    }
    return m;
  }
  function layoutLabels() {
    if (!LBL.ready) return;
    const z = map.getZoom(), tz = Math.min(12, Math.max(9, Math.round(z))), p = tileScale(z);
    const boxes = [];
    const free = b => !boxes.some(o => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
    for (const [lo, la, w, h, rot] of LBL.obstacles[tz] || []) {   // region and lake lettering (rotated: its bounding box)
      const c = map.latLngToLayerPoint([la, lo]), r = rot * Math.PI / 180;
      const W = (Math.abs(w * Math.cos(r)) + Math.abs(h * Math.sin(r))) * p / 2, H = (Math.abs(w * Math.sin(r)) + Math.abs(h * Math.cos(r))) * p / 2;
      boxes.push([c.x - W, c.y - H, c.x + W, c.y + H]);
    }
    for (const t of LBL.towns) if (tz >= t.vz) {                    // the vignettes shown at this zoom (with the Imperia)
      const c = map.latLngToLayerPoint([t.lat, t.lon]), u = t.u * p;
      boxes.push([c.x - u * 1.1, c.y - u * 1.75, c.x + u * 1.1 + t.extra * p, c.y + u * 0.4]);
    }
    const shown = new Set();
    for (const it of LBL.items) {
      if (z < it.minZ || (it.place && S.hiddenPlaces.has(it.place.id))) continue;
      if (!it.place && tz < it.town.vz) continue;                    // a town without stories: only with its vignette
      const c = map.latLngToLayerPoint([it.lat, it.lon]), h = it.fs * 0.95;
      let gapR, gapL, cy = c.y;
      if (it.town && tz >= it.town.vz) { const u = it.town.u * p; gapR = u * 1.4 + it.town.extra * p; gapL = u * 1.4; cy = c.y - u * 0.1; }
      else { gapR = gapL = radius(it.place) + 3; }
      const right = [c.x + gapR, cy - h / 2, c.x + gapR + it.w, cy + h / 2], left = [c.x - gapL - it.w, cy - h / 2, c.x - gapL, cy + h / 2];
      const side = free(right) ? "r" : free(left) ? "l" : null;
      if (!side) continue;
      boxes.push(side === "r" ? right : left);
      const m = labelMarker(it);
      if (!m._map) m.addTo(map);
      const span = m.getElement().firstChild;
      span.textContent = it.name;
      span.style.cssText = `font-size:${it.fs}px;top:${(cy - c.y).toFixed(1)}px;` + (side === "r" ? `left:${gapR.toFixed(1)}px` : `right:${gapL.toFixed(1)}px`);
      shown.add(it);
    }
    for (const [it, m] of LBL.markers) if (!shown.has(it) && m._map) m.remove();
  }
  map.on("zoomend", layoutLabels);

  // ---------------------------------------------------------------- filters
  // skip: leave out one group ("tags", "figures" or "source"), for the numbers in the filter view
  const storyMatches = (s, skip = "") => {
    const f = S.filters;
    if (skip !== "source" && f.source && s.src !== f.source) return false;
    if (skip !== "figures" && f.figures.size && !s.figures.some(x => f.figures.has(x))) return false;
    if (skip !== "tags" && f.tags.size && !s.tags.some(t => f.tags.has(t))) return false;
    return true;
  };
  const filtersActive = () => S.filters.tags.size > 0 || S.filters.figures.size > 0 || !!S.filters.source;
  const placeMatches = p => (S.storiesByPlace[p.id] || []).some(s => storyMatches(s)) || (S.filters.tags.has("Hexenprozesse") && !!p.witch);
  function applyFilters(highlight = null) {
    const active = filtersActive();
    S.hiddenPlaces.clear();
    for (const p of S.places) {
      let state = "normal";
      if (active) state = placeMatches(p) ? "hl" : "hidden";
      if (state === "hidden") S.hiddenPlaces.add(p.id);
      if (highlight && highlight.has(p.id)) state = "sel";   // selected places stand out; the others keep their look
      S.markers[p.id].setStyle(styleFor(p, state));
      if (state === "sel") S.markers[p.id].bringToFront();
    }
    const n = S.filters.tags.size + S.filters.figures.size + (S.filters.source ? 1 : 0);
    $("#filter-count").textContent = n ? String(n) : "";
    layoutLabels();                                   // names of hidden places go, the others may take their room
  }

  // ---------------------------------------------------------------- panel views
  const panel = $("#panel"), body = $("#panel-body");
  // The active selection (figures, motifs, source) stays until the reader removes it: it is shown on top of every view
  // except the filter view itself, which has its own controls.
  function selBar() {
    if (!filtersActive()) return null;
    const f = S.filters;
    const refresh = () => {
      syncUrl(); applyFilters();
      if (S.view === "search") search($("#search").value);
      else if (S.view === "figure" && !f.figures.size) go("gestalten");   // the figure page would select its figure again
      else route();
    };
    const chip = (label, drop) => el("button", { class: "chip on", title: "Auswahl aufheben", onclick: () => { drop(); refresh(); } }, label, " ×");
    return el("div", { class: "selbar" },
      el("span", { class: "muted small", text: "Nur: " }),
      ...[...f.figures].map(x => chip(S.figById[x].name, () => f.figures.delete(x))),
      ...[...f.tags].map(t => chip(t, () => f.tags.delete(t))),
      f.source ? chip(srcShort(f.source), () => { f.source = ""; }) : null,
      f.tags.size + f.figures.size + !!f.source > 1 ? el("button", { class: "linkish small", text: "alle aufheben",
        onclick: () => { S.filters = noFilters(); refresh(); } }) : null);
  }
  // the name of the view shown at each history position (for the back button of a story)
  const label = t => { S.labels[S.histIdx] = t; };
  function show(view, ...nodes) {
    if (view !== "filter") nodes.unshift(selBar());
    S.view = view; body.replaceChildren(...nodes.filter(n => n !== null && n !== undefined && n !== false)); panel.scrollTop = 0; panel.classList.remove("collapsed");
    document.querySelectorAll("#tabs button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.view === view)));
  }
  const srcTitle = id => (S.meta.sources.find(s => s.id === id) || {}).title || id;
  const srcShort = id => ({ zimmern: "Zimmerische Chronik", schnezler: "Schnezler, Badisches Sagen-Buch I", schnezler2: "Schnezler, Badisches Sagen-Buch II",
    baader1851: "Baader 1851", baader1859: "Baader 1859", birlinger1861: "Birlinger & Buck 1861" })[id] || srcAuto(id);
  // other sources: surnames + year from meta.json, e.g. "Waibel & Flamm 1898"
  const srcAuto = id => {
    const s = S.meta && S.meta.sources.find(x => x.id === id); if (!s) return id;
    const names = s.author.replace(/\(.*?\)/g, "").split(/\s+und\s+|,/).map(a => a.trim().split(/\s+/).pop()).filter(Boolean);
    return `${names.join(" & ")} ${s.year}`.trim();
  };

  // In a list a story is one line (title, source, figures and motifs); clicking it opens the story on its own page (#sage/<id>)
  // in the panel. There the title is plain text (it can be selected and copied by hand) and a back button returns to
  // the list it came from.
  // withPlaces: also name the places of the story (for lists that are not about one place)
  function storyItem(s, withPlaces = false) {
    const about = [...s.figures.filter(f => S.figById[f]).map(f => S.figById[f].name), ...s.tags];
    const at = withPlaces ? s.places.map(id => (S.placeById[id] || {}).name).filter(Boolean) : [];
    return el("article", { class: "story" }, el("button", { class: "head", onclick: () => go(`sage/${s.id}`) },
      el("div", { class: "t", text: s.title || "(ohne Titel)" }),
      at.length ? el("div", { class: "src", text: at.slice(0, 3).join(", ") + (at.length > 3 ? " …" : "") }) : null,
      el("div", { class: "src", text: srcShort(s.src) + (s.ref ? ` · ${s.ref}` : "") }),
      about.length ? el("div", { class: "tags", text: about.join(" · ") }) : null));
  }

  function storyFull(s) {
    return el("article", { class: "story open", id: `s-${s.id}` },
      el("h2", { class: "story-title", text: s.title || "(ohne Titel)" }),
      el("div", { class: "src", text: srcShort(s.src) + (s.ref ? ` · ${s.ref}` : "") }),
      s.tags.length ? el("div", { class: "tags", text: s.tags.join(" · ") }) : null,
      el("div", { class: "body" },
      s.summary ? el("p", { class: "summary", text: s.summary }) : null,
      s.text ? el("div", { class: "text", text: s.text }) : el("p", { class: "muted", text: "Für diese Sage liegt hier noch kein Text vor – siehe Quelle." }),
      s.glossary ? el("div", { class: "gloss", text: s.glossary }) : null,
      s.figures.length ? el("div", { class: "chips" }, s.figures.filter(f => S.figById[f]).map(f =>
        el("button", { class: "chip fig", onclick: () => go(`gestalt/${f}`), text: S.figById[f].name }))) : null,
      (s.mentions || []).filter(pid => S.placeById[pid]).length ? el("div", { class: "also" }, "Erwähnt: ", ...s.mentions.filter(pid => S.placeById[pid]).flatMap((pid, i) => [i ? ", " : "",
        el("a", { href: `#ort/${encodeURIComponent(pid)}`, text: S.placeById[pid].name })])) : null,
      s.places.filter(pid => S.placeById[pid]).length > 1 ? el("div", { class: "also" }, "Verortet in: ", ...s.places.filter(pid => S.placeById[pid]).flatMap((pid, i) => [i ? ", " : "",
        el("a", { href: `#ort/${encodeURIComponent(pid)}`, text: S.placeById[pid].name })])) : null,
      (s.flags || []).filter(f => S.placeById[f.p]).length ? el("div", { class: "placenote" }, ...s.flags.filter(f => S.placeById[f.p]).map(f => {
        const at = S.placeById[f.p].name;
        const txt = `„${f.n}“ – ` + ({
          approx: `genaue Lage nicht ermittelt, Markierung bei ${at}.`,
          between: `ungefähre Lage, ${at}.`,
          uncertain: `Ortsbestimmung unsicher: es gibt mehrere Orte dieses Namens (Markierung bei ${at}).`,
        }[f.f] || "Lage ungefähr.");
        return el("div", { text: txt });
      })) : null,
      el("div", { class: "foot" }, "Quelle: ", el("a", { href: s.url, target: "_blank", rel: "noopener", text: srcTitle(s.src) }),
        s.src === "zimmern" ? " – in modernes Deutsch übertragen." : " – Rechtschreibung modernisiert."),
      el("div", { class: "foot" }, el("a", { href: `#sage/${encodeURIComponent(s.id)}`, text: "Link zu dieser Sage" }))));
  }

  function storyList(list, pageSize = 100, withPlaces = false) {
    const wrap = el("div");
    let shown = 0;
    const more = el("button", { class: "more", text: "Weitere anzeigen" });
    const page = () => { list.slice(shown, shown + pageSize).forEach(s => wrap.insertBefore(storyItem(s, withPlaces), more)); shown += pageSize; if (shown >= list.length) more.remove(); };
    more.addEventListener("click", page); wrap.append(more); page();
    return wrap;
  }

  // "‹ previous place · 3 / 17 · next place ›" through the places that match the selection (alphabetical, wraps around)
  function stepper(pid) {
    if (!filtersActive()) return null;
    const list = S.places.filter(placeMatches).sort((a, b) => a.name.localeCompare(b.name, "de"));
    const i = list.findIndex(p => p.id === pid), n = list.length;
    if (!n || (n === 1 && i === 0)) return null;
    const btn = (p, label) => el("button", { class: "linkish", onclick: () => go(`ort/${p.id}`), text: label });
    if (i < 0) return el("div", { class: "stepper" }, el("span", { class: "muted small", text: `${n} Orte in der Auswahl` }), btn(list[0], `${list[0].name} ›`));
    const prev = list[(i - 1 + n) % n], next = list[(i + 1) % n];
    return el("div", { class: "stepper" }, btn(prev, `‹ ${prev.name}`), el("span", { class: "muted small", text: `${i + 1} / ${n}` }), btn(next, `${next.name} ›`));
  }

  function showPlace(pid, stay = false) {
    const p = S.placeById[pid]; if (!p) return showIntro();
    label(p.name);
    const all = S.storiesByPlace[pid] || [];
    const list = filtersActive() ? all.filter(s => storyMatches(s)) : all;
    const sorted = [...list].sort((a, b) => (b.src === "zimmern") - (a.src === "zimmern") || a.title.localeCompare(b.title, "de"));
    const figs = p.figures.filter(f => S.figById[f]);
    const mentioned = (S.mentionsByPlace[pid] || []).filter(s => !filtersActive() || storyMatches(s));
    const on = f => S.filters.figures.has(f), selFigs = figs.filter(on);
    // a figure chip filters this place's stories right here (click again to undo); the figure page is one link away
    const pickFig = f => { if (!S.filters.figures.delete(f)) S.filters.figures.add(f); syncUrl(); showPlace(pid, true); };
    show("place",
      stepper(pid),
      el("h2", { text: p.name }),
      el("p", { class: "meta-line", text: [p.kind, p.territory ? `um 1520: ${p.territory}` : ""].filter(Boolean).join(" · ") }),
      figs.length ? el("div", {}, el("h3", { text: "Gestalten" }), el("div", { class: "chips" },
        figs.map(f => el("button", { class: "chip fig" + (on(f) ? " on" : ""), "aria-pressed": String(on(f)),
          title: on(f) ? "Auswahl aufheben" : "Nur Sagen mit dieser Gestalt zeigen", onclick: () => pickFig(f), text: S.figById[f].name }))),
        selFigs.length ? el("div", {}, selFigs.map(f => el("p", { class: "small" }, el("a", { href: `#gestalt/${encodeURIComponent(f)}`, text: `Mehr über: ${S.figById[f].name} →` }))))
               : el("p", { class: "small muted", text: "Ein Klick auf eine Gestalt zeigt nur ihre Sagen." })) : null,
      p.witch ? el("div", { class: "witch-box" }, el("h4", { text: "Hexenprozesse" }), el("p", { text: p.witch.text }),
        el("p", { class: "small" }, "Nach der Opferliste von Hartmut Hegeler (Arbeitskreis Hexenprozesse): ",
          ...p.witch.links.map((u, i) => el("a", { href: u, target: "_blank", rel: "noopener", text: i ? ` Liste ${i + 1}` : "Namen und Quellen" })))) : null,
      el("h3", { text: list.length ? `Sagen und Berichte (${list.length}${filtersActive() ? ` von ${all.length}, gefiltert` : ""})` : (all.length ? "Keine Sage passt zu den Filtern" : "") }),
      list.length ? storyList(sorted) : null,
      mentioned.length ? el("details", { class: "mentioned" },
        el("summary", { text: `Erwähnt in ${mentioned.length} weiteren Sagen` }),
        el("ul", {}, ...mentioned.map(m => el("li", {}, el("a", { href: `#sage/${encodeURIComponent(m.id)}`, text: m.title }))))) : null);
    if (!stay) focus(p.lat, p.lon, Math.max(map.getZoom(), 11));
    applyFilters(new Set([pid]));
  }

  function showStory(id) {
    const s = S.storyById[id]; if (!s) return showIntro();
    const ps = s.places.map(pid => S.placeById[pid]).filter(Boolean);
    const p = ps.find(x => x.kind !== "Landschaft") || ps[0];   // prefer a town/landmark over a region (Breisgau, Schwarzwald)
    // back to the view this story was opened from (one step back in the history); opened directly: to its place
    const prev = S.histIdx > 0 ? S.labels[S.histIdx - 1] : null;
    const back = el("button", { class: "back", text: `← ${prev || (p ? p.name : "Übersicht")}`,
      onclick: () => prev ? history.back() : go(p ? `ort/${p.id}` : "") });
    show("story", back, storyFull(s));
    label(s.title);
    if (p) focus(p.lat, p.lon, Math.max(map.getZoom(), 11));
    applyFilters(new Set(s.places));
  }

  function showFigures() {
    label("Gestalten");
    const groups = FIG_GROUPS.map(([label, kinds]) => {
      const fs = S.figures.filter(f => kinds.includes(f.kind)).sort((a, b) => b.n - a.n);
      return fs.length ? [el("div", { class: "fig-group", text: label }), el("ul", { class: "fig-list" }, fs.map(f =>
        el("li", { class: S.filters.figures.has(f.id) ? "sel" : null }, el("button", { onclick: () => go(`gestalt/${f.id}`), "aria-current": S.filters.figures.has(f.id) ? "true" : null },
          el("span", { class: "name", text: (S.filters.figures.has(f.id) ? "✓ " : "") + f.name }),
          el("span", { class: "muted small", text: `${f.n} Sagen` + (f._np != null ? ` · ${f._np} ${f._np === 1 ? "Ort" : "Orte"}` : "") })))))] : [];
    });
    show("figures", el("h2", { text: "Gestalten" }), el("p", { class: "muted", text: "Teufel, Hexen, Geister, Erdmännle und Heilige – wer in den Sagen dieser Gegend auftritt." }), ...groups.flat());
    applyFilters();
  }

  function showFigure(fid) {
    const f = S.figById[fid]; if (!f) return showFigures();
    label(f.name);
    S.filters.figures = new Set([fid]);     // choosing a figure selects it: the map and every place then show only its stories
    const sts = S.stories.filter(s => s.figures.includes(fid));
    const placeIds = new Set([...sts.flatMap(s => s.places), ...f.home]);
    const pl = [...placeIds].map(id => S.placeById[id]).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name, "de"));
    show("figure",
      el("p", { class: "meta-line" }, el("a", { href: "#gestalten", text: "← alle Gestalten" })),
      el("h2", { text: f.name }), el("p", { text: f.text }),
      pl.length ? el("div", {}, el("h3", { text: `Orte (${pl.length})` }), el("ul", { class: "place-list" },
        pl.map(p => el("li", {}, el("button", { onclick: () => go(`ort/${p.id}`), text: p.name }))))) : null,
      sts.length ? el("div", {}, el("h3", { text: `Sagen (${sts.length})` }), storyList(sts, 25)) : null);
    applyFilters(placeIds);
    if (pl.length > 1) { const b = L.latLngBounds(pl.map(p => [p.lat, p.lon])).pad(0.15); moveTo(b.getCenter(), Math.min(map.getBoundsZoom(b), 11)); }
    else if (pl.length) focus(pl[0].lat, pl[0].lon, 11);
  }

  // The entries that match the filters, below the controls of the filter view: the same selection as the dots on the map
  // (stories; with the motif Hexenprozesse also the places with recorded trials, which are no stories of their own).
  const byTitle = new Intl.Collator("de", { numeric: true, ignorePunctuation: true });
  function filterResults() {
    if (!filtersActive()) return [];
    const sts = S.stories.filter(s => storyMatches(s)).sort((a, b) => byTitle.compare(a.title, b.title));
    const trials = S.filters.tags.has("Hexenprozesse") ? S.places.filter(p => p.witch).sort((a, b) => byTitle.compare(a.name, b.name)) : [];
    return [
      trials.length ? el("div", {}, el("h3", { text: `Orte mit Hexenprozessen (${trials.length})` }), el("ul", { class: "place-list" },
        trials.map(p => el("li", {}, el("button", { onclick: () => go(`ort/${p.id}`), text: p.name }))))) : null,
      sts.length ? el("div", {}, el("h3", { text: `Sagen und Berichte (${sts.length})` }), storyList(sts, 100, true)) : null,
      !sts.length && !trials.length ? el("h3", { text: "Keine Sage passt zu den Filtern" }) : null,
    ].filter(Boolean);
  }

  // Numbers behind the motifs, figures and sources: how many entries each choice gives together with the selection in
  // the OTHER two groups (within its own group a motif or figure is added with "oder", a source replaces the current one).
  function filterCounts() {
    const n = { tags: {}, figures: {}, source: {} }, add = (o, k) => { o[k] = (o[k] || 0) + 1; };
    for (const s of S.stories) {
      if (storyMatches(s, "tags")) new Set(s.tags).forEach(t => add(n.tags, t));
      if (storyMatches(s, "figures")) new Set(s.figures).forEach(f => add(n.figures, f));
      if (storyMatches(s, "source")) add(n.source, s.src);
    }
    n.tags.Hexenprozesse = S.places.filter(p => p.witch).length;   // places, not stories: the other filters do not apply
    return n;
  }

  function showFilter() {
    label("Filter");
    const results = el("div");
    const changed = () => { syncUrl(); applyFilters(); update(); };
    const update = () => {
      const n = filterCounts();
      for (const c of chips) { const k = n[c.group][c.key] || 0; c.lastChild.textContent = k; c.classList.toggle("none", !k); }
      for (const o of srcSel.options) if (o.value) o.textContent = `${srcShort(o.value)} (${n.source[o.value] || 0})`;
      results.replaceChildren(...filterResults());
    };
    // one chip per motif ("tags") or figure ("figures"); the numbers are filled in by update()
    const chips = [];
    const chip = (group, key, name) => {
      const set = S.filters[group];
      const c = el("button", { class: "chip" + (group === "figures" ? " fig" : "") + (set.has(key) ? " on" : ""), "aria-pressed": String(set.has(key)), onclick: () => {
        if (!set.delete(key)) set.add(key);
        c.classList.toggle("on", set.has(key)); c.setAttribute("aria-pressed", String(set.has(key))); changed(); } },
        name, el("span", { class: "n" }));
      // room for the largest number this chip can show, so that the chips keep their size and place when the numbers change
      const max = key === "Hexenprozesse" ? S.places.filter(p => p.witch).length : S.stories.filter(s => s[group].includes(key)).length;
      c.lastChild.style.minWidth = `${String(max).length}ch`;
      c.group = group; c.key = key; chips.push(c); return c;
    };
    const used = new Set(S.stories.flatMap(s => s.tags));
    const tagChips = [...S.meta.tags.filter(t => used.has(t)), "Hexenprozesse"].map(t => chip("tags", t, t));
    // the figures of most stories first, the many rare ones (saints, single spirits) folded away
    const figs = [...S.figures].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name, "de")), common = figs.filter(f => f.n >= 7), rare = figs.filter(f => f.n < 7);
    const figChip = f => chip("figures", f.id, f.name);
    const srcSel = el("select", { onchange: e => { S.filters.source = e.target.value; changed(); } },
      el("option", { value: "", text: "alle Quellen" }), ...S.meta.sources.map(s => el("option", { value: s.id })));
    srcSel.value = S.filters.source;
    show("filter", el("h2", { text: "Filter" }),
      el("p", { class: "muted small", text: "Die Karte zeigt nur Orte mit passenden Sagen, die Liste unten alle passenden Einträge. Mehrere Gestalten gelten als »oder«, mehrere Motive ebenso; Gestalten und Motive zusammen als »und«." }),
      el("label", { class: "block", text: "Gestalten: Wer kommt vor?" }), el("div", { class: "chips" }, common.map(figChip)),
      rare.length ? el("details", { class: "more-figs", open: rare.some(f => S.filters.figures.has(f.id)) ? "" : null },
        el("summary", { text: `Weitere Gestalten (${rare.length})` }), el("div", { class: "chips" }, rare.map(figChip))) : null,
      el("label", { class: "block", text: "Motive: Worum geht es?" }), el("div", { class: "chips" }, tagChips),
      el("label", { class: "block", text: "Quelle" }), srcSel,
      el("p", {}, el("button", { class: "more", onclick: () => { S.filters = noFilters(); syncUrl(); applyFilters(); showFilter(); }, text: "Alle Filter zurücksetzen" })), results);
    update();
    applyFilters();
  }

  function showAbout() {
    label("Über diese Karte");
    show("about", el("h2", { text: "Über diese Karte" }),
      el("p", { text: "Die Sagenkarte verortet Sagen, Spukgeschichten und Zeugnisse des Volksglaubens zwischen Breisgau, Hegau und Bodensee – von Freiburg bis Bregenz. Die Texte stammen aus gemeinfreien Sammlungen des 19. Jahrhunderts und aus der Zimmerischen Chronik (um 1565). Die Karte ist nach alter Art gezeichnet, aber aus heutigen Geodaten erzeugt: Seen, Flüsse, Wälder und Berge liegen an ihrer wirklichen Stelle." }),
      el("p", { text: "Die Texte des 19. Jahrhunderts sind wörtlich wiedergegeben; nur die Rechtschreibung wurde behutsam modernisiert (Thal → Tal, daß → dass). Die Zimmerische Chronik ist in frühneuhochdeutscher Sprache geschrieben und wurde möglichst nah am Original in modernes Deutsch übertragen." }),
      el("p", { text: "Die Verortung erfolgte weitgehend automatisch über Ortsnamen im Text. Dabei kann eine Sage auch einmal beim falschen gleichnamigen Ort landen – der Link zur Quelle führt jeweils zum Original." }),
      el("h3", { text: "Quellen" }),
      ...S.meta.sources.map(s => el("div", { class: "result" }, el("div", { class: "t" }, el("a", { href: s.url, target: "_blank", rel: "noopener", text: `${s.author}: ${s.title} (${s.year})` })),
        el("div", { class: "s", text: `${s.text} ${s.n} Einträge. ${s.license}` }))),
      el("div", { class: "result" }, el("div", { class: "t" }, el("a", { href: S.meta.witch_source.url, target: "_blank", rel: "noopener", text: `${S.meta.witch_source.author}: ${S.meta.witch_source.title}` })),
        el("div", { class: "s", text: "Für die Hexenprozesse werden nur Anzahl, Zeitraum und Ausgang der Verfahren je Ort zusammengefasst; Namen und Belege stehen in den verlinkten Listen." })),
      el("h3", { text: "Karte" }),
      el("p", { class: "small", text: "Gezeichnete Karte: eigene Darstellung nach Daten von © OpenStreetMap-Mitwirkenden (ODbL) und dem Höhenmodell Copernicus DEM GLO-90 (© DLR e.V. 2010–2014 und © Airbus Defence and Space GmbH 2014–2018, bereitgestellt im Rahmen von COPERNICUS durch die Europäische Union und die ESA). Schriften: UnifrakturMaguntia und IM FELL English (SIL Open Font License). Ortsdaten: Wikidata (CC0) und GeoNames (CC BY 4.0). Herrschaften um 1520 nach eigener Zusammenstellung, u. a. auf Basis des Datensatzes von R. Roller (ETH Zürich)." }),
      el("p", { class: "small muted", text: `Datenstand: ${S.meta.built}` }));
    applyFilters();
  }

  function showIntro() {
    label("Übersicht");
    show("intro", el("section", { class: "intro" },
      el("h2", { text: "Willkommen" }),
      el("p", { text: "Diese Karte versammelt Sagen, Spukgeschichten und Zeugnisse des Volksglaubens zwischen Breisgau, Hegau und Bodensee – aus den Sagensammlungen des 19. Jahrhunderts und aus der Zimmerischen Chronik des 16. Jahrhunderts, eingezeichnet in eine Karte nach alter Art." }),
      el("p", {}, el("strong", { text: "Klicken Sie auf einen Ort" }), ", um seine Sagen und Gestalten zu sehen, oder durchstöbern Sie die ", el("a", { href: "#gestalten", text: "Gestalten" }), " vom Teufel bis zum Erdmännle."),
      el("p", { class: "legend" }, el("span", { class: "dot" }), " Ort mit Sagen   ", el("span", { class: "dot witch" }), " Hexenprozesse überliefert"),
      el("p", { class: "muted", text: S.storiesLoaded ? `${S.stories.length} Sagen und Berichte an ${S.places.length} Orten.` : "Lade Daten …" })));
    applyFilters();
  }

  // ---------------------------------------------------------------- search
  let searchTimer;
  $("#search").addEventListener("input", e => { clearTimeout(searchTimer); searchTimer = setTimeout(() => search(e.target.value), 200); });
  // Enter opens the first result; Esc empties the field (see the keyboard section)
  $("#search").addEventListener("keydown", e => {
    if (e.key !== "Enter") return;
    clearTimeout(searchTimer); search(e.target.value);
    if (S.searchFirst) { const h = S.searchFirst; e.target.blur(); go(h); }
  });
  function search(q) {
    const nq = norm(q.trim());
    S.searchFirst = null;
    if (nq.length < 2) { if (S.view === "search") route(); return; }
    const act = filtersActive();     // with a selection, only places and stories inside it are found
    const places = S.places.filter(p => norm(p.name).includes(nq) && (!act || placeMatches(p))).sort((a, b) => b.n - a.n).slice(0, 12);
    const figs = S.figures.filter(f => norm(f.name).includes(nq));
    const sts = S.stories.filter(s => s._q.includes(nq) && (!act || storyMatches(s))).sort((a, b) => norm(b.title).includes(nq) - norm(a.title).includes(nq)).slice(0, 60);
    label(`Suche »${q.trim()}«`); S.searchAt = S.histIdx;     // Zurück from a result comes back to these results
    S.searchFirst = places.length ? `ort/${places[0].id}` : figs.length ? `gestalt/${figs[0].id}` : sts.length ? `sage/${sts[0].id}` : null;
    show("search", el("h2", { text: `Suche: »${q}«` }),
      act ? el("p", { class: "muted small", text: "Gesucht wird nur in der Auswahl oben." }) : null,
      S.searchFirst ? el("p", { class: "muted small", text: "Eingabetaste öffnet den ersten Treffer." }) : null,
      places.length ? el("div", {}, el("h3", { text: "Orte" }), ...places.map(p => el("div", { class: "result" },
        el("button", { onclick: () => go(`ort/${p.id}`) }, el("div", { class: "t", text: p.name }), el("div", { class: "s", text: `${p.kind} · ${p.n} Sagen` }))))) : null,
      figs.length ? el("div", {}, el("h3", { text: "Gestalten" }), el("div", { class: "chips" }, figs.map(f => el("button", { class: "chip fig", onclick: () => go(`gestalt/${f.id}`), text: f.name })))) : null,
      el("h3", { text: sts.length ? `Sagen (${sts.length}${sts.length === 60 ? "+" : ""})` : "Keine Sagen gefunden" }),
      ...sts.map(s => el("div", { class: "result" }, el("button", { onclick: () => go(`sage/${s.id}`) },
        el("div", { class: "t", text: s.title }), el("div", { class: "s", text: `${s.places.map(id => (S.placeById[id] || {}).name).filter(Boolean).slice(0, 3).join(", ")} · ${srcShort(s.src)}` })))));
    applyFilters(new Set([...places.map(p => p.id), ...sts.flatMap(s => s.places)]));
  }

  // ---------------------------------------------------------------- routing (#ort/<id>, #gestalt/<id>, #sage/<id>, #gestalten, #filter, #ueber)
  // The selection travels in the address after "?": #ort/radolfzell?gestalt=teufel&motiv=Schätze&quelle=zimmern
  // (on the start view: #?gestalt=teufel). The address is the truth: route() reads the selection from it, and every
  // change of the selection rewrites it (syncUrl, without a new history entry). Reload, shared links and Zurück keep it.
  function filterQuery(path = "") {
    const f = S.filters, q = new URLSearchParams();
    if (!path.startsWith("gestalt/")) f.figures.forEach(x => q.append("gestalt", x));    // a figure page selects its figure anyway
    f.tags.forEach(t => q.append("motiv", t));
    if (f.source) q.set("quelle", f.source);
    return q.toString();
  }
  const hashFor = path => { const q = filterQuery(path); return q ? `${path}?${q}` : path; };
  function syncUrl() {
    const h = hashFor(location.hash.slice(1).split("?")[0]);
    history.replaceState(history.state, "", h ? "#" + h : location.pathname);
  }
  // Until 2026-12-15 general beings were motifs as well, and treasures also a figure: old links still find them.
  const OLD_MOTIF = { "Teufel": "devil", "Hexen": "witches", "Riesen": "giants", "Drachen": "dragons", "Wildes Heer": "wild_hunt",
    "Weiße Frauen": "white_lady", "Wassergeister": "nixies", "Zwerge & Erdmännle": "erdmaennle" }, OLD_FIGURE = { treasure_guardians: "Schätze" };
  function readFilters(qs) {
    const q = new URLSearchParams(qs || ""), src = q.get("quelle") || "", tags = q.getAll("motiv"), figs = q.getAll("gestalt");
    S.filters = { tags: new Set([...tags, ...figs.map(f => OLD_FIGURE[f])].filter(t => t === "Hexenprozesse" || S.meta.tags.includes(t))),
                  figures: new Set([...figs, ...tags.map(t => OLD_MOTIF[t])].filter(f => S.figById[f])),
                  source: S.meta.sources.some(s => s.id === src) ? src : "" };
  }
  const dec = s => { try { return decodeURIComponent(s); } catch (e) { return s; } };
  const go = h => { const full = hashFor(h); if (dec(location.hash.slice(1)) === dec(full)) route(); else location.hash = full; };
  // internal links (#ort/…, #sage/…) keep the selection too
  document.addEventListener("click", e => {
    const a = e.target.closest && e.target.closest('a[href^="#"]');
    if (!a || a.id === "home-link" || a.target || e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
    e.preventDefault(); go(dec(a.getAttribute("href").slice(1)));
  });
  // history position: every entry of this site gets an index in history.state; the highest index is kept per tab
  const store = { get: () => { try { return +sessionStorage.getItem("histMax") || 0; } catch (e) { return 0; } },
                  set: v => { try { sessionStorage.setItem("histMax", String(v)); } catch (e) {} } };
  S.histIdx = 0; S.histMax = store.get();
  function track() {
    const st = history.state;
    S.histNav = !!(st && typeof st.idx === "number");
    if (S.histNav) S.histIdx = st.idx;                                 // came here with back/forward or a reload
    else {                                                              // a new entry
      S.histIdx = (S.histPrev === undefined ? 0 : S.histPrev + 1); S.histMax = S.histIdx; store.set(S.histMax);
      history.replaceState({ idx: S.histIdx }, "");
    }
    if (S.histIdx > S.histMax) { S.histMax = S.histIdx; store.set(S.histMax); }
    S.histPrev = S.histIdx;
    $("#nav-back").disabled = S.histIdx <= 0;
    $("#nav-fwd").disabled = S.histIdx >= S.histMax;
  }
  $("#nav-back").addEventListener("click", () => { if (S.histIdx > 0) history.back(); });
  $("#nav-fwd").addEventListener("click", () => { if (S.histIdx < S.histMax) history.forward(); });
  function route() {
    if (S.histPrev !== undefined) S.scrolls[S.histPrev] = panel.scrollTop;
    track();
    if (!S.meta || !S.storiesLoaded) return;
    routeView();
    if (S.histNav && S.scrolls[S.histIdx]) panel.scrollTop = S.scrolls[S.histIdx];
  }
  function routeView() {
    const raw = location.hash.slice(1), qi = raw.indexOf("?");
    readFilters(qi < 0 ? "" : raw.slice(qi + 1));
    const h = dec(qi < 0 ? raw : raw.slice(0, qi));
    const [kind, ...rest] = h.split("/"); const id = rest.join("/");
    if (S.searchAt === S.histIdx && norm($("#search").value.trim()).length >= 2) return search($("#search").value);
    if (kind === "ort") showPlace(id);
    else if (kind === "gestalt" && OLD_FIGURE[id]) { S.filters.tags.add(OLD_FIGURE[id]); history.replaceState(history.state, "", "#" + hashFor("filter")); showFilter(); }
    else if (kind === "gestalt") showFigure(id);
    else if (kind === "sage") showStory(id);
    else if (kind === "gestalten") showFigures();
    else if (kind === "filter") showFilter();
    else if (kind === "ueber") showAbout();
    else showIntro();
  }
  window.addEventListener("hashchange", route);
  document.querySelectorAll("#tabs button").forEach(b => b.addEventListener("click", () =>
    go({ filter: "filter", figures: "gestalten", about: "ueber" }[b.dataset.view])));
  $("#home-link").addEventListener("click", e => { e.preventDefault(); S.filters = noFilters(); history.pushState(null, "", location.pathname); track(); showIntro(); moveTo(AREA.getCenter(), map.getMinZoom()); });
  $("#panel-close").addEventListener("click", () => panel.classList.add("collapsed"));
  // back to the start view; the selection stays (it is in the address)
  function toStart() {
    if (S.view === "intro") return;
    const q = filterQuery();
    history.pushState(null, "", q ? `${location.pathname}#?${q}` : location.pathname); track(); showIntro(); $("#search").value = "";
  }
  map.on("click", () => {
    toStart();
    if (window.innerWidth <= 760) panel.classList.add("collapsed");
  });

  // ---------------------------------------------------------------- keyboard
  // Esc: in the search field it empties the field; elsewhere it closes the panel on phones and returns to the start
  // view on wider screens. ← / →: Zurück / Vorwärts (not while typing, and not when the map has the focus: there the
  // arrow keys move the map).
  document.addEventListener("keydown", e => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const t = e.target, inField = !!(t.closest && t.closest("input, select, textarea"));
    if (e.key === "Escape") {
      if (t.id === "search") {
        e.preventDefault();
        if (t.value) { t.value = ""; clearTimeout(searchTimer); S.searchFirst = null; if (S.view === "search") route(); } else t.blur();
        return;
      }
      if (inField) return;
      if (window.innerWidth <= 760) panel.classList.add("collapsed"); else toStart();
    } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !inField && !(t.closest && t.closest("#map"))) {
      e.preventDefault(); $(e.key === "ArrowLeft" ? "#nav-back" : "#nav-fwd").click();
    }
  });

  // ---------------------------------------------------------------- colour themes (default Nacht; see README)
  const palSel = $("#palette");
  palSel.value = document.documentElement.dataset.palette;
  if (!palSel.value) { palSel.value = "nacht"; document.documentElement.dataset.palette = "nacht"; }   // unknown stored value
  palSel.addEventListener("change", () => {
    const v = palSel.value;
    document.documentElement.dataset.palette = v;
    try { localStorage.setItem("sk-palette", v); } catch (e) {}
    if (S.meta && S.storiesLoaded) routeView();   // redraw the view so the map dots take the new colours
  });

  load().catch(err => { $("#load-status").textContent = "Die Daten konnten nicht geladen werden (" + err.message + "). Die Seite muss über einen Webserver geöffnet werden."; });
})();
