// Tests for src/engine/molle.js. Run: node --test scripts/
// Uses real records from dist/db.json where possible, plus synthetic fixtures (marked TEST) for edge cases.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkLayout, footprint } from "../src/engine/molle.js";
import { scenarios, evaluate } from "./scenarios.mjs";

const db = JSON.parse(readFileSync(new URL("../dist/db.json", import.meta.url)));
const P = Object.fromEntries(db.platforms.map((p) => [p.id, p]));
const realPouches = Object.fromEntries(db.pouches.map((p) => [p.id, p]));

// TEST fixtures - not real products.
const T = {
  mag2x4: { model: "TEST 2col x 4row mag", footprint: { columns: 2, height_rows: 4, strap_rows: 2 }, dimensions_in: { d: 1.2 }, opening: "top" },
  deep2x3: { model: "TEST deep admin", footprint: { columns: 2, height_rows: 3, strap_rows: 2 }, dimensions_in: { d: 2.5 }, opening: "front" },
  tall3strap: { model: "TEST 3-strap", footprint: { columns: 1, height_rows: 3, strap_rows: 3 }, opening: "top" },
  noUnder: { model: "TEST no-undermount", footprint: { columns: 1, height_rows: 2, strap_rows: 2 }, undermount: { possible: false } },
  wide4: { model: "TEST 4col", footprint: { columns: 4, height_rows: 2, strap_rows: 2 } },
  halfInch: { model: "TEST half-inch", footprint: { columns: 1, height_rows: 2, strap_rows: 2 }, attachment: "half_inch_straps" },
  horiz: { model: "TEST horizontal-capable", footprint: { columns: 1, height_rows: 4, strap_rows: 1 }, orientations: ["vertical", "horizontal"] },
  ...realPouches,
};
const codes = (r) => r.checks.map((c) => c.code);
const lvl = (r, code) => r.checks.find((c) => c.code === code)?.level;

// Synthetic platform with every edge type.
const RIG = {
  model: "TEST rig",
  molle_fields: [
    { id: "top", face: "front_top", webbing: "sewn_pals", columns: 6, rows: 2, below: { type: "field", field: "main", gap_rows: 0 } },
    { id: "main", face: "front", webbing: "sewn_pals", columns: 6, rows: 3, below: { type: "open", adjacent_face: "bottom", max_overhang_rows: 2 } },
    { id: "bottom", face: "bottom", webbing: "sewn_pals", columns: 6, rows: 1, below: { type: "open" } },
    { id: "side_l", face: "left_side", webbing: "sewn_pals", columns: 1, rows: 3, below: { type: "blocked", note: "cummerbund" } },
    { id: "laser", face: "rear", webbing: "laser_cut", columns: 4, rows: 4, below: { type: "open" } },
    { id: "half", face: "rear_bottom", webbing: "half_inch", columns: 6, rows: 7 },
    { id: "mystery", face: "inside", webbing: "unspecified", columns: 4, rows: 4 },
  ],
  loop_fields: [{ id: "loop", face: "front", width_in: 9, height_in: 3 }, { id: "loop_big", face: "bottom", width_in: 10, height_in: 5 }],
};
const at = (pouch, field, col, row, extra = {}) => ({ id: `${pouch}@${field}:${col},${row}`, pouch, field, col, row, ...extra });

// ---- Shared real-gear scenarios (also drawn by scripts/render.mjs) ----
for (const sc of scenarios)
  test(`scenario: ${sc.name}`, () => {
    assert.ok(P[sc.platform], `platform ${sc.platform} missing`);
    const { fails } = evaluate(sc, P, realPouches);
    assert.deepEqual(fails, []);
  });

test("flush mount fits", () => {
  const r = checkLayout(RIG, T, [at("mag2x4", "laser", 0, 0)]);
  assert.ok(codes(r).includes("fits"));
  assert.equal(r.summary.laser.used, 8);
});

test("pouch taller than field overhangs an open edge without error", () => {
  const r = checkLayout(RIG, T, [at("mag2x4", "main", 0, 0)]); // 4 rows on a 3-row field
  assert.equal(lvl(r, "overhang_open"), "ok");
  assert.notEqual(r.level, "error");
});

