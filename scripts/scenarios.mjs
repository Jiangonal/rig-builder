// Real-gear layout scenarios. Used by BOTH the test suite (scripts/test-molle.mjs asserts `expect`)
// and the visual render (scripts/render.mjs draws them), so what you see is what is tested.
//
// expect: { level?, codes?: [...] must appear, notCodes?: [...] must not appear,
//           levels?: { code: level }, used?: { fieldId: cells } }

import { checkLayout } from "../src/engine/molle.js";

/** Run a scenario against the DB and compare with its expectations. */
export function evaluate(sc, platforms, pouches) {
  const platform = platforms[sc.platform];
  if (!platform) return { r: null, fails: [`platform "${sc.platform}" not in DB`] };
  const r = checkLayout(platform, pouches, sc.placements, { size: sc.size, overrides: sc.overrides, pouchOverrides: sc.pouchOverrides });
  const has = (c) => r.checks.some((x) => x.code === c);
  const lvl = (c) => r.checks.find((x) => x.code === c)?.level;
  const e = sc.expect ?? {};
  const fails = [];
  if (e.level && r.level !== e.level) fails.push(`overall level is ${r.level}, expected ${e.level}`);
  for (const c of e.codes ?? []) if (!has(c)) fails.push(`missing check ${c}`);
  for (const c of e.notCodes ?? []) if (has(c)) fails.push(`unexpected check ${c}`);
  for (const [c, l] of Object.entries(e.levels ?? {})) if (lvl(c) !== l) fails.push(`${c} is ${lvl(c) ?? "absent"}, expected ${l}`);
  for (const [f, n] of Object.entries(e.used ?? {})) if (r.summary[f]?.used !== n) fails.push(`${f} uses ${r.summary[f]?.used} cells, expected ${n}`);
  return { r, fails };
}

const at = (id, pouch, field, col, row, extra = {}) => ({ id, pouch, field, col, row, ...extra });

