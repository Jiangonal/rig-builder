// Rig Builder - interactive MOLLE layout + compatibility checker.
// Uses the same engine (src/engine/molle.js) and data (dist/db.json) as the test suite.
import { checkLayout, resolveFields, footprint, dimsIn } from "../src/engine/molle.js";
import { MOUNTABLE, HOSTS, mountCandidates, mountableOnto, insertPockets, insertCandidates } from "../src/engine/attach.js";

const COL = 34, IN = 24;                         // px per PALS column / per inch (one standard row)
const LEVELS = ["error", "warn", "unknown", "info", "ok"];
const LEVEL_LABEL = { error: "Error", warn: "Warning", unknown: "Unknown", info: "Info", ok: "OK" };
const LEVEL_COLOR = { error: "#c8453c", warn: "#d39a1f", unknown: "#8a8f98", info: "#3d7fc4", ok: "#3f9d5a" };
const CAT_LABEL = { placard: "Placards", chest_rig: "Chest rigs", chest_rig_front: "Rig fronts", back_panel: "Back panels", plate_carrier: "Plate carriers", plate_bag: "Plate bags", flap: "Front flaps", belt: "Belts", harness: "Harnesses" };
const STORE = "rigbuilder:v1";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// ---------------------------------------------------------------- data
const db = await (await fetch(new URL("../dist/db.json", import.meta.url), { cache: "no-store" })).json();
const PLATFORMS = Object.fromEntries(db.platforms.map((p) => [p.id, p]));
const POUCHES = Object.fromEntries(db.pouches.map((p) => [p.id, p]));
const RETAILERS = Object.fromEntries(db.retailers.map((r) => [r.id, r]));
const ALL = { ...PLATFORMS, ...POUCHES, ...Object.fromEntries(db.inserts.map((i) => [i.id, i])) };

// ---------------------------------------------------------------- images
// Product photos are hotlinked from the maker / retailer page recorded in data/images.json.
// `trim` = box around the product (fractions), `grid` = where each MOLLE field sits on a platform photo.
const IMAGES = db.images ?? {};
const FRONT_FACES = new Set(["front", "front_top", "front_bottom"]);
const cssUrl = (u) => `url("${String(u).replace(/["\\\n]/g, encodeURIComponent)}")`;
/** Photo cropped to the product and fitted (contain) inside a box of aspect `boxAspect` (w/h). */
function photoHtml(id, boxAspect = 1, cls = "") {
  const im = IMAGES[id];
  if (!im?.url) return `<div class="photo none ${cls}"></div>`;
  const [tx, ty, tw, th] = im.show ?? im.crop ?? im.trim ?? [0, 0, 1, 1];   // show/crop = measured by hand, trim = auto
  const a = im.size ? (tw * im.size[0]) / (th * im.size[1]) : 1;
  const w = a >= boxAspect ? 100 : (a / boxAspect) * 100, h = a >= boxAspect ? (boxAspect / a) * 100 : 100;
  return `<div class="photo ${cls}"><div class="crop" style="left:${(100 - w) / 2}%;top:${(100 - h) / 2}%;width:${w}%;height:${h}%;${bgRegion(im.url, [tx, ty, tw, th])}"></div></div>`;
}
const bgPos = (t, sz) => (sz >= 1 ? 0 : (t / (1 - sz)) * 100);
/** background-* CSS that shows region r ([x, y, w, h] fractions of the photo) across the whole element. */
const bgRegion = (url, r) => `background-image:${esc(cssUrl(url))};background-size:${100 / r[2]}% ${100 / r[3]}%;background-position:${bgPos(r[0], r[2])}% ${bgPos(r[1], r[3])}%`;
const thumb = (id) => photoHtml(id, 1, "thumb");
/**
 * Pouch photo on the grid.
 * - `quad` (front-face corners of an angled photo): the face is perspective-corrected onto the footprint
 *   in the browser (CSS matrix3d, see applyQuads) - a straight-on view without re-hosting the photo.
 * - else the measured pouch BODY box is stretched exactly onto the footprint, so its edges land on the
 *   column and row lines. The SHOW box (body + antenna, tabs...) is drawn around it.
 * Magazines in the photo are always cropped away (mag pouches draw only the body); drawn mags are optional.
 */
function pouchPhotoHtml(id, boxAspect, real = null) {
  const im = IMAGES[id];
  if (im?.quad) {
    const [W, H] = im.size ?? [1000, 1000];
    return `<div class="photo fitted qclip"><img class="qimg" src="${esc(im.url)}" alt="" draggable="false" referrerpolicy="no-referrer"
      data-quad="${esc(JSON.stringify(im.quad.map(([x, y]) => [x * W, y * H])))}" style="width:${W}px;height:${H}px"></div>`;
  }
  if (!im?.body) return photoHtml(id, boxAspect);
  const [bx, by, bw, bh] = im.body, s = magsOf(POUCHES[id]) ? im.body : (im.show ?? im.body);
  // real = [width, height] of the pouch's published size as a fraction of its footprint: the photo is drawn at true size,
  // centred on its columns (a 3.5in-wide pouch on 2 columns overhangs a little either side instead of being squeezed).
  const at = real ? ` style="inset:auto;left:${((1 - real[0]) / 2) * 100}%;top:0;width:${real[0] * 100}%;height:${real[1] * 100}%"` : "";
  return `<div class="photo fitted"${at}><div class="crop" style="left:${((s[0] - bx) / bw) * 100}%;top:${((s[1] - by) / bh) * 100}%;width:${(s[2] / bw) * 100}%;height:${(s[3] / bh) * 100}%;${bgRegion(im.url, s)}"></div></div>`;
}

// ---------------------------------------------------------------- perspective correction
/** 3x3 homography taking the unit square (0,0),(1,0),(1,1),(0,1) to quad p0..p3. */
function unitToQuad([[x0, y0], [x1, y1], [x2, y2], [x3, y3]]) {
  const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2, sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
  let g = 0, h = 0;
  if (Math.abs(sx) > 1e-9 || Math.abs(sy) > 1e-9) { const den = dx1 * dy2 - dx2 * dy1; g = (sx * dy2 - dx2 * sy) / den; h = (dx1 * sy - sx * dy1) / den; }
  return [[x1 - x0 + g * x1, x3 - x0 + h * x3, x0], [y1 - y0 + g * y1, y3 - y0 + h * y3, y0], [g, h, 1]];
}
function inv3(m) {
  const [[a, b, c], [d, e, f], [g, h, i]] = m, A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C;
  return [[A / det, -(b * i - c * h) / det, (b * f - c * e) / det], [B / det, (a * i - c * g) / det, -(a * f - c * d) / det], [C / det, -(a * h - b * g) / det, (a * e - b * d) / det]];
}
const mul3 = (m, n) => m.map((r) => [0, 1, 2].map((j) => r[0] * n[0][j] + r[1] * n[1][j] + r[2] * n[2][j]));
/** Position every perspective-corrected photo so its front-face quad fills its box exactly. */
function applyQuads(root = document) {
  for (const img of root.querySelectorAll("img.qimg")) {
    const box = img.parentElement, W = box.offsetWidth, H = box.offsetHeight;
    if (!W || !H) continue;
    const m = mul3([[W, 0, 0], [0, H, 0], [0, 0, 1]], inv3(unitToQuad(JSON.parse(img.dataset.quad))));
    img.style.transform = `matrix3d(${m[0][0]},${m[1][0]},0,${m[2][0]},${m[0][1]},${m[1][1]},0,${m[2][1]},0,0,1,0,${m[0][2]},${m[1][2]},0,${m[2][2]})`;
  }
}
window.addEventListener("resize", () => applyQuads());

// ---------------------------------------------------------------- drawn magazines
// Real mags are cropped out of the photos; these are drawn instead, so they can be switched on/off.
// Length = overall magazine length (in); width = the wide side seen from the front (in).
const MAG = {
  ar15_stanag: { len: 7.6, w: 2.4, curve: 0.25, color: "#2a2b2d" }, sr25_308: { len: 6.6, w: 2.7, curve: 0.1, color: "#2a2b2d" },
  ak: { len: 8.5, w: 2.6, curve: 1.0, color: "#3a2f28" }, rifle_multi: { len: 7.6, w: 2.4, curve: 0.25, color: "#2a2b2d" },
  f88_aug: { len: 7.4, w: 2.9, curve: 0.2, color: "#3b3e3a" }, smg_large: { len: 7.0, w: 1.4, curve: 0, color: "#262626" },
  pistol_double_stack: { len: 5.0, w: 1.35, curve: 0, color: "#1f1f1f", pistol: true }, pistol_or_utility: { len: 5.0, w: 1.3, curve: 0, color: "#1f1f1f", pistol: true },
};
/** { fmt, count } when the pouch holds magazines, else null. */
function magsOf(p) {
  if (!p || !["rifle_mag", "pistol_mag", "mixed_mag"].includes(p.pouch_type)) return null;
  const c = (p.capacity ?? []).find((x) => MAG[x.mag_format] && x.count);
  return c ? { fmt: c.mag_format, count: c.count } : null;
}
function magSvg(spec, w, h) {
  // viewBox in inches: wide side of the mag, baseplate at the top (stored floorplate-up)
  const W = spec.w, L = h, bend = spec.curve, ribs = spec.pistol ? "" : [0.25, 0.42, 0.59].map((t) => `<line x1="${0.18 * W}" x2="${0.82 * W}" y1="${t * L}" y2="${t * L}" stroke="#ffffff22" stroke-width="0.05"/>`).join("");
  const bv = bend * (L / spec.len), body = `M0 0.12 L${W} 0.12 L${W + bv} ${L} L${bv} ${L} Z`;
  return `<svg viewBox="-0.1 -0.25 ${W + Math.abs(bend * (L / spec.len)) + 0.2} ${L + 0.3}" preserveAspectRatio="none" width="${w}%" height="100%">
    <path d="${body}" fill="${spec.color}"/><rect x="-0.08" y="-0.22" width="${W + 0.16}" height="${spec.pistol ? 0.45 : 0.35}" rx="0.08" fill="${spec.color}" stroke="#000" stroke-width="0.04"/>
    <rect x="${0.06 * W}" y="0.3" width="${0.88 * W}" height="${L * 0.75}" fill="#ffffff0d"/>${ribs}</svg>`;
}
/** Mags standing in a pouch: drawn behind the pouch photo, sticking out of its top by (mag length - pouch height). */
function magsHtml(p, g) {
  const m = magsOf(p);
  if (!m || state.showMags === false || g.unknown) return "";
  const spec = MAG[m.fmt], pouchW = g.w * 1.5, pouchH = g.h / g.k;
  const out = Math.max(0.8, spec.len - pouchH * 0.85);                  // how far the mag stands proud of the pouch
  const slot = pouchW / m.count, mw = Math.min(spec.w, slot * 0.86);
  const svgs = Array.from({ length: m.count }, () => `<div class="mag" style="width:${(slot / pouchW) * 100}%">${magSvg(spec, (mw / slot) * 100, out + 0.4)}</div>`).join("");
  return `<div class="mags" style="top:${(-out / pouchH) * 100}%;height:${((out + 0.4) / pouchH) * 100}%">${svgs}</div>`;
}