test("under-mount by one row: fewer straps engaged, info only", () => {
  const r = checkLayout(RIG, T, [at("mag2x4", "main", 0, 2)]); // straps on row 3 only
  assert.equal(lvl(r, "undermounted"), "info");
  assert.equal(lvl(r, "overhang_open"), "info");
  assert.ok(r.summary.main.free > 0, "MOLLE above the pouch is left unused");
});

test("under-mount below minimum engagement warns", () => {
  const r = checkLayout(RIG, T, [at("tall3strap", "main", 0, 2)]); // 1 of 3 engaged, min 2
  assert.equal(lvl(r, "undermount_low_retention"), "warn");
});

test("straps entirely off the grid is an error", () => {
  const r = checkLayout(RIG, T, [at("mag2x4", "main", 0, 3)]);
  assert.equal(lvl(r, "not_attached"), "error");
});

test("pouch rated not to be under-mounted", () => {
  const r = checkLayout(RIG, T, [at("noUnder", "main", 0, 2)]);
  assert.equal(lvl(r, "undermount_not_supported"), "error");
});

test("long overhang past the limit warns about the belt line", () => {
  const r = checkLayout(RIG, T, [at("mag2x4", "main", 0, 2)]); // 3 rows of overhang, limit 2
  assert.equal(lvl(r, "overhang_long"), "warn");
});

test("under-mounted pouch hanging over a populated bottom face warns", () => {
  const r = checkLayout(RIG, T, [at("mag2x4", "main", 0, 2), at("wide4", "bottom", 0, 0)]);
  assert.equal(lvl(r, "overhang_adjacent_face"), "warn");
});

test("side field: blocked edge refuses overhang, narrow field refuses wide pouch", () => {
  const r1 = checkLayout(RIG, T, [at("mag2x4", "side_l", 0, 0)]);
  assert.equal(lvl(r1, "out_of_bounds_x"), "error"); // 2 cols on a 1-col side
  const r2 = checkLayout(RIG, T, [at("tall3strap", "side_l", 0, 1)]);
  assert.equal(lvl(r2, "overhang_blocked"), "error");
});

test("overhang from upper field occupies the lower field and detects collision", () => {
  const r = checkLayout(RIG, T, [at("mag2x4", "top", 0, 0), at("wide4", "main", 0, 0)]);
  assert.ok(codes(r).includes("overhang_into_field"));
  assert.equal(lvl(r, "overlap"), "error");
});

test("overlap on the same field", () => {
  const r = checkLayout(RIG, T, [at("mag2x4", "laser", 0, 0), at("mag2x4", "laser", 1, 0)]);
  assert.equal(lvl(r, "overlap"), "error");
});

test("deep pouch directly above a top-opening pouch blocks access", () => {
  const r = checkLayout(RIG, T, [at("deep2x3", "laser", 0, 0), at("mag2x4", "laser", 0, 3)]);
  assert.equal(lvl(r, "blocks_access"), "warn");
});

test("webbing compatibility", () => {
  // 1/2in-interval fields take standard straps (every other slot) - warn, and count 2 rows per inch
  const rh = checkLayout(RIG, T, [at("mag2x4", "half", 0, 0)]);
  assert.equal(lvl(rh, "half_inch_field"), "warn");
  assert.equal(rh.summary.half.used, 2 * 7); // 4in pouch = 8 half-rows, clipped to the 7-row field
  assert.equal(lvl(checkLayout(RIG, T, [at("halfInch", "half", 0, 0)]), "half_inch_field"), undefined);
  assert.equal(lvl(checkLayout(RIG, T, [at("esstac-kywi-single-shorty", "laser", 0, 0)]), "webbing_marginal"), "warn"); // malice on laser cut
  assert.equal(lvl(checkLayout(RIG, T, [at("mag2x4", "mystery", 0, 0)]), "webbing_unknown"), "info");
});

test("horizontal mounting swaps the footprint, and is refused when not rated", () => {
  const fp = footprint(T.horiz, "horizontal");
  assert.equal(fp.w, 3); assert.equal(fp.h, 2);
  assert.ok(footprint(T.mag2x4, "horizontal").error);
});

