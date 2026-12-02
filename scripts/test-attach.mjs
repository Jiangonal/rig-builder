// Tests for src/engine/attach.js (placard/flap -> host, insert -> pocket). Run: npm test
// Real records from dist/db.json, plus TEST fixtures for edge cases.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkMount, checkInsert, mountCandidates, insertCandidates, insertPockets } from "../src/engine/attach.js";

const db = JSON.parse(readFileSync(new URL("../dist/db.json", import.meta.url)));
const P = Object.fromEntries(db.platforms.map((p) => [p.id, p]));
const I = Object.fromEntries(db.inserts.map((i) => [i.id, i]));
const codes = (r) => r.checks.map((c) => c.code);

test("maker-stated mount wins: Crye M4 flap on JPC 2.0", () => {
  const r = checkMount(P["crye-avs-flap-m4"], P["crye-jpc-2-0"]);
  assert.equal(r.verdict, "stated");
  assert.equal(r.level, "ok");
});

test("cross-brand by interface: Spiritus Mk6 on Ferro FCPC V6 (G-hooks)", () => {
  const r = checkMount(P["spiritus-micro-fight-chassis-mk6"], P["ferro-fcpc-v6-base"]);
  assert.equal(r.verdict, "matched");
  assert.ok(r.checks.some((c) => c.code === "iface_match" && /g hook/.test(c.msg)));
});

test("unspecified buckle size stays unknown, never 'fits'", () => {
  const r = checkMount(P["spiritus-micro-fight-chassis-mk6"], P["shaw-arc-carrier-v2"]);
  assert.ok(r.checks.some((c) => c.code === "iface_partial" && c.level === "unknown"));
  assert.notEqual(r.level, "ok");
});

test("ITW QASM counts only when the host says it is for placards/rigs", () => {
  const slick = checkMount(P["haley-d3crx"], P["ferro-slickster"]);          // note: "...most chest rigs via ITW QASM"
  assert.ok(slick.checks.some((c) => c.code === "iface_partial" && c.level === "info"));
  const tcr = checkMount(P["haley-thorax-molle-placard"], P["atg-tcr-harness"]); // QASM holes for height / backpack
  assert.ok(tcr.checks.some((c) => c.code === "iface_partial" && c.level === "unknown"));
});

test("no common interface -> no", () => {
  const placard = { id: "t-plac", brand: "TEST", model: "buckle-only placard", category: "placard", mounting: { connectors: [{ interface: "buckle_1in" }] } };
  const host = { id: "t-host", brand: "TEST", model: "tubes-only carrier", category: "plate_carrier", accepts: [{ interface: "firstspear_tubes" }] };
  const r = checkMount(placard, host);
  assert.equal(r.verdict, "no");
  assert.ok(codes(r).includes("no_common"));
});

test("hook backing on a loop panel with no matching hardware -> can't tell + warn (ARC V4 on JPC 2.0)", () => {
  const r = checkMount(P["shaw-arc-placard-v4"], P["crye-jpc-2-0"]);
  assert.equal(r.verdict, "unknown");
  assert.ok(codes(r).includes("hook_only"));
});

test("missing data -> unknown, not no", () => {
  const r = checkMount(P["spiritus-micro-fight-chassis-mk5"], P["ferro-fcpc-v6-base"]);
  assert.equal(r.verdict, "unknown");
  assert.ok(codes(r).includes("no_item_data"));
});

test("hook backing wider than the loop field warns", () => {
  const flap = { id: "t-flap", brand: "TEST", model: "wide flap", category: "flap", mounting: { hook_backing: { width_in: 12, height_in: 6 } } };
  const host = { id: "t-h", brand: "TEST", model: "loop carrier", category: "plate_carrier", accepts: [{ interface: "loop_field" }], loop_fields: [{ id: "l", width_in: 9, height_in: 5 }] };
  const r = checkMount(flap, host);
  assert.equal(r.verdict, "matched");
  assert.equal(r.level, "warn");
});

test("mountCandidates ranks stated first and never offers non-hosts", () => {
  const list = mountCandidates(P["crye-avs-flap-m4"], db.platforms);
  assert.equal(list[0].verdict, "stated");
  assert.ok(list.every((r) => r.host.category !== "placard"));
});

// ---------------------------------------------------------------- inserts
test("D3CR triple in the D3CRM pocket: stated and within 3x rating", () => {
  const r = checkInsert(I["haley-d3cr-inserts"], "556-triple", P["haley-d3crm"], "placard_insert_pouch");
  assert.equal(r.verdict, "stated");
  assert.equal(r.level, "ok");
  assert.ok(codes(r).includes("mag_ok"));
});

test("Shaw RAM in the D3CRM: maker says no (one message, both sources)", () => {
  const r = checkInsert(I["shaw-ram-elastic-inserts"], "triple-556", P["haley-d3crm"], "placard_insert_pouch");
  assert.equal(r.verdict, "no");
  assert.equal(r.checks.filter((c) => c.code === "stated_no").length, 1);
});

test("Shaw RAM quad in the Mk6 is refused (stated no)", () => {
  assert.equal(checkInsert(I["shaw-ram-elastic-inserts"], "quad-556", P["spiritus-micro-fight-chassis-mk6"], "main_cell").verdict, "no");
});

test("cross-brand loop insert: Spiritus 5.56 (9in) in the D3CRM 9in pocket is tight", () => {
  const r = checkInsert(I["spiritus-mag-inserts"], "rifle-556", P["haley-d3crm"], "placard_insert_pouch");
  assert.ok(codes(r).includes("tight"));
  assert.equal(r.level, "warn");
});

test("quad insert in a pocket rated for 3 -> too many", () => {
  const r = checkInsert(I["shaw-ram-elastic-inserts"], "quad-556", P["haley-mod-placard"], "front");
  assert.ok(codes(r).includes("too_many"));
  assert.equal(r.verdict, "no");
});

test("'Mk5 / Mk6 only' variant: fine in the Mk6, warns elsewhere", () => {
  const mk6 = checkInsert(I["spiritus-mag-inserts"], "rifle-mrad-multical", P["spiritus-micro-fight-chassis-mk6"], "main_cell");
  assert.ok(!codes(mk6).includes("variant_note"));
  const shaw = checkInsert(I["spiritus-mag-inserts"], "rifle-mrad-multical", P["shaw-arc-placard-v4"], "main_pocket");
  assert.ok(codes(shaw).includes("variant_note"));
});

test("fixed sewn pouches take no inserts", () => {
  const r = checkInsert(I["haley-d3cr-inserts"], "556-single", P["crye-avs-flap-m4"], "mag_pouches");
  assert.equal(r.verdict, "no");
  assert.ok(codes(r).includes("fixed"));
});

test("insertPockets / insertCandidates", () => {
  assert.deepEqual(insertPockets(P["crye-avs-flap-m4"]), []);
  const list = insertCandidates(P["shaw-arc-placard-v4"], "main_pocket", db.inserts);
  assert.equal(list[0].verdict, "stated");
  assert.equal(list.at(-1).verdict === "no" || list.at(-1).verdict === "unknown", true);
});