// ---------------------------------------------------------------- state
// A build is a FRONT (the platform picked in step 1) and an optional BACK:
//   { kind: "panel", platformId }  a separate back panel that mates with the front (SORD SCS / CR backs)
//   { kind: "integral" }           the same carrier's own rear MOLLE, customised as its own view
// Each view keeps its own size, grid overrides and placements; pouch ids (p1, p2...) are unique across both.
// A platform starts at the size its photo shows (images.json photo_size), so the default grid lines up with the photo.
const photoSize = (platformId) => IMAGES[platformId]?.photo_size ?? null;
const blankView = (platformId) => ({ platformId, size: photoSize(platformId), overrides: {}, placements: [] });
const EXAMPLE = {
  step: 3, seq: 4, pouchOverrides: {}, back: null,
  front: { ...blankView("haley-mod-placard"), placements: [
    { id: "p1", pouch: "esstac-kywi-single-shorty", field: "front", col: 0, row: 0 },
    { id: "p2", pouch: "esstac-kywi-single-shorty", field: "front", col: 2, row: 0 },
    { id: "p3", pouch: "spiritus-spud", field: "front", col: 4, row: 1 },
  ] },
};
let state = migrate(load()) ?? structuredClone(EXAMPLE);
let selected = null;
let aligning = false;
let catFilter = "";
let VIEW = "front";                 // the view being rendered right now
const results = {};                 // checkLayout result per view

function load() {
  try {
    if (location.hash.length > 1) return JSON.parse(decodeURIComponent(atob(location.hash.slice(1))));
    return JSON.parse(localStorage.getItem(STORE));
  } catch { return null; }
}
/** Older saves held one platform at the top level. */
function migrate(s) {
  if (!s) return null;
  if (s.front) {
    for (const v of [s.front, s.back?.kind === "panel" ? s.back : null]) if (v && v.size == null) v.size = photoSize(v.platformId);
    return s;
  }
  const { platformId, size, overrides, placements, ...rest } = s;
  return { ...rest, step: 3, back: null, front: { platformId, size: size ?? photoSize(platformId), overrides: overrides ?? {}, placements: placements ?? [] } };
}
function save() {
  localStorage.setItem(STORE, JSON.stringify(state));
  history.replaceState(null, "", location.pathname);
}
function shareLink() {
  return `${location.origin}${location.pathname}#${btoa(encodeURIComponent(JSON.stringify(state)))}`;
}
const views = () => (state.back ? ["front", "back"] : ["front"]);
/** View state. An integral back shares the front's platform, size and overrides; it only has its own pouches. */
function V(k = VIEW) {
  if (k !== "back" || !state.back) return state.front;
  const b = state.back;
  b.placements ??= [];
  if (b.kind === "integral") return { platformId: state.front.platformId, size: state.front.size, overrides: state.front.overrides, placements: b.placements };
  b.overrides ??= {};
  return b;
}
const platform = (k = VIEW) => PLATFORMS[V(k).platformId];
const opts = (k = VIEW) => ({ size: V(k).size ?? undefined, overrides: V(k).overrides, pouchOverrides: state.pouchOverrides });
const pouchWith = (id) => {
  const p = POUCHES[id], o = state.pouchOverrides[id];
  return o ? { ...p, footprint: { ...(p.footprint ?? {}), ...o } } : p;
};
const allPlacements = () => views().flatMap((k) => V(k).placements.map((pl) => ({ pl, view: k })));
const findPl = (id) => allPlacements().find((x) => x.pl.id === id);
const viewName = (k) => (k === "back" ? "Back" : "Front");

// Which faces belong to which view when the back is the carrier's own rear
const isRear = (face) => /^rear/.test(face ?? "");
function faceFilter(k) {
  if (state.back?.kind !== "integral") return () => true;
  return k === "back" ? (x) => isRear(x.face) : (x) => !isRear(x.face);
}
const fieldsFor = (k = VIEW) => resolveFields(platform(k), opts(k)).filter(faceFilter(k));
const loopsFor = (k = VIEW) => (platform(k).loop_fields ?? []).filter(faceFilter(k));

/** What can go on the back of platform p. */
function backOptions(p) {
  const out = [];
  for (const c of p.compatible ?? []) {
    const t = c.ref && PLATFORMS[c.ref];
    if (c.relation === "mates_with" && t?.category === "back_panel") out.push({ key: `panel:${t.id}`, kind: "panel", platformId: t.id, title: `${t.model}${t.version ? " " + t.version : ""}`, sub: `${t.brand} back panel · maker lists it as the matching back`, thumb: t.id });
  }
  const rear = resolveFields(p, {}).filter((f) => isRear(f.face));
  if (rear.length && !["placard", "chest_rig_front", "flap"].includes(p.category)) {
    const g = rear.map((f) => `${f.id.replaceAll("_", " ")} ${f.columns ?? "?"}×${f.rows ?? "?"}`).join(", ");
    out.push({ key: "integral", kind: "integral", title: "Its own back (rear MOLLE)", sub: `Customise the rear of the ${p.model}: ${g}`, thumb: p.id });
  }
  const notInDb = (p.compatible ?? []).filter((c) => c.relation === "mates_with" && !c.ref && /back/i.test(c.name ?? "")).map((c) => c.name);
  const zip = (p.accepts ?? []).some((a) => a.interface === "zip_on_rear");
  return { out, notInDb, zip };
}
const backKey = () => (!state.back ? "none" : state.back.kind === "integral" ? "integral" : `panel:${state.back.platformId}`);

// ---------------------------------------------------------------- helpers
function footprintBadge(p) {
  if (p.attachment === "velcro_hook") return ["velcro", "Velcro"];
  if (p.attachment === "velcro_sandwich") return ["velcro", "Sandwich"];
  if (p.attachment === "belt_only") return ["bad", "Belt only"];
  const o = state.pouchOverrides[p.id];
  const fp = footprint(o ? pouchWith(p.id) : p);
  if (fp.w == null || fp.h == null) return ["unk", "? footprint"];
  const opt = fp.options ? fp.options.join("/") : fp.w;
  return fp.derived || o ? ["est", `≈${opt}×${fp.h}`] : ["", `${opt}×${fp.h}`];
}
function capacityText(p) {
  const c = (p.capacity ?? []).filter((x) => x.count);
  const name = { ar15_stanag: "5.56", sr25_308: "7.62", ak: "AK", rifle_multi: "rifle", pistol_double_stack: "pistol", pistol_or_utility: "pistol/util", smg_large: "SMG", f88_aug: "F88", grenade_40mm: "40mm" };
  return c.map((x) => `${x.count}× ${name[x.mag_format] ?? x.mag_format}`).join(" or ");
}
function bestListing(item) {
  const l = (item.listings ?? []).filter((x) => ["US", "CA"].includes(RETAILERS[x.retailer]?.country));
  return l.sort((a, b) => (a.retailer.endsWith("_direct") - b.retailer.endsWith("_direct")) || ((a.price ?? 1e9) - (b.price ?? 1e9)))[0] ?? (item.listings ?? [])[0];
}
function priceOf(item) {
  const l = bestListing(item);
  if (l?.price != null) return { amount: l.price, currency: l.currency, url: l.url, retailer: RETAILERS[l.retailer]?.name };
  if (item.msrp?.amount) return { amount: item.msrp.amount, currency: item.msrp.currency, url: null, retailer: "MSRP" };
  return null;
}
function grams(w) {
  if (!w || w.value == null) return null;
  return { g: 1, kg: 1000, oz: 28.3495, lb: 453.592 }[w.unit] * w.value;
}
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), 2200); }
const money = (n, c) => `${c === "USD" ? "US$" : c === "CAD" ? "C$" : c === "AUD" ? "A$" : c + " "}${n.toFixed(2)}`;


// ---------------------------------------------------------------- stepper
const STEPS = [[1, "Platform"], [2, "Back"], [3, "Pouches"], [4, "Review"]];
function renderStepper() {
  const s = state.step ?? 1;
  document.body.dataset.step = s;
  $("#stepper").innerHTML = STEPS.map(([n, label]) => {
    const sub = n === 1 ? platformName(platform("front")) : n === 2 ? backLabel() : n === 3 ? `${allPlacements().length} pouch${allPlacements().length === 1 ? "" : "es"}` : "";
    return `<button class="stp ${n === s ? "on" : n < s ? "done" : ""}" data-step="${n}"><span class="num">${n < s ? "✓" : n}</span><span><b>${label}</b><small>${esc(sub)}</small></span></button>`;
  }).join(`<span class="stp-sep"></span>`);
}
const platformName = (p) => `${p.brand} ${p.model}${p.version ? " " + p.version : ""}`;
function backLabel() {
  if (!state.back) return "front only";
  return state.back.kind === "integral" ? "own rear MOLLE" : platform("back").model;
}
function goStep(n) { state.step = Math.max(1, Math.min(4, n)); aligning = false; render(); $(".center").scrollTop = 0; }