test("hook-backed pouches: loop field OK, PALS refused", () => {
  assert.equal(lvl(checkLayout(RIG, T, [at("spiritus-sack-mk3", "loop_big", 0, 0)]), "fits"), "ok");
  assert.equal(lvl(checkLayout(RIG, T, [at("spiritus-sack-mk3", "loop", 0, 0)]), "hook_exceeds_loop"), "warn"); // 7x4 hook on 9x3 loop
  assert.equal(lvl(checkLayout(RIG, T, [at("spiritus-sack-mk3", "main", 0, 0)]), "needs_loop_field"), "error");
  assert.equal(lvl(checkLayout(RIG, T, [at("ferro-roll-1-trauma", "loop", 0, 0)]), "loop_size_unknown"), "unknown");
});

test("footprint derived from inches is flagged", () => {
  const r = checkLayout(RIG, T, [at("esstac-kywi-single-shorty", "main", 0, 0)]);
  assert.ok(codes(r).includes("footprint_derived"));
  const fp = footprint(T["esstac-kywi-single-shorty"]);
  assert.deepEqual([fp.w, fp.h], [2, 4]); // 3.25in wide -> 2 cols, 3.5in tall -> 4 rows
});

// ---- real platforms ----

test("SORD SCS front: needs a size, then uses the size's column count", () => {
  const p = P["sord-scs-chest-rig-front"];
  assert.equal(lvl(checkLayout(p, T, [at("mag2x4", "front", 0, 0)]), "size_required"), "unknown");
  // Rows were counted from the photo (6); columns still follow the size: L = 18 fits cols 15-16, M = 16 doesn't
  const r = checkLayout(p, T, [at("mag2x4", "front", 15, 0)], { size: "Large" });
  assert.ok(!codes(r).includes("out_of_bounds_x"));
  const r2 = checkLayout(p, T, [at("mag2x4", "front", 15, 0)], { size: "Medium", overrides: { front: { rows: 4 } } });
  assert.equal(lvl(r2, "out_of_bounds_x"), "error"); // M = 16 cols, pouch at cols 16-17
  assert.ok(codes(r2).includes("field_user_override"));
});

test("SORD Chest Rig Front: top-section overhang onto mid-section with unknown spacing warns", () => {
  // front_top is 5 rows (re-counted from the photo); a 4-row pouch from row 3 hangs 2 rows onto front_mid
  const r = checkLayout(P["sord-chest-rig-front"], T, [at("mag2x4", "front_top", 0, 3)]);
  assert.equal(lvl(r, "overhang_gap_unknown"), "warn");
});

test("Shaw ARC V4 front grid re-counted from the photo (6 x 5 laser-cut), flagged as not maker-confirmed", () => {
  const r = checkLayout(P["shaw-arc-placard-v4"], T, [at("mag2x4", "front", 0, 0)]);
  assert.equal(lvl(r, "field_derived"), "info");
  assert.equal(r.summary.front.cells, 30);
});

test("unverified grids are flagged (synthetic)", () => {
  const p = { model: "TEST", molle_fields: [{ id: "f", face: "front", webbing: "sewn_pals", columns: 2, rows: 2, confidence: "needs_verification", note: "conflict" }] };
  assert.equal(lvl(checkLayout(p, T, [at("mag2x4", "f", 0, 0)]), "field_unverified"), "warn");
});

test("Spiritus JSTA (published 3 col x 5 rows, 3 strap rows) on HSP MOD placard (6x5)", () => {
  const p = P["haley-mod-placard"];
  const r0 = checkLayout(p, T, [at("spiritus-jsta", "front", 0, 0)]);
  assert.ok(codes(r0).includes("fits"));
  assert.ok(!codes(r0).includes("footprint_derived"), "uses published footprint, not an estimate");
  assert.equal(r0.summary.front.used, 15);
  // drop one row: 3 strap rows still on the grid (rows 2-4), body hangs 1in below
  const r1 = checkLayout(p, T, [at("spiritus-jsta", "front", 0, 1)]);
  assert.ok(!codes(r1).includes("undermounted"));
  assert.equal(lvl(r1, "overhang_open"), "ok");
  // drop three rows: 2 of 3 strap rows engaged -> allowed under-mount (min 2)
  assert.equal(lvl(checkLayout(p, T, [at("spiritus-jsta", "front", 0, 3)]), "undermounted"), "info");
  // drop four rows: 1 of 3 -> retention warning
  assert.equal(lvl(checkLayout(p, T, [at("spiritus-jsta", "front", 0, 4)]), "undermount_low_retention"), "warn");
  // two JSTAs side by side use the full 6 columns; a third doesn't fit
  assert.equal(lvl(checkLayout(p, T, [at("spiritus-jsta", "front", 0, 0), at("spiritus-jsta", "front", 3, 0)]), "overlap"), undefined);
  assert.equal(lvl(checkLayout(p, T, [at("spiritus-jsta", "front", 4, 0)]), "out_of_bounds_x"), "error");
});

