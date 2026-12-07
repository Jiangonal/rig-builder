// MOLLE grid engine. Pure ES module: runs in the browser and in Node.
//
// Coordinates: every MOLLE field is a grid of `columns` x `rows` PALS cells.
// col 0 = leftmost column (as seen from the front), row 0 = top row.
// One PALS row ~= 1in tall, one column ~= 1.5in wide. Half-inch-interval fields
// (webbing "half_inch") have two rows per inch; pouch heights are scaled to match.
//
// A placement puts a pouch's top-left body corner at (col, row) on a field:
//   { id, pouch, field, col, row, orientation?, columns?, host? }
// `host` = the id of another placement whose POUCH carries its own MOLLE (pouch-on-pouch).
// Without `host`, the field belongs to the platform.
//
// The pouch body covers columns [col, col+w) and rows [row, row+h).
// Its straps weave through `strap_rows` rows starting at `strap_offset` (default 0 = top of pouch).
//
// UNDER-MOUNTING: a pouch may be placed lower than flush. Straps that land below the last PALS
// row have nothing to weave into, so fewer rows are engaged and the body overhangs the edge.
// What is below each edge is described by `field.below`:
//   { type: "open" } | { type: "open", adjacent_face } | { type: "blocked", note }
//   { type: "field", field, gap_rows } | absent / { type: "unknown" }
//
// Result: { level, checks: [{ level: ok|info|warn|error|unknown, code, msg, placement }], summary }.

export const ROW_IN = 1;      // PALS row pitch (in)
export const COL_IN = 1.5;    // PALS column pitch (in)

const DEFAULT_MIN_ENGAGED = (strapRows) => (strapRows >= 3 ? 2 : 1);

// Which pouch attachment styles work with which webbing.
const ATTACH_VS_WEBBING = {
  molle_straps:     { sewn_pals: "ok", laser_cut: "ok", half_inch: "warn", unspecified: "info" },
  helium_whisper:   { sewn_pals: "ok", laser_cut: "ok", half_inch: "warn", unspecified: "info" },
  malice_clips:     { sewn_pals: "ok", laser_cut: "warn", half_inch: "warn", unspecified: "info" },
  laser_cut_tabs:   { sewn_pals: "ok", laser_cut: "ok", half_inch: "warn", unspecified: "info" },
  half_inch_straps: { sewn_pals: "warn", laser_cut: "warn", half_inch: "ok", unspecified: "info" },
  clips:            { sewn_pals: "ok", laser_cut: "warn", half_inch: "warn", unspecified: "info" },
};
const NON_PALS = { velcro_hook: 1, velcro_sandwich: 1, belt_only: 1 };

/** Pouch dimensions in inches; accepts dimensions_cm (SORD publishes metric). */
export function dimsIn(pouch) {
  if (pouch.dimensions_in) return pouch.dimensions_in;
  const c = pouch.dimensions_cm;
  if (!c) return {};
  const cv = (v) => (typeof v === "number" ? +(v / 2.54).toFixed(2) : null);
  return { w: cv(c.w), h: cv(c.h), d: cv(c.d) };
}

/** Resolve an item's (platform's or pouch's) MOLLE fields for a size, applying size + user overrides. */
export function resolveFields(item, { size, overrides = {} } = {}) {
  const sizeDef = Array.isArray(item.sizes)
    ? item.sizes.find((s) => typeof s === "object" && s.name === size)
    : null;
  return (item.molle_fields ?? []).map((f) => {
    const fromSize = sizeDef?.molle_overrides?.[f.id] ?? {};
    const user = overrides[f.id] ?? {};
    return {
      ...f,
      columns: user.columns ?? fromSize.columns ?? f.columns ?? null,
      rows: user.rows ?? fromSize.rows ?? f.rows ?? null,
      user_override: Object.keys(user).length > 0,
      needs_size: f.columns_by_size && !sizeDef && user.columns == null,
    };
  });
}