// ---------------------------------------------------------------- step 1: platforms
const hasGrid = (p) => (p.molle_fields ?? []).some((f) => (f.columns != null || f.columns_by_size) && f.rows != null) || (p.loop_fields ?? []).length > 0 ? 1 : 0;
function renderPlatforms() {
  const q = $("#platform-search").value.toLowerCase();
  const cats = [...new Set(db.platforms.map((p) => p.category))].filter((c) => c !== "back_panel");
  $("#platform-cats").innerHTML = ["", ...cats].map((c) => `<span class="chip ${catFilter === c ? "on" : ""}" data-cat="${c}">${c ? CAT_LABEL[c] ?? c : "All"}</span>`).join("");
  const items = db.platforms
    .filter((p) => p.category !== "back_panel")                 // backs are added in step 2
    .filter((p) => !catFilter || p.category === catFilter)
    .filter((p) => !q || `${p.brand} ${p.model} ${p.version ?? ""}`.toLowerCase().includes(q))
    .sort((a, b) => hasGrid(b) - hasGrid(a) || a.brand.localeCompare(b.brand) || a.model.localeCompare(b.model));
  $("#platform-list").innerHTML = items.map((p) => {
    const known = (p.molle_fields ?? []).some((f) => f.columns != null && (f.rows != null));
    const hasBack = backOptions(p).out.length ? " · back available" : "";
    return `<li data-id="${p.id}" class="with-thumb ${p.id === state.front.platformId ? "active" : ""}">${thumb(p.id)}<div><div class="t">${esc(p.model)}${p.version ? ` ${esc(p.version)}` : ""}</div>
      <div class="s">${esc(p.brand)} · ${esc(CAT_LABEL[p.category] ?? p.category)}${known ? "" : " · grid not published"}${hasBack}</div></div></li>`;
  }).join("") || `<li class="s">No matches</li>`;
}

function platformInfoHtml(p, o = {}) {
  const price = priceOf(p);
  const rel = { mates_with: "Pairs with", mounts_on: "Mounts on", accepts: "Accepts", fits_inside: "Fits inside", not_compatible: "NOT compatible" };
  const groups = {};
  for (const c of p.compatible ?? []) (groups[c.relation] ??= []).push(c);
  const compat = Object.entries(groups).map(([r, list]) => `<b class="${r === "not_compatible" ? "compat-no" : ""}">${rel[r] ?? r}</b><ul>${list.map((c) => {
    const target = c.ref ? ALL[c.ref] : null;
    const name = target ? `${target.brand} ${target.model}${target.version ? " " + target.version : ""}` : c.name ?? c.ref;
    return `<li>${esc(name)}${c.note ? ` <span class="muted">— ${esc(c.note)}</span>` : ""}</li>`;
  }).join("")}</ul>`).join("");
  const iface = (arr) => (arr ?? []).map((x) => esc(x.interface.replaceAll("_", " "))).join(", ");
  const mount = p.mounting?.connectors?.length ? iface(p.mounting.connectors) : "";
  const hook = p.mounting?.hook_backing?.width_in ? `${p.mounting.hook_backing.width_in}×${p.mounting.hook_backing.height_in}in hook backing` : "";
  const cap = (p.storage ?? []).flatMap((s) => s.capacity ?? []).filter((c) => c.count).map((c) => `${c.count}× ${c.mag_format.replaceAll("_", " ")}${c.note ? ` (${c.note})` : ""}`);
  const grids = resolveFields(p, o).filter((f) => !f.needs_size).map((f) => `${f.id.replaceAll("_", " ")} ${f.columns ?? "?"}×${f.rows ?? "?"}`).join(", ");
  return `<div class="kv">
      ${price ? `<b>Price</b><span>${money(price.amount, price.currency)} ${price.url ? `<a href="${esc(price.url)}" target="_blank" rel="noopener">${esc(price.retailer)}</a>` : `<span class="muted">${esc(price.retailer)}</span>`}</span>` : ""}
      ${grids ? `<b>MOLLE</b><span>${esc(grids)}</span>` : ""}
      ${mount || hook ? `<b>Attaches by</b><span>${[hook, mount].filter(Boolean).join("; ")}</span>` : ""}
      ${p.accepts?.length ? `<b>Accepts</b><span>${iface(p.accepts)}</span>` : ""}
      ${p.armor?.plate_sizes ? `<b>Plates</b><span>${esc([].concat(p.armor.plate_sizes).join(", "))}</span>` : ""}
      ${cap.length ? `<b>Holds</b><span>${esc(cap.join("; "))}</span>` : ""}
    </div>${compat}
    ${p.unknowns?.length ? `<details><summary class="muted">Not published (${p.unknowns.length})</summary><ul>${p.unknowns.map((u) => `<li>${esc(u)}</li>`).join("")}</ul></details>` : ""}`;
}

function sizePicker(k) {
  const p = platform(k), sizes = sizesOf(p);
  if (sizes.length < 2) return "";
  const cur = V(k).size ?? "";
  return `<label class="sizepick">Size <select data-size="${k}">${["", ...sizes.map((s) => s.name)].map((n) => `<option ${n === cur ? "selected" : ""} value="${esc(n)}">${n || (sizeMatters(p) ? "choose…" : "any")}</option>`).join("")}</select></label>`;
}

function renderStep1() {
  const p = platform("front");
  const back = backOptions(p);
  $("#step-body").innerHTML = `<div class="card pick-card">
    <div class="pick-photo">${IMAGES[p.id]?.url ? stageHtml(p, resolveFields(p, opts("front")), p.loop_fields ?? [], null).html : photoHtml(p.id, 1.25, "big")}</div>
    <div class="pick-info">
      <div class="eyebrow">${esc(p.brand)} · ${esc(CAT_LABEL[p.category] ?? p.category)}</div>
      <h1>${esc(p.model)} ${esc(p.version ?? "")}</h1>
      <div class="row-gap">${sizePicker("front")} ${sizeInfoHtml(p, "front")}</div>
      ${platformInfoHtml(p, opts("front"))}
      ${back.out.length ? `<div class="hint good">Next you can add ${back.out.map((o) => esc(o.title)).join(" or ")} and fit pouches to both sides.</div>` : ""}
      <div class="actions"><button class="primary" data-step="2">Save platform &amp; continue →</button></div>
    </div></div>`;
}

// ---------------------------------------------------------------- step 2: back
function renderStep2() {
  const p = platform("front"), { out, notInDb, zip } = backOptions(p), cur = backKey();
  const opt = (o) => `<button class="opt ${cur === o.key ? "on" : ""}" data-back="${o.key}">${o.thumb ? thumb(o.thumb) : `<div class="photo thumb none-back">✕</div>`}
      <span><b>${esc(o.title)}</b><small>${esc(o.sub)}</small></span></button>`;
  const backSize = state.back?.kind === "panel" && sizesOf(platform("back")).length > 1 ? `<div class="row-gap">Back panel ${sizePicker("back")}</div>` : "";
  const notes = [
    notInDb.length ? `Also pairs with ${notInDb.map(esc).join(", ")} — not in our database yet.` : "",
    zip ? `Takes zip-on back panels — none are in our database yet.` : "",
  ].filter(Boolean).map((n) => `<div class="muted small">${n}</div>`).join("");
  $("#step-body").innerHTML = `<div class="card">
    <h2 class="step"><span class="num">2</span> Add a back to the ${esc(p.model)}</h2>
    <p class="muted">Pick what goes on the back. You'll fit pouches to the front and the back side by side in the next step.</p>
    <div class="opts">${opt({ key: "none", title: "Front only", sub: out.length ? "No back panel" : "Nothing in our data mounts on the back of this one" })}${out.map(opt).join("")}</div>
    ${backSize}${notes}
    <div class="actions"><button class="ghost" data-step="1">← Platform</button><button class="primary" data-step="3">Continue to pouches →</button></div></div>`;
}
function setBack(key) {
  const had = state.back?.placements?.length;
  if (key === backKey()) return;
  if (had && !confirm("Change the back? Pouches on the current back will be cleared.")) return;
  if (key === "none") state.back = null;
  else if (key === "integral") state.back = { kind: "integral", placements: [] };
  else state.back = { kind: "panel", ...blankView(key.slice(6)) };
  // when the back becomes the rear view, pouches already on rear fields move to it
  if (state.back?.kind === "integral") {
    const move = state.front.placements.filter((pl) => fieldsFor("back").some((f) => f.id === pl.field) || loopsFor("back").some((l) => l.id === pl.field));
    const ids = new Set(move.map((m) => m.id));
    state.front.placements = state.front.placements.filter((pl) => !ids.has(pl.id) && !ids.has(pl.host));
    state.back.placements = [...move];
  }
  render();
}