test("SORD Velcro sandwich: sandwich pouches fit the edge, MOLLE pouches and hook pouches don't", () => {
  const p = P["sord-chest-rig-front"];
  assert.equal(lvl(checkLayout(p, T, [at("sord-drop-gas-bag", "sandwich", 0, 0)]), "fits"), "ok");
  assert.equal(lvl(checkLayout(p, T, [at("sord-da-30rd-short", "sandwich", 0, 0)]), "needs_sandwich_pouch"), "error");
  assert.equal(lvl(checkLayout(p, T, [at("sord-ted-dump", "front_mid", 0, 0)]), "needs_sandwich_edge"), "error");
});

test("SORD metric dimensions + published columns: D/A shingle is 2 cols, height from 14.5cm", () => {
  const fp = footprint(T["sord-da-30rd-shingle-m4"]);
  assert.deepEqual([fp.w, fp.h, fp.derived], [2, 6, true]); // 14.5cm = 5.7in -> 6 rows (height estimated)
  // 8 SORD shingles across the 16-col mid section fit; a 9th doesn't
  const eight = [...Array(8)].map((_, i) => at("sord-da-30rd-shingle-m4", "front_mid", i * 2, 0));
  assert.equal(lvl(checkLayout(P["sord-chest-rig-front"], T, eight), "overlap"), undefined);
});

test("BFG Triple M4 (6 col, 3 strap rows) fills the MOD placard width", () => {
  const r = checkLayout(P["haley-mod-placard"], T, [at("bfg-ten-speed-m4-triple", "front", 0, 0)]);
  assert.ok(codes(r).includes("fits") || codes(r).includes("overhang_open"));
  assert.equal(r.summary.front.used, 30);
});

test("Esstac Midlength: published 3 strap rows drive the under-mount check", () => {
  const p = P["haley-mod-placard"]; // 5 rows
  assert.ok(!codes(checkLayout(p, T, [at("esstac-kywi-single-midlength", "front", 0, 2)])).includes("undermounted")); // rows 3-5
  assert.equal(lvl(checkLayout(p, T, [at("esstac-kywi-single-midlength", "front", 0, 3)]), "undermounted"), "info"); // 2 of 3
  assert.equal(lvl(checkLayout(p, T, [at("esstac-kywi-single-midlength", "front", 0, 4)]), "undermount_low_retention"), "warn");
});

test("Belt-only pouch refused on PALS", () => {
  assert.equal(lvl(checkLayout(P["haley-mod-placard"], T, [at("esstac-pistol-kywi-double-gap", "front", 0, 0)]), "belt_only"), "error");
});

test("SORD folding knife: 1 strap row on a 6-row body", () => {
  const r = checkLayout(P["sord-chest-rig-back"], T, [at("sord-folding-knife", "rear", 0, 12)]); // rear is 13 rows
  assert.ok(!codes(r).includes("undermount_low_retention")); // its only strap row is engaged
  assert.equal(lvl(r, "overhang_open"), "ok");
});

// ---- pouch-on-pouch ----
const host = (id, pouch, field, col, row, hostId, extra = {}) => ({ id, pouch, field, col, row, host: hostId, ...extra });

test("pouch-on-pouch: SORD knife pouch on the D/A shingle's front MOLLE", () => {
  const p = P["sord-chest-rig-front"];
  const r = checkLayout(p, T, [
    at("sord-da-30rd-shingle-m4", "front_mid", 0, 0, { id: "shingle" }),
    host("knife", "sord-folding-knife", "front", 0, 0, "shingle"),
  ]);
  assert.ok(codes(r).includes("stacked"));
  assert.ok(!codes(r).includes("unknown_field"));
  assert.equal(r.summary._hosts.shingle.front.cells, 6); // 2x3 on the shingle
  // two knives side by side fit; a third overlaps
  const r2 = checkLayout(p, T, [
    at("sord-da-30rd-shingle-m4", "front_mid", 0, 0, { id: "shingle" }),
    host("k1", "sord-folding-knife", "front", 0, 0, "shingle"),
    host("k2", "sord-folding-knife", "front", 1, 0, "shingle"),
    host("k3", "sord-folding-knife", "front", 1, 0, "shingle"),
  ]);
  assert.equal(lvl(r2, "overlap"), "error");
  assert.ok(!r2.checks.some((c) => c.code === "overlap" && c.msg.includes("k1")));
});