export const scenarios = [
  {
    name: "JSTA flush on HSP MOD Placard",
    note: "Spiritus publishes Molle Columns 3 / Rows 5; 3 strap rows. MOD front is 6x5.",
    platform: "haley-mod-placard",
    placements: [at("jsta", "spiritus-jsta", "front", 0, 0)],
    expect: { codes: ["fits"], notCodes: ["footprint_derived", "undermounted"], used: { front: 15 } },
  },
  {
    name: "JSTA under-mounted 3 rows",
    note: "2 of 3 strap rows still engaged - allowed, flagged as info.",
    platform: "haley-mod-placard",
    placements: [at("jsta", "spiritus-jsta", "front", 0, 3)],
    expect: { levels: { undermounted: "info", overhang_open: "info" } },
  },
  {
    name: "JSTA under-mounted 4 rows",
    note: "Only 1 of 3 strap rows engaged - retention warning.",
    platform: "haley-mod-placard",
    placements: [at("jsta", "spiritus-jsta", "front", 0, 4)],
    expect: { level: "warn", levels: { undermount_low_retention: "warn" } },
  },
  {
    name: "Two JSTAs overlap",
    platform: "haley-mod-placard",
    placements: [at("a", "spiritus-jsta", "front", 0, 0), at("b", "spiritus-jsta", "front", 2, 0)],
    expect: { level: "error", levels: { overlap: "error" } },
  },
  {
    name: "3x Esstac KYWI Shorty across MOD Placard",
    note: "Esstac gives inches only (3.25 x 3.5) - footprint estimated as 2 col x 4 rows.",
    platform: "haley-mod-placard",
    placements: [0, 2, 4].map((c, i) => at(`kywi${i + 1}`, "esstac-kywi-single-shorty", "front", c, 0)),
    expect: { codes: ["footprint_derived"], notCodes: ["overlap"], used: { front: 24 } },
  },
  {
    name: "BFG Ten-Speed Triple M4 fills MOD Placard",
    note: "BFG: '3 x 6 MOLLE field required' -> 6 columns, 3 strap rows; 6in tall body.",
    platform: "haley-mod-placard",
    placements: [at("triple", "bfg-ten-speed-m4-triple", "front", 0, 0)],
    expect: { notCodes: ["overlap", "out_of_bounds_x"], used: { front: 30 } },
  },
  {
    name: "BFG Single M4 with a user-entered footprint",
    note: "BFG publishes no footprint for the single - user enters 1 col x 4 rows.",
    platform: "haley-thorax-molle-placard",
    pouchOverrides: { "bfg-ten-speed-m4-single": { columns: 1, height_rows: 4, strap_rows: 2 } },
    placements: [at("m4a", "bfg-ten-speed-m4-single", "front", 0, 0), at("m4b", "bfg-ten-speed-m4-single", "front", 1, 0)],
    expect: { codes: ["pouch_user_override"], notCodes: ["pouch_footprint_unknown"] },
  },
  {
    name: "Arctic MODSAW Zip: 4 vs 3 columns",
    note: "Maker: '4 or 3 columns of Molle/PALS mountable'.",
    platform: "haley-mod-placard",
    placements: [at("modsaw", "atg-modsaw-zip", "front", 3, 0, { columns: 3 })],
    expect: { notCodes: ["out_of_bounds_x"], codes: ["overhang_open"] },
  },
  {
    name: "Belt-only pouch on PALS",
    platform: "haley-mod-placard",
    placements: [at("gap", "esstac-pistol-kywi-double-gap", "front", 0, 0)],
    expect: { level: "error", levels: { belt_only: "error" } },
  },
  {
    name: "SORD Chest Rig Front: 8 shingles + Commander Panel up top",
    note: "Commander Panel (6 col, ~7 rows) on the 6x3 top section overhangs onto the mid section; the gap isn't published.",
    platform: "sord-chest-rig-front",
    placements: [
      ...[...Array(8)].map((_, i) => at(`sh${i + 1}`, "sord-da-30rd-shingle-m4", "front_mid", i * 2, 0)),
      at("cmdr", "sord-commander-panel-large", "front_top", 0, 0),
    ],
    expect: { notCodes: ["overlap"], levels: { overhang_gap_unknown: "warn" } },
  },
  {
    name: "Pouch-on-pouch: knife pouches on a SORD shingle",
    note: "The D/A Shingle has its own 2x3 MOLLE. Two knives fit; a third overlaps.",
    platform: "sord-chest-rig-front",
    placements: [
      at("shingle", "sord-da-30rd-shingle-m4", "front_mid", 0, 0),
      at("k1", "sord-folding-knife", "front", 0, 0, { host: "shingle" }),
      at("k2", "sord-folding-knife", "front", 1, 0, { host: "shingle" }),
      at("k3", "sord-folding-knife", "front", 1, 0, { host: "shingle" }),
    ],
    expect: { level: "error", codes: ["stacked"], levels: { overlap: "error" } },
  },
  {
    name: "SORD Velcro sandwich",
    note: "Drop Gas Bag clamps into the sandwich; the TED dump can't go on PALS.",
    platform: "sord-chest-rig-front",
    placements: [at("dgb", "sord-drop-gas-bag", "sandwich", 0, 0), at("ted", "sord-ted-dump", "front_mid", 0, 0)],
    expect: { level: "error", levels: { needs_sandwich_edge: "error" } },
  },
  {
    name: "SORD SCS front, size M, rows entered by user",
    note: "SORD publishes columns per size (M = 16) but not rows - user enters 4.",
    platform: "sord-scs-chest-rig-front",
    size: "Medium",
    overrides: { front: { rows: 4 } },
    placements: [at("s1", "sord-da-30rd-shingle-m4", "front", 0, 0), at("s2", "sord-da-30rd-shingle-m4", "front", 15, 0)],
    expect: { level: "error", codes: ["field_user_override"], levels: { out_of_bounds_x: "error" } },
  },
  {
    name: "Deep GP pouch sitting on a JSTA's opening",
    note: "Spiritus Small GP (3in deep) directly above a top-opening JSTA on the SORD SCS back.",
    platform: "sord-scs-chest-rig-back",
    placements: [at("gp", "spiritus-small-gp", "rear", 0, 0), at("jsta", "spiritus-jsta", "rear", 0, 5)],
    expect: { level: "warn", levels: { blocks_access: "warn" } },
  },
  {
    name: "Arctic MOD Belt (L) with user-entered rows",
    note: "MOD Belt L = 22 columns (published); 2in tall belt, rows entered as 2. Medium GP hangs below.",
    platform: "atg-mod-belt-static",
    size: "Large",
    overrides: { outer: { rows: 2 } },
    placements: [at("mgp", "spiritus-medium-gp-mk3", "outer", 0, 0), at("spud", "spiritus-spud", "outer", 5, 0)],
    expect: { codes: ["overhang_open"], notCodes: ["overlap", "size_required"] },
  },
];