// ---------------------------------------------------------------- right: catalog
function renderCatalogFilters() {
  const brands = [...new Set(db.pouches.map((p) => p.brand))].sort();
  const types = [...new Set(db.pouches.map((p) => p.pouch_type))].sort();
  $("#pouch-brand").innerHTML = `<option value="">All brands</option>` + brands.map((b) => `<option>${esc(b)}</option>`).join("");
  $("#pouch-type").innerHTML = `<option value="">All types</option>` + types.map((t) => `<option value="${t}">${t.replaceAll("_", " ")}</option>`).join("");
}
function renderCatalog() {
  const q = $("#pouch-search").value.toLowerCase(), brand = $("#pouch-brand").value, type = $("#pouch-type").value, placeable = $("#placeable-only").checked;
  const items = db.pouches
    .filter((p) => !brand || p.brand === brand)
    .filter((p) => !type || p.pouch_type === type)
    .filter((p) => !q || `${p.brand} ${p.model} ${p.pouch_type} ${capacityText(p)}`.toLowerCase().includes(q))
    .filter((p) => !placeable || !["unk", "bad"].includes(footprintBadge(p)[0]))
    .sort((a, b) => (footprintBadge(a)[0] === "unk") - (footprintBadge(b)[0] === "unk") || a.brand.localeCompare(b.brand) || a.model.localeCompare(b.model));
  $("#pouch-list").innerHTML = items.map((p) => {
    const [cls, label] = footprintBadge(p), price = priceOf(p), cap = capacityText(p);
    return `<li data-pouch="${p.id}">${thumb(p.id)}<div class="t">${esc(p.model)}</div><span class="fp ${cls}" title="PALS footprint (columns × rows)${cls === "est" ? " — estimated from dimensions" : ""}">${label}</span>
      <div class="s">${esc(p.brand)}${cap ? ` · ${esc(cap)}` : ""}</div><div class="s">${price ? money(price.amount, price.currency) : ""}</div></li>`;
  }).join("") || `<li class="s">No matches</li>`;
}

// ---------------------------------------------------------------- step 3: boards (front + back side by side)
const result = () => results[VIEW];
function levelOf(id) {
  for (const k of views()) {
    const r = results[k];
    if (r && V(k).placements.some((pl) => pl.id === id)) return LEVELS.find((l) => r.checks.some((c) => (c.placement?.id === id || c.placement?.ids?.includes(id)) && c.level === l)) ?? "ok";
  }
  return "ok";
}
function runChecks() {
  const pouches = Object.fromEntries(Object.keys(POUCHES).map((id) => [id, pouchWith(id)]));
  for (const k of ["front", "back"]) delete results[k];
  for (const k of views()) {
    const p = platform(k);
    const placements = V(k).placements;
    const r = checkLayout(p, pouches, placements, opts(k));
    // with an integral back, each view only reports on its own faces
    const own = new Set([...fieldsFor(k).map((f) => f.id), ...loopsFor(k).map((l) => l.id)]);
    if (state.back?.kind === "integral") r.checks = r.checks.filter((c) => !c.field || own.has(c.field) || c.placement);
    results[k] = r;
  }
}

function renderBoards() {
  const vs = views();
  state.show ??= "both";
  const show = vs.length < 2 ? ["front"] : state.show === "both" ? vs : [state.show];
  const tabs = vs.length > 1 ? `<div class="seg">${[["both", "Front + back"], ["front", "Front"], ["back", "Back"]].map(([k, l]) => `<button class="${state.show === k ? "on" : ""}" data-show="${k}">${l}</button>`).join("")}</div>` : "";
  $("#board-toolbar").innerHTML = `${tabs}<label class="magtoggle"><input type="checkbox" id="showmags" ${state.showMags === false ? "" : "checked"}> Show mags</label>
    <span class="muted small">Drag pouches from the right onto ${show.length > 1 ? "either photo" : "the photo"} · click a pouch for options · arrow keys nudge · Delete removes</span>`;
  $("#boards").className = `boards n${show.length}`;
  $("#boards").innerHTML = show.map((k) => { VIEW = k; return boardHtml(k); }).join("");
  VIEW = "front";
  renderSelection();
  applyQuads($("#boards"));
}

function boardHtml(k) {
  const p = platform(k);
  const label = state.back ? `<span class="view-tag ${k}">${viewName(k)}</span>` : "";
  const head = `<div class="board-head">${label}<h1>${esc(p.brand)} ${esc(p.model)} ${esc(p.version ?? "")}</h1>
    ${k === "back" && state.back.kind === "integral" ? `<span class="muted small">rear of the carrier · size follows the front</span>` : sizePicker(k)} ${sizeInfoHtml(p, k)}</div>`;
  const parts = [];
  const fields = fieldsFor(k), loops = loopsFor(k);
  if (IMAGES[p.id]?.url) {
    const st = stageHtml(p, fields, loops, k);
    parts.push(st.html);
    parts.push(surfaceHtml({ key: "platform", label: "Other faces (not on the photo)", fields: fields.filter((f) => !st.on.has(f.id)), loops: loops.filter((l) => !st.loopsOn.has(l.id)), host: false }));
  } else {
    parts.push(surfaceHtml({ key: "platform", label: `${p.model} · no photo yet`, fields, loops, host: false }));
  }
  for (const pl of V(k).placements) {
    const hp = pouchWith(pl.pouch);
    if (!hp?.molle_fields?.length && !hp?.loop_fields?.length) continue;
    parts.push(surfaceHtml({ key: pl.id, label: `On ${hp.model} (${pl.id})`, fields: resolveFields(hp), loops: hp.loop_fields ?? [], host: true }));
  }
  return `<div class="board-col" data-view="${k}">${head}<div class="board">${parts.join("") || `<div class="empty">No MOLLE or loop fields on this side in our data.</div>`}</div></div>`;
}

function surfaceHtml(s) {
  const placed = V().placements.filter((pl) => (pl.host ?? "platform") === s.key);
  const fieldsHtml = s.fields.map((f) => fieldHtml(s, f, placed.filter((pl) => pl.field === f.id))).join("");
  const loopsHtml = s.loops.map((l) => loopHtml(s, l, placed.filter((pl) => pl.field === l.id))).join("");
  if (!fieldsHtml && !loopsHtml) return "";
  return `<div class="surface ${s.host ? "host" : ""}"><h3>${s.host ? "Pouch-on-pouch · " : ""}${esc(s.label)}</h3><div class="fields">${fieldsHtml}${loopsHtml}</div></div>`;
}

function fieldHtml(s, f, placed) {
  const flag = f.confidence && f.confidence !== "confirmed" ? ` · <span class="flag" title="${esc(f.note ?? "")}">${esc(f.confidence)}</span>` : "";
  const head = `<div class="fhead"><b>${esc(f.id)}</b> <span class="muted">${esc(f.face)} · ${f.columns ?? "?"}×${f.rows ?? "?"} · ${esc(f.webbing ?? "unspecified")}${flag}</span></div>`;
  if (f.needs_size) return `<div class="field-card">${head}<div class="unknown-field">Columns depend on size — choose a size above.</div></div>`;
  if (f.columns == null || f.rows == null) {
    if (s.key !== "platform") return `<div class="field-card">${head}<div class="unknown-field">Grid size not published by the maker.</div></div>`;
    return `<div class="field-card">${head}<div class="unknown-field">The maker doesn't publish this grid. Count it on your gear and enter it:
      <div class="row"><input type="number" min="1" max="40" placeholder="cols" data-ov="${f.id}" data-k="columns" value="${f.columns ?? ""}">×<input type="number" min="1" max="20" placeholder="rows" data-ov="${f.id}" data-k="rows" value="${f.rows ?? ""}"><button data-ovsave="${f.id}">Use</button></div></div></div>`;
  }
  const k = kOf(f), rowH = IN / k;
  const W = f.columns * COL, H = f.rows * rowH;
  const geo = placed.map((pl) => drawGeom(pl, k));
  const extraRows = Math.max(3 * k, ...geo.map((g) => (g ? g.row + g.h - f.rows + k : 0)));
  return `<div class="field-card">${head}
    <div class="gridwrap" style="width:${W + 2}px;height:${H + extraRows * rowH}px">
      ${gridHtml(s, f, placed, geo, `width:${W}px;height:${H}px`)}
      <div class="below ${f.below?.type === "blocked" ? "blocked" : ""}" style="top:${H + 2}px;width:${W}px">${esc(belowText(f))}</div>
    </div></div>`;
}
const kOf = (f) => (f.webbing === "half_inch" ? 2 : 1);
function belowText(f) {
  const below = f.below?.type ?? "unknown";
  return below === "field" ? `continues onto ${f.below.field}` : below === "open" ? "open edge — pouches may hang below" : below === "blocked" ? `blocked${f.below.note ? `: ${f.below.note}` : ""}` : "unknown below";
}
/**
 * On a photo, how tall one real inch-row is compared with one row of the aligned grid.
 * Pouch size comes from the column scale (1 column = 1.5in, the reliable measurement on a photo), so pouches
 * keep true proportions even where the photo's webbing spacing and the published row count disagree.
 * r = aligned rect [x, y, w, h] in stage fractions; stageAspect = stage width / height.
 */
function physicalRowScale(f, r, stageAspect) {
  const inchPerStageH = ((r[2] * stageAspect) / (f.columns * 1.5));
  const gridRowPerStageH = r[3] / f.rows;
  return +((inchPerStageH / kOf(f)) / gridRowPerStageH).toFixed(4);
}
/** The PALS grid + its pouches. Everything inside is laid out in % of the grid, so it scales onto any photo. */
function gridHtml(s, f, placed, geo, sizeStyle, rowScale = 1) {
  const pouches = placed.map((pl, i) => pouchEl(pl, geo[i], f, rowScale)).join("");
  return `<div class="grid" data-surface="${s.key}" data-field="${f.id}" data-cols="${f.columns}" data-rows="${f.rows}" data-k="${kOf(f)}" data-rowscale="${rowScale}" style="${sizeStyle};--cols:${f.columns};--rows:${f.rows}">
      <div class="pals"></div>${pouches}</div>`;
}