test("pouch-on-pouch: bad hosts", () => {
  const p = P["sord-chest-rig-front"];
  assert.equal(lvl(checkLayout(p, T, [host("k", "sord-folding-knife", "front", 0, 0, "nope")]), "bad_host"), "error");
  assert.equal(lvl(checkLayout(p, T, [host("a", "sord-da-30rd-shingle-m4", "front", 0, 0, "b"), host("b", "sord-da-30rd-shingle-m4", "front", 0, 0, "a")]), "bad_host"), "error");
  // host pouch has no MOLLE of its own
  assert.equal(lvl(checkLayout(p, T, [at("sord-da-30rd-short", "front_mid", 0, 0, { id: "short" }), host("k", "sord-folding-knife", "front", 0, 0, "short")]), "unknown_field"), "error");
});

test("pouch-on-pouch: stacking depth, Velcro-held hosts, covered openings, standoff", () => {
  const H = {
    ...T,
    velcroHost: { model: "TEST velcro host", attachment: "velcro_hook", hook_backing_in: { w: 2, h: 2 }, molle_fields: [{ id: "front", face: "front", webbing: "sewn_pals", columns: 2, rows: 3, below: { type: "open" } }] },
    frontOpen: { model: "TEST front-opening admin", footprint: { columns: 3, height_rows: 4, strap_rows: 2 }, opening: "front", dimensions_in: { d: 3 }, molle_fields: [{ id: "front", face: "front", webbing: "sewn_pals", columns: 3, rows: 3, below: { type: "open" } }] },
    chunky: { model: "TEST chunky", footprint: { columns: 2, height_rows: 2, strap_rows: 2 }, dimensions_in: { d: 2 } },
  };
  const r = checkLayout(RIG, H, [
    at("frontOpen", "laser", 0, 0, { id: "admin" }),
    host("c", "chunky", "front", 0, 0, "admin"),
  ]);
  assert.equal(lvl(r, "covers_host_opening"), "warn");
  assert.equal(lvl(r, "standoff"), "warn"); // 3 + 2 = 5in proud
  const r2 = checkLayout(RIG, H, [
    at("velcroHost", "loop_big", 0, 0, { id: "v" }),
    host("c", "chunky", "front", 0, 0, "v"),
  ]);
  assert.equal(lvl(r2, "host_on_velcro"), "warn");
  const r3 = checkLayout(P["sord-chest-rig-front"], T, [
    at("sord-da-30rd-shingle-m4", "front_mid", 0, 0, { id: "s1" }),
    host("s2", "sord-da-30rd-shingle-m4", "front", 0, 0, "s1"),
    host("k", "sord-folding-knife", "front", 0, 0, "s2"),
  ]);
  assert.equal(lvl(r3, "stacked_deep"), "warn");
});

test("column options: Arctic MODSAW Zip mounts on 4 or 3 columns", () => {
  const p = P["haley-mod-placard"];
  assert.equal(lvl(checkLayout(p, T, [at("atg-modsaw-zip", "front", 0, 0)]), "column_option_default"), "info");
  assert.ok(codes(checkLayout(p, T, [at("atg-modsaw-zip", "front", 3, 0, { columns: 3 })])).includes("overhang_open"));
  assert.equal(lvl(checkLayout(p, T, [at("atg-modsaw-zip", "front", 3, 0)]), "out_of_bounds_x"), "error"); // 4 wide at col 4
  assert.equal(lvl(checkLayout(p, T, [at("atg-modsaw-zip", "front", 0, 0, { columns: 5 })]), "bad_column_option"), "error");
});

test("HSP MOD placard: three single mags flush across the 6 columns", () => {
  const pl = [0, 2, 4].map((c) => at("esstac-kywi-single-shorty", "front", c, 0));
  const r = checkLayout(P["haley-mod-placard"], T, pl);
  assert.ok(!codes(r).includes("overlap"));
  assert.equal(r.summary.front.used, 24); // 3 pouches x 2 cols x 4 rows on a 6x5 grid
  assert.equal(r.summary.front.free, 6);  // bottom row left free
});