/** Normalise a pouch's footprint for an orientation (and a chosen column count, if it offers options). */
export function footprint(pouch, orientation = "vertical", chosenColumns = null) {
  const fp = pouch.footprint ?? {};
  const options = fp.columns_options ?? null;
  let w = chosenColumns ?? fp.columns ?? (options ? options[0] : null);
  let h = fp.height_rows ?? null;
  let strapRows = fp.strap_rows ?? null;
  let derived = false;
  // Prefer the maker's published footprint (e.g. Spiritus 'Molle Columns' / 'Molle Rows').
  // Only when that's missing, estimate from inches: width / 1.5in per column, height to the nearest whole row.
  const d = dimsIn(pouch);
  if (w == null && d.w != null) { w = Math.max(1, Math.round(d.w / COL_IN)); derived = true; }
  // Nearest whole row: a 7.48in pouch sits on 7 rows (rounding up made every estimated pouch look a row too tall).
  if (h == null && d.h != null) { h = Math.max(1, Math.round(d.h / ROW_IN)); derived = true; }
  if (orientation === "horizontal") {
    if (!(pouch.orientations ?? ["vertical"]).includes("horizontal"))
      return { error: `${pouch.model} is not rated for horizontal mounting` };
    const hz = fp.horizontal ?? {};
    const w0 = w, h0 = h;
    w = hz.columns ?? (h0 != null ? Math.ceil((h0 * ROW_IN) / COL_IN) : null);
    h = hz.height_rows ?? (w0 != null ? Math.ceil((w0 * COL_IN) / ROW_IN) : null);
    strapRows = hz.strap_rows ?? null;
    if (hz.columns == null || hz.height_rows == null) derived = true;
  }
  return {
    w, h, derived, options,
    strapRows,
    strapOffset: fp.strap_offset ?? 0,
    minEngaged: pouch.undermount?.min_engaged_rows ?? (strapRows ? DEFAULT_MIN_ENGAGED(strapRows) : 1),
    undermountOk: pouch.undermount?.possible !== false,
  };
}

/**
 * Validate a full loadout on one platform (including pouches stacked on pouches).
 * @param platform   platform record
 * @param pouches    map id -> pouch record
 * @param placements [{ id, pouch, field, col, row, orientation?, columns?, host? }]
 * @param opts       { size, overrides, pouchOverrides }
 *                   overrides: { fieldId: { columns, rows } } for the platform's own fields
 *                   pouchOverrides: { pouchId: { columns, height_rows, strap_rows } } when a maker publishes no footprint
 */