/** Default spot for an un-aligned field on the photo: centred, stacked, at a plausible physical scale. */
function defaultRect(f, i, aspect) {
  const w = Math.min(0.6, 0.075 * f.columns);
  const h = Math.min(0.5, (w * aspect * (f.rows / kOf(f))) / (f.columns * 1.5));
  return [(1 - w) / 2, Math.min(0.9 - h, 0.3 + i * (h + 0.04)), w, h];
}
/** The part of the platform photo the stage shows: the product plus a small margin (fractions of the photo). */
function viewOf(p, k = null) {
  const t = IMAGES[p.id]?.trim ?? [0, 0, 1, 1], pad = 0.04;
  const vx = Math.max(0, t[0] - pad), vy = Math.max(0, t[1] - pad);
  const full = [vx, vy, Math.min(1 - vx, t[2] + 2 * pad), Math.min(1 - vy, t[3] + 2 * pad)];
  // A carrier customised front and back from one photo that shows both sides: each view zooms to its own side
  if (!k || state.back?.kind !== "integral") return full;
  const cal = calibOf(p), loops = IMAGES[p.id]?.loops ?? {};
  const rs = [...fieldsFor(k).map((f) => cal[f.id]), ...loopsFor(k).map((l) => loops[l.id])].filter(Boolean);
  if (!rs.length) return full;
  const m = 0.07, x0 = Math.max(full[0], Math.min(...rs.map((r) => r[0])) - m), y0 = Math.max(full[1], Math.min(...rs.map((r) => r[1])) - m);
  const x1 = Math.min(full[0] + full[2], Math.max(...rs.map((r) => r[0] + r[2])) + m), y1 = Math.min(full[1] + full[3], Math.max(...rs.map((r) => r[1] + r[3])) + m);
  return [x0, y0, x1 - x0, y1 - y0];
}
const toView = (r, v) => [(r[0] - v[0]) / v[2], (r[1] - v[1]) / v[3], r[2] / v[2], r[3] / v[3]];
const fromView = (r, v) => [v[0] + r[0] * v[2], v[1] + r[1] * v[3], r[2] * v[2], r[3] * v[3]].map((x) => +x.toFixed(4));
function calibOf(p) { return { ...(IMAGES[p.id]?.grid ?? {}), ...(state.calib?.[p.id] ?? {}) }; }
/**
 * Aligned rect for field f. When the photo shows one size of a grid whose column count changes with size
 * (grid_cols = columns the photo holds), the rect keeps the photo's column pitch and grows/shrinks about its centre.
 */
function rectFor(p, f) {
  const r = calibOf(p)[f.id], gc = IMAGES[p.id]?.grid_cols?.[f.id];
  if (!r || !gc || state.calib?.[p.id]?.[f.id] || gc === f.columns) return r;
  const w = (r[2] * f.columns) / gc;
  return [r[0] + (r[2] - w) / 2, r[1], w, r[3]];
}
function stageHtml(p, fields, loops, k) {
  const im = IMAGES[p.id], aspect = im.size ? im.size[0] / im.size[1] : 1.25;
  const v = viewOf(p, k), viewAspect = (aspect * v[2]) / v[3];
  const cal = calibOf(p);
  const anyCal = Object.keys(cal).length > 0;   // once a photo is aligned, only aligned fields go on it
  const on = fields.filter((f) => f.columns != null && f.rows != null && !f.needs_size && (anyCal ? cal[f.id] : FRONT_FACES.has(f.face) || (k === "back" && isRear(f.face))));
  const s = { key: "platform" };
  let guessed = 0;
  const overlays = on.map((f, i) => {
    const r = toView(rectFor(p, f) ?? (guessed++, defaultRect(f, i, aspect)), v);
    const placed = V().placements.filter((pl) => (pl.host ?? "platform") === "platform" && pl.field === f.id);
    const geo = placed.map((pl) => drawGeom(pl, kOf(f)));
    return `<div class="ov ${cal[f.id] ? "" : "guess"}" data-ovf="${f.id}" style="left:${r[0] * 100}%;top:${r[1] * 100}%;width:${r[2] * 100}%;height:${r[3] * 100}%">
      ${gridHtml(s, f, placed, geo, "width:100%;height:100%", physicalRowScale(f, r, viewAspect))}
      <span class="ovlabel">${esc(f.id.replaceAll("_", " "))} · ${f.columns}×${f.rows}${f.webbing === "half_inch" ? " (½in)" : ""}</span>
      ${aligning ? `<i class="hdl" data-h="se"></i><i class="hdl nw" data-h="nw"></i>` : ""}</div>`;
  }).join("");
  const loopsOn = loops.filter((l) => im.loops?.[l.id]);
  const loopOverlays = loopsOn.map((l) => {
    const r = toView(im.loops[l.id], v);
    const placed = V().placements.filter((pl) => (pl.host ?? "platform") === "platform" && pl.field === l.id);
    const chips = placed.map((pl) => `<span class="tag-pouch chip-photo" data-pid="${pl.id}" style="border-color:${LEVEL_COLOR[levelOf(pl.id)]}">${thumb(pl.pouch)}<b>${esc(pl.id)}</b> ${esc(POUCHES[pl.pouch]?.model)}</span>`).join("");
    const size = l.width_in && l.height_in ? ` · ${l.width_in}×${l.height_in}in` : "";
    return `<div class="ov-loop loopzone" data-surface="platform" data-loop="${l.id}" style="left:${r[0] * 100}%;top:${r[1] * 100}%;width:${r[2] * 100}%;height:${r[3] * 100}%">
      <span class="ovlabel loop">Velcro · ${esc(l.id.replaceAll("_", " "))}${size}</span>${chips || `<span class="drop-msg">Drop hook-backed pouches or flaps here</span>`}</div>`;
  }).join("");
  const tools = on.length ? `<div class="stage-tools">
      <button class="ghost small-btn ${aligning ? "on" : ""}" data-align="toggle">${aligning ? "Done aligning" : "Align grid to photo"}</button>
      ${state.calib?.[p.id] ? `<button class="ghost small-btn" data-align="reset" data-pid="${p.id}">Reset</button><button class="ghost small-btn" data-align="copy" data-pid="${p.id}">Copy alignment</button>` : ""}
      <span class="muted small">${aligning ? "Drag a grid to move it, drag its corners to resize. Match the outer edge of the webbing." : guessed ? `${guessed === on.length ? "Grid position is estimated" : "Some grids are estimated"} — align it to the photo for an accurate preview.` : ""}</span></div>` : "";
  const src = im.page ? `<a class="photo-credit" href="${esc(im.page)}" target="_blank" rel="noopener">Photo: ${esc(new URL(im.page).host.replace(/^www\./, ""))}</a>` : "";
  const legend = `<div class="legend"><span><i class="lg-pals"></i>MOLLE / PALS grid</span>${loopsOn.length ? `<span><i class="lg-loop"></i>Velcro loop zone</span>` : ""}${guessed ? `<span><i class="lg-guess"></i>estimated position</span>` : ""}</div>`;
  return { on: new Set(on.map((f) => f.id)), loopsOn: new Set(loopsOn.map((l) => l.id)), html: `<div class="surface photo-surface">${tools}
    <div class="stage ${aligning ? "aligning" : ""}" style="aspect-ratio:${viewAspect}"><div class="stage-clip"><img src="${esc(im.full ?? im.url)}" alt="${esc(p.brand + " " + p.model)}" draggable="false" referrerpolicy="no-referrer"
      style="left:${(-v[0] / v[2]) * 100}%;top:${(-v[1] / v[3]) * 100}%;width:${100 / v[2]}%;height:${100 / v[3]}%"></div>${loopOverlays}${overlays}</div>${legend}${src}</div>` };
}

function drawGeom(pl, k) {
  const pouch = pouchWith(pl.pouch);
  if (!pouch) return null;
  const fp = footprint(pouch, pl.orientation, pl.columns ?? null);
  if (fp.error || fp.w == null || fp.h == null) return { col: pl.col, row: pl.row, w: 1, h: 2 * k, k, unknown: true };
  const strapRows = (fp.strapRows ?? Math.min(fp.h, 3)) * k;
  return { col: pl.col, row: pl.row, w: fp.w, h: fp.h * k, k, strapTop: pl.row + fp.strapOffset * k, strapRows, est: fp.derived || !!state.pouchOverrides[pl.pouch] };
}

function pouchEl(pl, g, f, rowScale = 1) {
  const pouch = pouchWith(pl.pouch);
  if (!g) return "";
  const lvl = levelOf(pl.id), C = f.columns, R = f.rows;
  const hasImg = !!IMAGES[pl.pouch]?.url;
  let straps = "";
  if (!g.unknown) for (let i = 0; i < g.strapRows; i++) {
    const r = g.strapTop + i, top = ((r - g.row + 0.5) / g.h) * 100;
    straps += `<div class="strap ${r < R ? "" : "miss"}" style="top:${top}%"></div>`;
  }
  const aspect = (g.w * 1.5) / (g.h / g.k);
  let real = null;
  // Only where the footprint was itself estimated from the published size (a maker footprint wins over outer dimensions,
  // which often include lids, cords or the mag).
  if (!g.unknown && g.est && !state.pouchOverrides[pl.pouch]) {
    const d = dimsIn(pouch), hz = pl.orientation === "horizontal", rw = hz ? d.h : d.w, rh = hz ? d.w : d.h;
    const r = rw && rh ? [rw / (g.w * 1.5), rh / (g.h / g.k)] : null;
    if (r && r.every((x) => x > 0.6 && x < 1.6)) real = r;
  }
  return `<div class="pouch lvl-${lvl} ${hasImg ? "has-img" : ""} ${g.est || g.unknown ? "est" : ""} ${selected === pl.id ? "sel" : ""}" data-pid="${pl.id}" data-w="${g.w}" data-h="${g.h}"
    style="left:${(g.col / C) * 100}%;top:${(g.row / R) * 100}%;width:${(g.w / C) * 100}%;height:${(g.h / R) * rowScale * 100}%" title="${esc(pl.id + " · " + pouch.model)}">
    ${magsHtml(pouch, g)}${hasImg ? pouchPhotoHtml(pl.pouch, aspect, real) : ""}${straps}<div class="pl">${esc(pl.id)}</div><div class="pm">${esc(pouch.model)}</div>${g.unknown ? "<div><b>? size</b></div>" : ""}</div>`;
}

