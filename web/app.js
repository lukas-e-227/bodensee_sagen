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

  const S = { places: [], placeById: {}, stories: [], storyById: {}, figures: [], figById: {}, meta: null,
              storiesByPlace: {}, mentionsByPlace: {}, filters: { tags: new Set(), figure: "", source: "" }, view: "intro", markers: {}, storiesLoaded: false, labels: {}, scrolls: {} };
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
  const TILES_V = "20261214-2344";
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
    const get = f => fetch(`data/${f}.json`).then(r => { if (!r.ok) throw new Error(f); return r.json(); });
    const [places, figures, meta] = await Promise.all([get("places"), get("figures"), get("meta")]);
    Object.assign(S, { places, figures, meta });
    places.forEach(p => { S.placeById[p.id] = p; });
    figures.forEach(f => { S.figById[f.id] = f; });
    drawMarkers();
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

  // ---------------------------------------------------------------- filters
  const storyMatches = s => {
    const f = S.filters;
    if (f.source && s.src !== f.source) return false;
    if (f.figure && !s.figures.includes(f.figure)) return false;
    if (f.tags.size && !s.tags.some(t => f.tags.has(t))) return false;
    return true;
  };
  const filtersActive = () => S.filters.tags.size > 0 || !!S.filters.figure || !!S.filters.source;
  const placeMatches = p => (S.storiesByPlace[p.id] || []).some(storyMatches) || (S.filters.tags.has("Hexenprozesse") && !!p.witch);
  function applyFilters(highlight = null) {
    const active = filtersActive();
    for (const p of S.places) {
      let state = "normal";
      if (active) state = placeMatches(p) ? "hl" : "hidden";
      if (highlight && highlight.has(p.id)) state = "sel";   // selected places stand out; the others keep their look
      S.markers[p.id].setStyle(styleFor(p, state));
      if (state === "sel") S.markers[p.id].bringToFront();
    }
    const n = S.filters.tags.size + (S.filters.figure ? 1 : 0) + (S.filters.source ? 1 : 0);
    $("#filter-count").textContent = n ? String(n) : "";
  }

  // ---------------------------------------------------------------- panel views
  const panel = $("#panel"), body = $("#panel-body");
  // The active selection (figure, motifs, source) stays until the reader removes it: it is shown on top of every view
  // except the filter view itself, which has its own controls.
  function selBar() {
    if (!filtersActive()) return null;
    const f = S.filters;
    const refresh = () => {
      syncUrl(); applyFilters();
      if (S.view === "search") search($("#search").value);
      else if (S.view === "figure" && !f.figure) go("gestalten");   // the figure page would select its figure again
      else route();
    };
    const chip = (label, drop) => el("button", { class: "chip on", title: "Auswahl aufheben", onclick: () => { drop(); refresh(); } }, label, " ×");
    return el("div", { class: "selbar" },
      el("span", { class: "muted small", text: "Nur: " }),
      f.figure && S.figById[f.figure] ? chip(S.figById[f.figure].name, () => { f.figure = ""; }) : null,
      ...[...f.tags].map(t => chip(t, () => f.tags.delete(t))),
      f.source ? chip(srcShort(f.source), () => { f.source = ""; }) : null,
      f.tags.size + !!f.figure + !!f.source > 1 ? el("button", { class: "linkish small", text: "alle aufheben",
        onclick: () => { S.filters = { tags: new Set(), figure: "", source: "" }; refresh(); } }) : null);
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

  // In a list a story is one line (title, source, motifs); clicking it opens the story on its own page (#sage/<id>)
  // in the panel. There the title is plain text (it can be selected and copied by hand) and a back button returns to
  // the list it came from.
  function storyItem(s) {
    return el("article", { class: "story" }, el("button", { class: "head", onclick: () => go(`sage/${s.id}`) },
      el("div", { class: "t", text: s.title || "(ohne Titel)" }),
      el("div", { class: "src", text: srcShort(s.src) + (s.ref ? ` · ${s.ref}` : "") }),
      s.tags.length ? el("div", { class: "tags", text: s.tags.join(" · ") }) : null));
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

  function storyList(list, pageSize = 100) {
    const wrap = el("div");
    let shown = 0;
    const more = el("button", { class: "more", text: "Weitere anzeigen" });
    const page = () => { list.slice(shown, shown + pageSize).forEach(s => wrap.insertBefore(storyItem(s), more)); shown += pageSize; if (shown >= list.length) more.remove(); };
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
    const list = filtersActive() ? all.filter(storyMatches) : all;
    const sorted = [...list].sort((a, b) => (b.src === "zimmern") - (a.src === "zimmern") || a.title.localeCompare(b.title, "de"));
    const figs = p.figures.filter(f => S.figById[f]);
    const mentioned = (S.mentionsByPlace[pid] || []).filter(s => !filtersActive() || storyMatches(s));
    const selFig = S.figById[S.filters.figure];
    // a figure chip filters this place's stories right here (click again to undo); the figure page is one link away
    const pickFig = f => { S.filters.figure = S.filters.figure === f ? "" : f; syncUrl(); showPlace(pid, true); };
    show("place",
      stepper(pid),
      el("h2", { text: p.name }),
      el("p", { class: "meta-line", text: [p.kind, p.territory ? `um 1520: ${p.territory}` : ""].filter(Boolean).join(" · ") }),
      figs.length ? el("div", {}, el("h3", { text: "Gestalten" }), el("div", { class: "chips" },
        figs.map(f => el("button", { class: "chip fig" + (S.filters.figure === f ? " on" : ""), "aria-pressed": String(S.filters.figure === f),
          title: S.filters.figure === f ? "Auswahl aufheben" : "Nur Sagen mit dieser Gestalt zeigen", onclick: () => pickFig(f), text: S.figById[f].name }))),
        selFig ? el("p", { class: "small" }, el("a", { href: `#gestalt/${encodeURIComponent(selFig.id)}`, text: `Mehr über: ${selFig.name} →` }))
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
        el("li", { class: S.filters.figure === f.id ? "sel" : null }, el("button", { onclick: () => go(`gestalt/${f.id}`), "aria-current": S.filters.figure === f.id ? "true" : null },
          el("span", { class: "name", text: (S.filters.figure === f.id ? "✓ " : "") + f.name }),
          el("span", { class: "muted small", text: `${f.n} Sagen` + (f._np != null ? ` · ${f._np} ${f._np === 1 ? "Ort" : "Orte"}` : "") })))))] : [];
    });
    show("figures", el("h2", { text: "Gestalten" }), el("p", { class: "muted", text: "Teufel, Hexen, Geister, Erdmännle und Heilige – wer in den Sagen dieser Gegend auftritt." }), ...groups.flat());
    applyFilters();
  }

  function showFigure(fid) {
    const f = S.figById[fid]; if (!f) return showFigures();
    label(f.name);
    S.filters.figure = fid;     // choosing a figure selects it: the map and every place then show only its stories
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

  function showFilter() {
    label("Filter");
    const tagCounts = {};
    S.stories.forEach(s => s.tags.forEach(t => { tagCounts[t] = (tagCounts[t] || 0) + 1; }));
    const tags = [...S.meta.tags.filter(t => tagCounts[t]), "Hexenprozesse"];
    const chips = tags.map(t => el("button", { class: "chip" + (S.filters.tags.has(t) ? " on" : ""), onclick: e => {
      S.filters.tags.has(t) ? S.filters.tags.delete(t) : S.filters.tags.add(t); e.currentTarget.classList.toggle("on"); syncUrl(); applyFilters(); } },
      t, el("span", { class: "n", text: t === "Hexenprozesse" ? S.places.filter(p => p.witch).length : tagCounts[t] })));
    const figSel = el("select", { onchange: e => { S.filters.figure = e.target.value; syncUrl(); applyFilters(); } },
      el("option", { value: "", text: "alle Gestalten" }), ...[...S.figures].sort((a, b) => a.name.localeCompare(b.name, "de"))
        .map(f => el("option", { value: f.id, text: `${f.name} (${f.n})` })));
    figSel.value = S.filters.figure;
    const srcSel = el("select", { onchange: e => { S.filters.source = e.target.value; syncUrl(); applyFilters(); } },
      el("option", { value: "", text: "alle Quellen" }), ...S.meta.sources.map(s => el("option", { value: s.id, text: `${srcShort(s.id)} (${s.n})` })));
    srcSel.value = S.filters.source;
    show("filter", el("h2", { text: "Filter" }),
      el("p", { class: "muted small", text: "Die Karte zeigt nur Orte mit passenden Sagen. Mehrere Motive werden mit »oder« verknüpft." }),
      el("label", { class: "block", text: "Motive" }), el("div", { class: "chips" }, chips),
      el("label", { class: "block", text: "Gestalt" }), figSel,
      el("label", { class: "block", text: "Quelle" }), srcSel,
      el("p", {}, el("button", { class: "more", onclick: () => { S.filters = { tags: new Set(), figure: "", source: "" }; syncUrl(); applyFilters(); showFilter(); }, text: "Alle Filter zurücksetzen" })));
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
    if (f.figure && !path.startsWith("gestalt/")) q.set("gestalt", f.figure);    // a figure page selects its figure anyway
    f.tags.forEach(t => q.append("motiv", t));
    if (f.source) q.set("quelle", f.source);
    return q.toString();
  }
  const hashFor = path => { const q = filterQuery(path); return q ? `${path}?${q}` : path; };
  function syncUrl() {
    const h = hashFor(location.hash.slice(1).split("?")[0]);
    history.replaceState(history.state, "", h ? "#" + h : location.pathname);
  }
  function readFilters(qs) {
    const q = new URLSearchParams(qs || ""), fig = q.get("gestalt") || "", src = q.get("quelle") || "";
    S.filters = { tags: new Set(q.getAll("motiv").filter(t => t === "Hexenprozesse" || S.meta.tags.includes(t))),
                  figure: S.figById[fig] ? fig : "", source: S.meta.sources.some(s => s.id === src) ? src : "" };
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
  $("#home-link").addEventListener("click", e => { e.preventDefault(); S.filters = { tags: new Set(), figure: "", source: "" }; history.pushState(null, "", location.pathname); track(); showIntro(); moveTo(AREA.getCenter(), map.getMinZoom()); });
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