export function checkLayout(platform, pouches, placements, opts = {}) {
  const checks = [];
  const add = (level, code, msg, placement = null) => checks.push({ level, code, msg, placement });
  const byId = Object.fromEntries(placements.map((p) => [p.id, p]));
  const mapFields = (arr) => Object.fromEntries(arr.map((f) => [f.id, f]));

  // ---- Surfaces: the platform, plus every placed pouch that something is stacked on ----
  const platformSurface = { key: "platform", label: platform.model, fields: mapFields(resolveFields(platform, opts)), loops: platform.loop_fields ?? [], depth: 0 };
  const surfaces = { platform: platformSurface };
  const surfaceOf = (p, trail = []) => {
    if (!p.host) return platformSurface;
    if (surfaces[p.host]) return surfaces[p.host];
    const hp = byId[p.host];
    if (!hp) return { error: `host placement "${p.host}" doesn't exist` };
    if (hp.id === p.id || trail.includes(hp.id)) return { error: "circular stacking (a pouch can't carry itself)" };
    const parent = surfaceOf(hp, [...trail, p.id]);
    if (parent.error) return parent;
    const hpouch = pouches[hp.pouch];
    if (!hpouch) return { error: `host pouch "${hp.pouch}" unknown` };
    const s = { key: hp.id, label: hpouch.model, hostPlacement: hp, hostPouch: hpouch, fields: mapFields(resolveFields(hpouch)), loops: hpouch.loop_fields ?? [], depth: parent.depth + 1 };
    surfaces[hp.id] = s;
    return s;
  };

  // Occupancy per surface+field: "c,r" -> placement id
  const occ = {};
  const claim = (sKey, fieldId, c, r, pid) => {
    const k = `${sKey}::${fieldId}`;
    occ[k] ??= new Map();
    const prev = occ[k].get(`${c},${r}`);
    if (prev && prev !== pid) return prev;
    occ[k].set(`${c},${r}`, pid);
    return null;
  };
  const collided = new Set();
  const geom = {}; // placement id -> { s, f, w, h } for later passes

  for (const f of Object.values(platformSurface.fields)) {
    if (f.confidence === "needs_verification")
      add("warn", "field_unverified", `${platform.model} "${f.id}" grid is unverified: ${f.note ?? ""}`.trim());
    if (f.confidence === "derived")
      add("info", "field_derived", `${platform.model} "${f.id}" grid (${f.columns}x${f.rows}) was counted by us, not published as-is: ${f.note ?? ""}`.trim());
    if (f.user_override)
      add("info", "field_user_override", `"${f.id}" uses grid size you entered (${f.columns}x${f.rows}), not published data`);
  }

  for (const p of placements) {
    let pouch = pouches[p.pouch];
    const tag = { id: p.id, pouch: p.pouch, field: p.field, host: p.host ?? null };
    if (!pouch) { add("error", "unknown_pouch", `Unknown pouch "${p.pouch}"`, tag); continue; }
    const po = opts.pouchOverrides?.[p.pouch];
    if (po) {
      pouch = { ...pouch, footprint: { ...(pouch.footprint ?? {}), ...po } };
      add("info", "pouch_user_override", `${pouch.model} footprint uses values you entered (${Object.entries(po).map(([k, v]) => `${k} ${v}`).join(", ")}), not published data`, tag);
    }
    const s = surfaceOf(p);
    if (s.error) { add("error", "bad_host", s.error, tag); continue; }
    const att = pouch.attachment ?? "molle_straps";

    // ---- Pouch-on-pouch specifics ----
    if (s.depth > 0) {
      const hp = s.hostPouch;
      add("info", "stacked", `${pouch.model} is mounted on ${hp.model}`, tag);
      if (s.depth >= 2) add("warn", "stacked_deep", `${pouch.model} is stacked ${s.depth} pouches deep - retention and access get worse with each layer`, tag);
      if (NON_PALS[hp.attachment] && hp.attachment !== "belt_only")
        add("warn", "host_on_velcro", `${hp.model} is held on only by ${hp.attachment.replace("_", " ")}; extra weight on it may peel it off`, tag);
      const f0 = s.fields[p.field];
      if (f0 && f0.face === "front" && ["front"].includes(hp.opening))
        add("warn", "covers_host_opening", `${pouch.model} covers ${hp.model}'s front opening`, tag);
      const dh = dimsIn(hp).d, dc = dimsIn(pouch).d;
      if (f0 && f0.face === "front" && dh != null && dc != null && dh + dc >= 4)
        add("warn", "standoff", `${hp.model} + ${pouch.model} stick out ~${+(dh + dc).toFixed(1)}in - check reach and prone clearance`, tag);
    }

    // ---- Loop / Velcro-sandwich fields ----
    const loop = s.loops.find((l) => l.id === p.field);
    if (loop) {
      const sandwich = loop.kind === "velcro_sandwich";
      if (sandwich) {
        if (att !== "velcro_sandwich") add("error", "needs_sandwich_pouch", `"${loop.id}" is a Velcro sandwich edge; ${pouch.model} mounts with ${att}`, tag);
        else add("ok", "fits", `${pouch.model} fits the Velcro sandwich "${loop.id}"`, tag);
        continue;
      }
      if (att === "velcro_sandwich") { add("error", "needs_sandwich_edge", `${pouch.model} needs a Velcro sandwich edge, not a plain loop field`, tag); continue; }
      if (att !== "velcro_hook") { add("error", "needs_pals", `${pouch.model} mounts with ${att}; "${loop.id}" is a loop (Velcro) field`, tag); continue; }
      const hk = pouch.hook_backing_in;
      if (!hk || hk.w == null || hk.h == null || loop.width_in == null || loop.height_in == null)
        add("unknown", "loop_size_unknown", `Can't compare ${pouch.model}'s hook area with "${loop.id}" - a size is unpublished`, tag);
      else if (hk.w > loop.width_in || hk.h > (loop.height_center_in ?? loop.height_in))
        add("warn", "hook_exceeds_loop", `${pouch.model} hook area ${hk.w}x${hk.h}in is larger than "${loop.id}" (${loop.width_in}x${loop.height_in}in) - partial engagement`, tag);
      else add("ok", "fits", `${pouch.model} fits on loop field "${loop.id}"`, tag);
      continue;
    }

    const f = s.fields[p.field];
    if (!f) { add("error", "unknown_field", `${s.label} has no MOLLE or loop field "${p.field}"`, tag); continue; }

    // ---- 1. Attachment vs webbing ----
    if (att === "velcro_hook") { add("error", "needs_loop_field", `${pouch.model} is hook-backed and needs a loop field, not PALS`, tag); continue; }
    if (att === "velcro_sandwich") { add("error", "needs_sandwich_edge", `${pouch.model} needs a Velcro sandwich edge, not PALS`, tag); continue; }
    if (att === "belt_only") { add("error", "belt_only", `${pouch.model} is belt-only and won't line up with PALS (manufacturer)`, tag); continue; }
    if (pouch.attachment_note) add("info", "attachment_note", `${pouch.model}: ${pouch.attachment_note}`, tag);
    const web = f.webbing ?? "unspecified";
    const aw = ATTACH_VS_WEBBING[att]?.[web] ?? "info";
    if (aw === "warn" && web === "half_inch")
      add("warn", "half_inch_field", `"${f.id}" is 1/2in-interval MOLLE: standard straps weave every other slot - confirm ${pouch.model} seats tight`, tag);
    else if (aw === "warn") add("warn", "webbing_marginal", `${pouch.model} (${att}) on ${web} webbing: fit is tight or retention reduced`, tag);
    else if (aw === "info") add("info", "webbing_unknown", `Webbing type on "${f.id}" is not published; strap fit assumed`, tag);

    // ---- 2. Grid known? ----
    if (f.needs_size) { add("unknown", "size_required", `Choose a size: "${f.id}" columns vary by size`, tag); continue; }
    if (f.columns == null || f.rows == null) {
      add("unknown", "grid_unknown", `"${f.id}" on ${s.label} isn't published (${f.columns ?? "?"} cols x ${f.rows ?? "?"} rows). Enter it to check this placement.`, tag);
      continue;
    }

    // ---- 3. Footprint ----
    const fp = footprint(pouch, p.orientation, p.columns ?? null);
    if (fp.error) { add("error", "orientation", fp.error, tag); continue; }
    if (fp.options && p.columns != null && !fp.options.includes(p.columns)) { add("error", "bad_column_option", `${pouch.model} mounts on ${fp.options.join(" or ")} columns, not ${p.columns}`, tag); continue; }
    if (fp.options && p.columns == null) add("info", "column_option_default", `${pouch.model} can mount on ${fp.options.join(" or ")} columns; using ${fp.w}`, tag);
    if (fp.w == null || fp.h == null) { add("unknown", "pouch_footprint_unknown", `${pouch.model} PALS footprint and dimensions aren't published`, tag); continue; }
    if (fp.derived) add("info", "footprint_derived", `${pouch.model} footprint estimated from its dimensions as ${fp.w} col x ${fp.h} rows`, tag);
    // Unknown strap rows: assume up to 3 (common full-height weave) - the cautious choice for under-mount checks.
    let strapRows = fp.strapRows ?? Math.min(fp.h, 3);
    if (fp.strapRows == null) add("info", "strap_rows_assumed", `${pouch.model}: strap rows not published; assuming ${strapRows} for under-mount checks`, tag);
    // Half-inch fields have 2 rows per inch.
    const k = web === "half_inch" && att !== "half_inch_straps" ? 2 : 1;
    const h = fp.h * k, minEngaged = fp.minEngaged * k, strapOffset = fp.strapOffset * k;
    strapRows *= k;

    // ---- 4. Horizontal bounds (no wrap between faces) ----
    if (p.col < 0 || p.col + fp.w > f.columns) {
      add("error", "out_of_bounds_x", `${pouch.model} is ${fp.w} col wide; "${f.id}" has ${f.columns} columns (placed at col ${p.col + 1}-${p.col + fp.w})`, tag);
      continue;
    }
    if (p.row < 0) { add("error", "out_of_bounds_y", `${pouch.model} placed above the top row`, tag); continue; }

    // ---- 5. Strap engagement (under-mounting) ----
    const strapTop = p.row + strapOffset;
    const engaged = Math.max(0, Math.min(strapRows, f.rows - strapTop));
    if (engaged === 0) { add("error", "not_attached", `${pouch.model} straps don't reach any PALS row on "${f.id}"`, tag); continue; }
    const undermounted = engaged < strapRows;
    if (undermounted) {
      if (!fp.undermountOk) add("error", "undermount_not_supported", `${pouch.model} can't be under-mounted (manufacturer)`, tag);
      else if (engaged < minEngaged)
        add("warn", "undermount_low_retention", `Under-mounted: only ${engaged}/${strapRows} strap rows engaged (min ${minEngaged}) - pouch may flop`, tag);
      else add("info", "undermounted", `Under-mounted by ${strapRows - engaged} row(s): ${engaged}/${strapRows} strap rows engaged`, tag);
    }

    // ---- 6. Body cells + overhang ----
    const overhangRows = Math.max(0, p.row + h - f.rows);
    geom[p.id] = { s, f, w: fp.w, h, col: p.col, row: p.row, k, strapTop, strapRows, engaged, overhangRows, derived: fp.derived || !!po };
    for (let r = p.row; r < Math.min(p.row + h, f.rows); r++)
      for (let c = p.col; c < p.col + fp.w; c++) {
        const other = claim(s.key, f.id, c, r, p.id);
        if (other) collided.add([p.id, other].sort().join("|"));
      }

    if (overhangRows > 0) {
      const below = f.below ?? { type: "unknown" };
      const inches = +(overhangRows / k * ROW_IN).toFixed(1);
      if (below.type === "blocked")
        add("error", "overhang_blocked", `${pouch.model} hangs ${inches}in below "${f.id}", but that edge is blocked${below.note ? ` (${below.note})` : ""}`, tag);
      else if (below.type === "open") {
        add(undermounted ? "info" : "ok", "overhang_open", `${pouch.model} hangs ${inches}in below "${f.id}" (open edge)`, tag);
        if (below.adjacent_face) {
          const clash = placements.some((q) => q !== p && (q.host ?? "platform") === s.key && s.fields[q.field]?.face === below.adjacent_face);
          if (clash) add("warn", "overhang_adjacent_face", `${pouch.model} hangs below "${f.id}" and there are pouches on the ${below.adjacent_face} face - check they don't collide`, tag);
        }
        if (below.max_overhang_rows != null && inches > below.max_overhang_rows)
          add("warn", "overhang_long", `${pouch.model} hangs ${inches}in; more than ${below.max_overhang_rows}in may hit the belt/cummerbund`, tag);
      } else if (below.type === "field") {
        const nf = s.fields[below.field];
        const gap = below.gap_rows;
        if (!nf) add("warn", "overhang_unknown_field", `Overhang lands on "${below.field}", which isn't in the data`, tag);
        else if (gap == null) add("warn", "overhang_gap_unknown", `${pouch.model} overhangs onto "${nf.id}"; spacing between the fields isn't published`, tag);
        else {
          const intoRows = overhangRows - gap;
          if (intoRows > 0 && nf.columns != null && nf.rows != null) {
            add("info", "overhang_into_field", `${pouch.model} covers the top ${intoRows} row(s) of "${nf.id}"`, tag);
            const shift = Math.round((nf.columns - f.columns) / 2); // assumes fields are centred
            for (let r = 0; r < Math.min(intoRows, nf.rows); r++)
              for (let c = p.col + shift; c < p.col + shift + fp.w; c++) {
                if (c < 0 || c >= nf.columns) continue;
                const other = claim(s.key, nf.id, c, r, p.id);
                if (other) collided.add([p.id, other].sort().join("|"));
              }
            if (shift !== 0) add("info", "field_alignment_assumed", `Assumed "${f.id}" is centred over "${nf.id}"`, tag);
          }
        }
      } else add("warn", "overhang_unknown", `${pouch.model} hangs ${inches}in below "${f.id}"; what's below that edge isn't in the data`, tag);
    }

    // ---- 7. Side faces: lateral protrusion ----
    if (["sides", "left_side", "right_side"].includes(f.face) && (dimsIn(pouch).d ?? 0) >= 2)
      add("info", "side_protrusion", `${pouch.model} adds ~${dimsIn(pouch).d}in of width on the side - check arm/reload clearance`, tag);

    if (!undermounted && overhangRows === 0) add("ok", "fits", `${pouch.model} fits on "${f.id}"${s.depth ? ` of ${s.label}` : ""} at col ${p.col + 1}, row ${p.row + 1}`, tag);
  }

  // ---- 8. Overlaps ----
  for (const pair of collided) {
    const [a, b] = pair.split("|");
    add("error", "overlap", `Placements ${a} and ${b} overlap`, { id: a, ids: [a, b] });
  }

  // ---- 9. Access: deep pouch directly on top of a top-opening pouch (same surface + field) ----
  for (const a of placements) for (const b of placements) {
    const ga = geom[a.id], gb = geom[b.id];
    if (a === b || !ga || !gb || ga.s !== gb.s || ga.f !== gb.f) continue;
    const pa = pouches[a.pouch], pb = pouches[b.pouch];
    const touching = a.row + ga.h === b.row;
    const colOverlap = a.col < b.col + gb.w && b.col < a.col + ga.w;
    if (touching && colOverlap && (pb.opening ?? "top") === "top" && (dimsIn(pa).d ?? 0) >= 1.5)
      add("warn", "blocks_access", `${pa.model} sits right on top of ${pb.model}'s opening - leave a row gap or swap them`, { id: a.id });
  }

  // ---- 10. Usage summary (platform fields, plus each pouch used as a host) ----
  const sumFields = (s) => Object.fromEntries(Object.values(s.fields).map((f) => {
    if (f.columns == null || f.rows == null) return [f.id, { known: false }];
    const used = occ[`${s.key}::${f.id}`]?.size ?? 0;
    return [f.id, { known: true, columns: f.columns, rows: f.rows, cells: f.columns * f.rows, used, free: f.columns * f.rows - used }];
  }));
  const summary = sumFields(platformSurface);
  const hosts = Object.fromEntries(Object.values(surfaces).filter((s) => s.depth > 0).map((s) => [s.key, sumFields(s)]));
  if (Object.keys(hosts).length) summary._hosts = hosts;
  const RANK = ["error", "warn", "unknown", "info", "ok"];
  const level = RANK.find((l) => checks.some((c) => c.level === l)) ?? "ok";

  // ---- 11. Geometry for renderers (what was actually checked, in grid units) ----
  const concerns = (c, id) => c.placement?.id === id || c.placement?.ids?.includes(id);
  const placementLevel = (id) => RANK.find((l) => checks.some((c) => concerns(c, id) && c.level === l)) ?? "ok";
  const layout = {
    surfaces: Object.values(surfaces).map((s) => ({
      key: s.key, label: s.label, depth: s.depth,
      fields: Object.values(s.fields).map(({ id, face, columns, rows, webbing, below, confidence, note }) => ({ id, face, columns, rows, webbing, below, confidence, note })),
      loops: s.loops.map(({ id, face, kind, width_in, height_in }) => ({ id, face, kind, width_in, height_in })),
    })),
    placements: placements.map((p) => {
      const g = geom[p.id];
      return {
        id: p.id, pouch: p.pouch, model: pouches[p.pouch]?.model ?? p.pouch, host: p.host ?? null, field: p.field,
        level: placementLevel(p.id),
        geometry: g ? { surface: g.s.key, field: g.f.id, col: g.col, row: g.row, w: g.w, h: g.h, k: g.k, strapTop: g.strapTop, strapRows: g.strapRows, engaged: g.engaged, overhangRows: g.overhangRows, estimated: g.derived } : null,
      };
    }),
  };
  return { level, checks, summary, layout };
}