function loopHtml(s, l, placed) {
  const sandwich = l.kind === "velcro_sandwich";
  const size = l.width_in && l.height_in ? `${l.width_in}×${l.height_in}in` : "size unpublished";
  const tags = placed.map((pl) => { const lvl = levelOf(pl.id); return `<span class="tag-pouch" data-pid="${pl.id}" style="border-color:${LEVEL_COLOR[lvl]}">${esc(pl.id)} · ${esc(POUCHES[pl.pouch]?.model)}</span>`; }).join("");
  return `<div class="field-card"><div class="fhead"><b>${esc(l.id)}</b> <span class="muted">${sandwich ? "Velcro sandwich" : "loop (Velcro) field"} · ${size}</span></div>
    <div class="loopzone ${sandwich ? "sandwich" : ""}" data-surface="${s.key}" data-loop="${l.id}">${tags || `<span class="muted small">Drop ${sandwich ? "sandwich" : "hook-backed"} pouches here</span>`}</div></div>`;
}

// ---------------------------------------------------------------- selection toolbar
function renderSelection() {
  const hit = findPl(selected);
  if (!hit) { $("#selection").innerHTML = ""; return; }
  const { pl, view } = hit;
  const p = pouchWith(pl.pouch), fp = footprint(p, pl.orientation, pl.columns ?? null), price = priceOf(POUCHES[pl.pouch]);
  const canRotate = (p.orientations ?? []).includes("horizontal");
  const o = fp.options;
  $("#selection").innerHTML = `<div class="grow"><b>${state.back ? `${viewName(view)} · ` : ""}${esc(pl.id)} · ${esc(p.brand)} ${esc(p.model)}</b><div class="muted small">
      ${fp.w != null ? `${fp.w} col × ${fp.h} rows${fp.derived ? " (estimated)" : ""}` : "footprint unknown"} · ${esc(capacityText(p) || p.pouch_type)}
      ${price ? ` · ${money(price.amount, price.currency)}${price.url ? ` <a href="${esc(price.url)}" target="_blank" rel="noopener">${esc(price.retailer)}</a>` : ""}` : ""}</div></div>
    ${o ? `<label class="small">Columns <select data-act="columns">${o.map((x) => `<option ${x === (pl.columns ?? o[0]) ? "selected" : ""}>${x}</option>`).join("")}</select></label>` : ""}
    ${canRotate ? `<button class="ghost" data-act="rotate">Rotate (${pl.orientation === "horizontal" ? "horizontal" : "vertical"})</button>` : ""}
    <button class="ghost" data-act="footprint">${state.pouchOverrides[pl.pouch] ? "Edit" : "Enter"} footprint</button>
    <button class="ghost" data-act="dup">Duplicate</button>
    <button class="ghost danger" data-act="remove">Remove</button>`;
}

// ---------------------------------------------------------------- checks + summary
function renderChecks() {
  const all = views().flatMap((k) => results[k].checks.map((c) => ({ ...c, view: k })));
  const worst = LEVELS.find((l) => all.some((c) => c.level === l)) ?? "ok";
  const fine = worst === "ok" || worst === "info";
  const n = all.filter((c) => c.level === worst).length;
  const count = allPlacements().length;
  const msg = !count ? "Empty" : fine ? "No problems" : worst === "unknown" ? `${n} can't be checked` : `${n} ${LEVEL_LABEL[worst].toLowerCase()}${n > 1 ? "s" : ""}`;
  for (const el of document.querySelectorAll(".overall")) { el.textContent = msg; el.style.background = fine ? LEVEL_COLOR.ok : LEVEL_COLOR[worst]; }
  const sorted = [...all].sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level));
  const main = sorted.filter((c) => ["error", "warn", "unknown"].includes(c.level));
  const rest = sorted.filter((c) => !["error", "warn", "unknown"].includes(c.level));
  const tag = (c) => (state.back ? `<span class="view-tag ${c.view}">${viewName(c.view)}</span> ` : "");
  const row = (c) => `<div class="chk" data-pid="${c.placement?.id ?? ""}"><span class="badge" style="background:${LEVEL_COLOR[c.level]}">${LEVEL_LABEL[c.level]}</span><span>${tag(c)}${c.placement?.id ? `<b>${esc(c.placement.id)}</b> · ` : ""}${esc(c.msg)}</span></div>`;
  $("#checks").innerHTML = (count ? "" : `<div class="muted">Add pouches to check the layout.</div>`) +
    (main.length ? main.map(row).join("") : count ? `<div class="muted">No problems found.</div>` : "") +
    (rest.length ? `<details class="more"><summary>${rest.length} notes and passes</summary>${rest.map(row).join("")}</details>` : "");
}

// ---------------------------------------------------------------- sizes
/** Sizes as objects: data has either plain names ("Medium") or { name, plate_in, waist_in, dimensions_in, molle_overrides }. */
const sizesOf = (p) => (Array.isArray(p.sizes) ? p.sizes.map((s) => (typeof s === "string" ? { name: s } : s)).filter((s) => s.name && !/^one size$/i.test(s.name)) : []);
/** Does the MOLLE grid change with size? (only where the maker publishes per-size counts) */
const sizeMatters = (p) => sizesOf(p).some((s) => s.molle_overrides) || (p.molle_fields ?? []).some((f) => f.columns_by_size);
function sizeInfoHtml(p, k = VIEW) {
  const sizes = sizesOf(p);
  if (sizes.length < 2) return "";
  const s = sizes.find((x) => x.name === V(k).size);
  const facts = s ? [s.plate_in && `plates ${s.plate_in}in`, s.waist_in && `waist ${s.waist_in}in`, s.dimensions_in && `${s.dimensions_in}in`].filter(Boolean) : [];
  const grid = s?.molle_overrides ? Object.entries(s.molle_overrides).map(([f, o]) => `${f} ${o.columns ?? "?"} columns`).join(", ") : "";
  const note = sizeMatters(p)
    ? (s ? `MOLLE for ${s.name}: ${grid || "same as other sizes"}` : "MOLLE columns change with size — pick one")
    : p.molle_same_all_sizes ? (s ? `same MOLLE grid in every size (${p.molle_same_all_sizes.confidence ?? "reported"})` : "")
    : (s ? "maker doesn't publish a different MOLLE grid per size — showing the published grid" : "");
  return `<span class="sizeinfo">${esc([...facts, note].filter(Boolean).join(" · "))}</span>`;
}

function renderSummary() {
  const rows = [], totals = {}; let g = 0, gUnknown = 0;
  const line = (it, sz, tag) => {
    const pr = priceOf(it);
    if (pr) totals[pr.currency] = (totals[pr.currency] ?? 0) + pr.amount;
    const w = grams(it.weight); if (w != null) g += w; else gUnknown++;
    rows.push(`<tr><td>${tag ?? ""}${esc(it.brand)} ${esc(it.model)}${it.version ? " " + esc(it.version) : ""}${sz ? ` <b>(${esc(sz)})</b>` : ""}${pr?.url ? `<br><a href="${esc(pr.url)}" target="_blank" rel="noopener">${esc(pr.retailer)}</a>` : ""}</td><td>${pr ? money(pr.amount, pr.currency) : "—"}</td></tr>`);
  };
  const tag = (k) => (state.back ? `<span class="view-tag ${k}">${viewName(k)}</span> ` : "");
  line(platform("front"), state.front.size, tag("front"));
  if (state.back?.kind === "panel") line(platform("back"), state.back.size, tag("back"));
  if (PLATFORMS[state.mountOn]) line(PLATFORMS[state.mountOn], null, `<span class="muted">mounted on </span>`);
  for (const it of chosenInserts().filter(Boolean)) line(it);
  for (const k of views()) for (const pl of V(k).placements) if (POUCHES[pl.pouch]) line(POUCHES[pl.pouch], null, tag(k));
  const sum = views().map((k) => { const s = summaryCells(k); return s ? `${state.back ? viewName(k) + " " : ""}${s}` : ""; }).filter(Boolean).join(" · ");
  const html = `<table>${rows.join("")}</table>
    <div class="totals">${Object.entries(totals).map(([c, n]) => money(n, c)).join(" + ") || "—"}</div>
    <div class="muted small">Weight: ${g ? `${Math.round(g)} g` : "—"}${gUnknown ? ` (+ ${gUnknown} item${gUnknown > 1 ? "s" : ""} unpublished)` : ""}${sum ? ` · MOLLE used: ${sum}` : ""}</div>
    <div class="muted small">Prices are the cheapest US/Canada listing we have, else MSRP; currencies are not converted.</div>`;
  $("#summary").innerHTML = html;
}
function summaryCells(k) {
  const own = new Set(fieldsFor(k).map((f) => f.id));
  return Object.entries(results[k].summary).filter(([id, v]) => id !== "_hosts" && v.known && own.has(id)).map(([id, v]) => `${id.replaceAll("_", " ")} ${v.used}/${v.cells}`).join(", ");
}

// ---------------------------------------------------------------- mounting + inserts (front platform)
const VERDICT = { stated: ["Maker says fits", LEVEL_COLOR.ok], matched: ["Interfaces match", LEVEL_COLOR.info], unknown: ["Can't tell", LEVEL_COLOR.unknown], no: ["Won't fit", LEVEL_COLOR.error] };
const VERDICT_ORDER = ["stated", "matched", "unknown", "no"];
const fullName = (x) => `${x.brand} ${x.model}${x.version ? " " + x.version : ""}`;
const verdictBadge = (v) => `<span class="badge vbadge" style="background:${VERDICT[v][1]}">${VERDICT[v][0]}</span>`;
function fitChecks(r) {
  const sorted = [...r.checks].sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level));
  return `<div class="fit-checks">${sorted.map((c) => `<div class="chk nohand"><span class="badge" style="background:${LEVEL_COLOR[c.level]}">${LEVEL_LABEL[c.level]}</span><span>${esc(c.msg)}</span></div>`).join("")}</div>`;
}
function groupedOptions(list, key, text, current) {
  return VERDICT_ORDER.map((v) => {
    const g = list.filter((r) => r.verdict === v);
    return g.length ? `<optgroup label="${VERDICT[v][0]} (${g.length})">${g.map((r) => `<option value="${esc(key(r))}" ${key(r) === current ? "selected" : ""}>${esc(text(r))}</option>`).join("")}</optgroup>` : "";
  }).join("");
}
function chosenInserts() {
  const p = platform("front");
  return Object.entries(state.inserts ?? {}).map(([sid, k]) => {
    if (!(p.storage ?? []).some((s) => s.id === sid)) return null;
    const [iid, vid] = k.split("|"), ins = ALL[iid], v = ins?.variants?.find((x) => x.id === vid);
    if (!v) return null;
    return { brand: ins.brand, model: `${ins.model} (${vid})`, weight: v.weight ?? null,
      ...(v.price_usd != null ? { msrp: { amount: v.price_usd, currency: "USD" } } : { listings: ins.listings }) };
  });
}
function renderFit() {
  const p = platform("front"); const parts = [];
  if (MOUNTABLE.has(p.category)) {
    const list = mountCandidates(p, db.platforms);
    const cur = list.find((r) => r.host.id === state.mountOn);
    const n = (v) => list.filter((r) => r.verdict === v).length;
    const what = (CAT_LABEL[p.category] ?? p.category).replace(/s$/, "").toLowerCase();
    parts.push(`<div class="fit-row"><label>Mount this ${esc(what)} on</label>
      <select data-fit="mount"><option value="">— choose a carrier / rig / harness —</option>${groupedOptions(list, (r) => r.host.id, (r) => fullName(r.host), state.mountOn)}</select>
      ${cur ? `<div class="fit-head">${verdictBadge(cur.verdict)} <b>${esc(fullName(cur.host))}</b> <a href="#" data-goto="${cur.host.id}" class="small">open</a></div>${fitChecks(cur)}`
        : `<div class="muted small">${n("stated")} maker-stated · ${n("matched")} by matching interfaces · ${n("unknown")} can't tell · ${n("no")} won't fit</div>`}</div>`);
  }
  if (HOSTS.has(p.category)) {
    const list = mountableOnto(p, db.platforms).filter((r) => r.verdict !== "no");
    parts.push(`<div class="fit-row"><label>What mounts on it</label>${list.length ? `<ul class="fit-list">${list.map((r) =>
      `<li>${verdictBadge(r.verdict)} <a href="#" data-mount="${r.item.id}">${esc(fullName(r.item))}</a></li>`).join("")}</ul>` : `<div class="muted small">Nothing in our data.</div>`}</div>`);
  }
  for (const s of insertPockets(p)) {
    const list = insertCandidates(p, s.id, db.inserts);
    const curKey = state.inserts?.[s.id] ?? "";
    const cur = list.find((r) => `${r.insert.id}|${r.variant.id}` === curKey);
    parts.push(`<div class="fit-row"><label>Insert for pocket “${esc(s.id.replaceAll("_", " "))}”</label>
      <select data-fit="insert" data-pocket="${esc(s.id)}"><option value="">— no insert —</option>${groupedOptions(list, (r) => `${r.insert.id}|${r.variant.id}`, (r) => `${r.insert.brand} ${r.insert.model} · ${r.variant.id}`, curKey)}</select>
      ${cur ? `<div class="fit-head">${verdictBadge(cur.verdict)} <b>${esc(cur.insert.model)} · ${esc(cur.variant.id)}</b></div>${fitChecks(cur)}` : ""}</div>`);
  }
  $("#fit").innerHTML = parts.join("") || `<div class="muted">No placard mount or insert pocket for this platform in our data.</div>`;
}

// ---------------------------------------------------------------- render all
function render() {
  state.step ??= 1;
  runChecks();
  renderStepper();
  renderPlatforms();
  $("#platform-info").innerHTML = `<h3>${esc(platformName(platform("front")))}</h3>${platformInfoHtml(platform("front"))}`;
  if (state.step === 1) renderStep1();
  else if (state.step === 2) renderStep2();
  else $("#step-body").innerHTML = "";
  if (state.step === 3) renderBoards(); else { $("#boards").innerHTML = ""; $("#board-toolbar").innerHTML = ""; $("#selection").innerHTML = ""; }
  renderChecks(); renderFit(); renderSummary(); renderCatalog();
  if (state.step === 1) applyQuads($("#step-body"));
  save();
}

// ---------------------------------------------------------------- drag & drop (pointer events: mouse + touch)
let drag = null; // { kind: "new"|"move", pouch, pid, ghost, grabCol, grabRow }

function startDrag(e, kind, pouchId, pid) {
  const p = pouchWith(pouchId);
  const fp = footprint(p);
  const w = (fp.w ?? 1) * COL, h = (fp.h ?? 2) * IN;
  const ghost = document.createElement("div");
  ghost.className = `pouch lvl-info ghost-drag ${IMAGES[pouchId]?.url ? "has-img" : ""}`;
  ghost.style.width = `${w}px`; ghost.style.height = `${h}px`;
  ghost.innerHTML = `${IMAGES[pouchId]?.url ? pouchPhotoHtml(pouchId, w / h) : ""}<div class="pl">${esc(p.model)}</div>`;
  document.body.appendChild(ghost);
  applyQuads(ghost);
  let grabCol = 0, grabRow = 0, gx = 8, gy = 8;
  if (kind === "move") {
    const el = e.target.closest(".pouch");
    if (el?.dataset.w) {
      const r = el.getBoundingClientRect();
      grabCol = Math.floor((e.clientX - r.left) / (r.width / Number(el.dataset.w)));
      grabRow = Math.floor((e.clientY - r.top) / (r.height / Number(el.dataset.h)));
      gx = (e.clientX - r.left) * (w / r.width); gy = (e.clientY - r.top) * (h / r.height);
    }
  }
  drag = { kind, pouch: pouchId, pid, ghost, grabCol, grabRow, gx, gy, moved: false, x0: e.clientX, y0: e.clientY };
  moveGhost(e);
}
function moveGhost(e) {
  if (!drag) return;
  if (Math.abs(e.clientX - drag.x0) + Math.abs(e.clientY - drag.y0) > 4) drag.moved = true;
  drag.ghost.style.left = `${e.clientX - drag.gx}px`;
  drag.ghost.style.top = `${e.clientY - drag.gy}px`;
  document.querySelectorAll(".drop-hint").forEach((n) => n.remove());
  document.querySelectorAll(".loopzone.over").forEach((n) => n.classList.remove("over"));
  const t = target(e);
  if (t?.grid) {
    const fp = footprint(pouchWith(drag.pouch));
    const w = fp.w ?? 1, h = (fp.h ?? 2) * t.k, hint = document.createElement("div");
    hint.className = `drop-hint ${t.col + w > t.cols ? "bad" : ""}`;
    Object.assign(hint.style, { left: `${(t.col / t.cols) * 100}%`, top: `${(t.row / t.rows) * 100}%`, width: `${(w / t.cols) * 100}%`, height: `${(h / t.rows) * t.rowScale * 100}%` });
    t.grid.appendChild(hint);
  } else if (t?.loop) t.loop.classList.add("over");
}
function target(e) {
  drag.ghost.style.display = "none";
  const el = document.elementFromPoint(e.clientX, e.clientY);
  drag.ghost.style.display = "";
  const view = el?.closest("[data-view]")?.dataset.view;
  if (!view) return null;
  const loop = el.closest(".loopzone");
  if (loop) return { loop, view, surface: loop.dataset.surface, field: loop.dataset.loop };
  const grid = el.closest(".grid") ?? el.closest(".gridwrap, .ov")?.querySelector(".grid");
  if (!grid) return null;
  if (drag.kind === "move" && grid.dataset.surface === drag.pid) return null; // can't drop a pouch on itself
  const r = grid.getBoundingClientRect(), k = Number(grid.dataset.k);
  const cols = Number(grid.dataset.cols), rows = Number(grid.dataset.rows);
  const col = Math.max(0, Math.min(cols - 1, Math.floor((e.clientX - r.left) / (r.width / cols)) - drag.grabCol));
  const row = Math.max(0, Math.min(rows - 1, Math.floor((e.clientY - r.top) / (r.height / rows)) - drag.grabRow));
  return { grid, view, surface: grid.dataset.surface, field: grid.dataset.field, col, row, cols, rows, k, rowScale: Number(grid.dataset.rowscale) || 1 };
}
function endDrag(e) {
  if (!drag) return;
  const t = target(e);
  document.querySelectorAll(".drop-hint").forEach((n) => n.remove());
  drag.ghost.remove();
  const d = drag; drag = null;
  if (d.kind === "move" && !d.moved) { select(d.pid); return; }
  if (!t) return;
  const host = t.surface === "platform" ? undefined : t.surface;
  const dest = V(t.view).placements;
  if (d.kind === "new") {
    const id = `p${state.seq++}`;
    dest.push({ id, pouch: d.pouch, field: t.field, col: t.col ?? 0, row: t.row ?? 0, ...(host ? { host } : {}) });
    selected = id;
    const fp = footprint(pouchWith(d.pouch));
    const att = POUCHES[d.pouch].attachment;
    if (!t.loop && (fp.w == null || fp.h == null) && !["velcro_hook", "velcro_sandwich", "belt_only"].includes(att)) askFootprint(d.pouch);
  } else {
    const hit = findPl(d.pid);
    const pl = hit.pl;
    Object.assign(pl, { field: t.field, col: t.col ?? 0, row: t.row ?? 0 });
    if (host) pl.host = host; else delete pl.host;
    if (hit.view !== t.view) {                               // moved to the other side: take what's mounted on it along
      const src = V(hit.view).placements, moving = new Set([pl.id]);
      for (const x of src) if (x.host && moving.has(x.host)) moving.add(x.id);
      const list = src.filter((x) => moving.has(x.id));
      V(hit.view).placements.splice(0, src.length, ...src.filter((x) => !moving.has(x.id)));
      dest.push(...list);
    }
    selected = pl.id;
  }
  render();
}
function select(id) { selected = id; renderBoards(); }

// ---------------------------------------------------------------- dialogs
function askFootprint(pouchId) {
  const p = POUCHES[pouchId], cur = state.pouchOverrides[pouchId] ?? {};
  const fp = footprint(p);
  $("#dlg-title").textContent = `Footprint for ${p.model}`;
  $("#dlg-text").textContent = `${p.brand} doesn't publish this pouch's MOLLE footprint${fp.derived ? " (the current value is estimated from its dimensions)" : ""}. Count the columns it covers and its height in rows.`;
  $("#dlg-fields").innerHTML = `
    <label>Columns wide</label><input type="number" min="1" max="12" name="columns" value="${cur.columns ?? fp.w ?? ""}" required>
    <label>Height (rows / inches)</label><input type="number" min="1" max="14" name="height_rows" value="${cur.height_rows ?? fp.h ?? ""}" required>
    <label>Rows the straps weave</label><input type="number" min="1" max="12" name="strap_rows" value="${cur.strap_rows ?? fp.strapRows ?? ""}" placeholder="optional">`;
  const dlg = $("#dlg");
  dlg.onclose = () => {
    if (dlg.returnValue !== "ok") return;
    const f = new FormData($("#dlg-form")), o = {};
    for (const k of ["columns", "height_rows", "strap_rows"]) { const v = Number(f.get(k)); if (v > 0) o[k] = v; }
    if (o.columns && o.height_rows) { state.pouchOverrides[pouchId] = o; render(); }
  };
  dlg.showModal();
}

// ---------------------------------------------------------------- events
$("#platform-search").addEventListener("input", renderPlatforms);
$("#platform-cats").addEventListener("click", (e) => { const c = e.target.closest("[data-cat]"); if (!c) return; catFilter = c.dataset.cat; renderPlatforms(); });
$("#platform-list").addEventListener("click", (e) => { const li = e.target.closest("[data-id]"); if (li) switchPlatform(li.dataset.id); });
function switchPlatform(id, step = 1) {
  if (id !== state.front.platformId) {
    if (allPlacements().length && !confirm("Switch platform? Pouches on the current build will be cleared.")) return;
    state = { ...state, front: blankView(id), back: null, mountOn: null, inserts: {} };
    aligning = false; selected = null;
  }
  state.step = step;
  render();
}
for (const id of ["#pouch-search", "#pouch-brand", "#pouch-type", "#placeable-only"]) $(id).addEventListener("input", renderCatalog);

// steps, back choice, size pickers, view tabs
document.addEventListener("click", (e) => {
  const s = e.target.closest("[data-step]"); if (s) { e.preventDefault(); goStep(Number(s.dataset.step)); return; }
  const b = e.target.closest("[data-back]"); if (b) { setBack(b.dataset.back); return; }
  const v = e.target.closest("[data-show]"); if (v) { state.show = v.dataset.show; render(); }
});
document.addEventListener("change", (e) => {
  const k = e.target.dataset?.size;
  if (k) { (k === "back" ? state.back : state.front).size = e.target.value || null; render(); }
  if (e.target.id === "showmags") { state.showMags = e.target.checked; renderBoards(); save(); }
});

$("#pouch-list").addEventListener("pointerdown", (e) => { const li = e.target.closest("[data-pouch]"); if (!li) return; e.preventDefault(); startDrag(e, "new", li.dataset.pouch); });
// Align mode: move / resize a grid overlay on the photo; saved per platform in state.calib (fractions of the photo).
let align = null;
$("#boards").addEventListener("pointerdown", (e) => {
  if (!aligning) return;
  const ov = e.target.closest(".stage .ov"); if (!ov) return;
  e.preventDefault(); e.stopImmediatePropagation();
  const st = ov.parentElement.getBoundingClientRect(), r = ov.getBoundingClientRect();
  align = { ov, view: ov.closest("[data-view]")?.dataset.view ?? "front", fid: ov.dataset.ovf, mode: e.target.dataset.h ?? "move", x0: e.clientX, y0: e.clientY, st,
    r0: [(r.left - st.left) / st.width, (r.top - st.top) / st.height, r.width / st.width, r.height / st.height] };
}, true);
window.addEventListener("pointermove", (e) => {
  if (!align) return;
  const dx = (e.clientX - align.x0) / align.st.width, dy = (e.clientY - align.y0) / align.st.height;
  let [x, y, w, h] = align.r0;
  if (align.mode === "move") { x += dx; y += dy; }
  if (align.mode === "se") { w += dx; h += dy; }
  if (align.mode === "nw") { x += dx; y += dy; w -= dx; h -= dy; }
  w = Math.max(0.03, w); h = Math.max(0.03, h);
  align.rect = [x, y, w, h].map((v) => +v.toFixed(4));
  Object.assign(align.ov.style, { left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` });
});
window.addEventListener("pointerup", () => {
  if (!align) return;
  const p = platform(align.view);
  if (align.rect) { state.calib ??= {}; (state.calib[p.id] ??= {})[align.fid] = fromView(align.rect, viewOf(p, align.view)); }
  align = null; render();
});
$("#boards").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-align]"); if (!b) return;
  const act = b.dataset.align, pid = b.dataset.pid;
  if (act === "toggle") { aligning = !aligning; selected = null; }
  if (act === "reset") { delete state.calib?.[pid]; }
  if (act === "copy") {
    const txt = JSON.stringify({ [pid]: { grid: calibOf(PLATFORMS[pid]) } });
    try { await navigator.clipboard.writeText(txt); toast("Alignment copied — paste it to add it to the database"); } catch { prompt("Alignment:", txt); }
    return;
  }
  render();
});
$("#boards").addEventListener("pointerdown", (e) => {
  const el = e.target.closest(".pouch, .tag-pouch"); if (!el) return;
  e.preventDefault();
  const hit = findPl(el.dataset.pid); if (!hit) return;
  startDrag(e, "move", hit.pl.pouch, hit.pl.id);
});
window.addEventListener("pointermove", moveGhost);
window.addEventListener("pointerup", endDrag);

$("#boards").addEventListener("click", (e) => {
  const b = e.target.closest("[data-ovsave]"); if (!b) return;
  const view = b.closest("[data-view]").dataset.view, id = b.dataset.ovsave, o = {};
  b.closest(".field-card").querySelectorAll(`[data-ov="${id}"]`).forEach((inp) => { if (Number(inp.value) > 0) o[inp.dataset.k] = Number(inp.value); });
  const ov = V(view).overrides; ov[id] = { ...(ov[id] ?? {}), ...o }; render();
});
$("#selection").addEventListener("click", (e) => {
  const act = e.target.closest("[data-act]")?.dataset.act; if (!act || act === "columns") return;
  const hit = findPl(selected); if (!hit) return;
  const pl = hit.pl;
  if (act === "remove") { removePlacement(pl.id); }
  if (act === "rotate") { pl.orientation = pl.orientation === "horizontal" ? "vertical" : "horizontal"; }
  if (act === "footprint") { askFootprint(pl.pouch); return; }
  if (act === "dup") { const id = `p${state.seq++}`; V(hit.view).placements.push({ ...pl, id, col: pl.col + (footprint(pouchWith(pl.pouch)).w ?? 1) }); selected = id; }
  render();
});
$("#selection").addEventListener("change", (e) => { if (e.target.dataset.act === "columns") { findPl(selected).pl.columns = Number(e.target.value); render(); } });
$("#fit").addEventListener("change", (e) => {
  const t = e.target;
  if (t.dataset.fit === "mount") state.mountOn = t.value || null;
  if (t.dataset.fit === "insert") { state.inserts ??= {}; if (t.value) state.inserts[t.dataset.pocket] = t.value; else delete state.inserts[t.dataset.pocket]; }
  render();
});
$("#fit").addEventListener("click", (e) => {
  const a = e.target.closest("[data-goto], [data-mount]"); if (!a) return;
  e.preventDefault();
  if (a.dataset.goto) return switchPlatform(a.dataset.goto);
  const host = state.front.platformId; switchPlatform(a.dataset.mount);       // open the item, pre-mounted on this host
  if (state.front.platformId === a.dataset.mount) { state.mountOn = host; render(); }
});
$("#checks").addEventListener("click", (e) => {
  const r = e.target.closest("[data-pid]"); if (!r?.dataset.pid) return;
  selected = r.dataset.pid;
  if (state.step !== 3) goStep(3); else renderBoards();
});
function removePlacement(id) {
  // removing a host also removes what's mounted on it
  const doomed = new Set([id]);
  for (const k of views()) {
    let grew = true;
    while (grew) { grew = false; for (const p of V(k).placements) if (p.host && doomed.has(p.host) && !doomed.has(p.id)) { doomed.add(p.id); grew = true; } }
    const list = V(k).placements; list.splice(0, list.length, ...list.filter((p) => !doomed.has(p.id)));
  }
  selected = null;
}
window.addEventListener("keydown", (e) => {
  if (!selected || ["INPUT", "SELECT"].includes(document.activeElement?.tagName)) return;
  const pl = findPl(selected)?.pl; if (!pl) return;
  const mv = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (mv) { e.preventDefault(); pl.col = Math.max(0, pl.col + mv[0]); pl.row = Math.max(0, pl.row + mv[1]); render(); }
  if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); removePlacement(selected); render(); }
  if (e.key === "Escape") { selected = null; renderBoards(); }
});

$("#btn-example").addEventListener("click", () => { state = structuredClone(EXAMPLE); selected = null; render(); toast("Example loaded"); });
$("#btn-clear").addEventListener("click", () => { for (const k of views()) V(k).placements.splice(0); selected = null; render(); });
for (const b of ["#btn-share", "#btn-share2"]) $(b).addEventListener("click", async () => { try { await navigator.clipboard.writeText(shareLink()); toast("Share link copied"); } catch { prompt("Copy this link:", shareLink()); } });

// ---------------------------------------------------------------- boot
if (!PLATFORMS[state.front?.platformId] || (state.back?.kind === "panel" && !PLATFORMS[state.back.platformId])) state = structuredClone(EXAMPLE);
renderCatalogFilters();
render();
