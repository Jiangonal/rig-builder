// Validates data/brands/*.json against taxonomy + retailers, then bundles dist/db.json.
// Usage: node scripts/build.mjs            (validate + build)
//        node scripts/build.mjs --check    (validate only)
// No dependencies.
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => JSON.parse(readFileSync(join(root, p), "utf8"));
const tax = read("data/taxonomy.json");
const { retailers } = read("data/retailers.json");
const retailerIds = new Set(retailers.map((r) => r.id));
const brandFiles = readdirSync(join(root, "data/brands")).filter((f) => f.endsWith(".json"));

const errors = [], warnings = [], info = [];
const verbose = process.argv.includes("--verbose");
const platforms = [], inserts = [], pouches = [];

for (const f of brandFiles) {
  const b = read(`data/brands/${f}`);
  const srcIds = new Set((b.sources ?? []).map((s) => s.id));
  for (const s of b.sources ?? []) if (!(s.type in tax.source_types)) errors.push(`${f}: source ${s.id} has unknown type "${s.type}"`);
  for (const r of b.records ?? []) platforms.push({ ...r, brand: b.brand, as_of: b.as_of, _file: f, _sources: b.sources });
  for (const r of b.inserts ?? []) inserts.push({ ...r, brand: b.brand, as_of: b.as_of, _file: f, _sources: b.sources });
  for (const r of b.pouches ?? []) pouches.push({ ...r, brand: b.brand, as_of: b.as_of, _file: f, _sources: b.sources });
}

const all = [...platforms, ...inserts, ...pouches];
const ids = new Map();
for (const r of all) {
  if (ids.has(r.id)) errors.push(`duplicate id "${r.id}" in ${r._file} and ${ids.get(r.id)}`);
  ids.set(r.id, r._file);
}

const has = (set, v) => v == null || (Array.isArray(set) ? set.includes(v) : Object.hasOwn(set, v));

for (const r of all) {
  const at = `${r._file} › ${r.id}`;
  const err = (m) => errors.push(`${at}: ${m}`);
  const warn = (m) => warnings.push(`${at}: ${m}`);
  const srcIds = new Set(r._sources.map((s) => s.id));

  if (!r.model) err("missing model");
  if (!has(tax.categories, r.category)) err(`unknown category "${r.category}"`);
  if (!/^[a-z0-9-]+$/.test(r.id)) err("id must be kebab-case");

  (function walk(o, path) {
    if (Array.isArray(o)) return o.forEach((v, i) => walk(v, `${path}[${i}]`));
    if (!o || typeof o !== "object") return;
    for (const s of o.src ?? []) if (!srcIds.has(s)) err(`${path}: src "${s}" not declared in sources`);
    if (o.confidence && !has(tax.confidence, o.confidence)) err(`${path}: unknown confidence "${o.confidence}"`);
    if (o.confidence === "needs_verification") warn(`NEEDS VERIFICATION ${path}${o.note ? ` — ${o.note}` : ""}`);
    if ("interface" in o && !has(tax.interfaces, o.interface)) err(`${path}: unknown interface "${o.interface}"`);
    if ("mag_format" in o && !has(tax.mag_formats, o.mag_format)) err(`${path}: unknown mag_format "${o.mag_format}"`);
    if ("arrangement" in o && !has(tax.mag_arrangements, o.arrangement)) err(`${path}: unknown arrangement "${o.arrangement}"`);
    if ("face" in o && !tax.attachment_faces.includes(o.face)) err(`${path}: unknown face "${o.face}"`);
    if ("webbing" in o && !has(tax.molle_webbing_types, o.webbing)) err(`${path}: unknown webbing "${o.webbing}"`);
    for (const i of o.insert_interfaces ?? []) if (!has(tax.insert_interfaces, i)) err(`${path}: unknown insert interface "${i}"`);
    for (const i of o.fits_interfaces ?? []) if (!has(tax.insert_interfaces, i)) err(`${path}: unknown insert interface "${i}"`);
    for (const [k, v] of Object.entries(o)) if (!k.startsWith("_") && k !== "src") walk(v, `${path}.${k}`);
  })(r, "");

  if (r.category === "pouch") {
    if (!has(tax.pouch_attachments, r.attachment)) err(`unknown pouch attachment "${r.attachment}"`);
    if (!tax.pouch_types.includes(r.pouch_type)) err(`unknown pouch_type "${r.pouch_type}"`);
    if (!["velcro_hook", "velcro_sandwich", "belt_only"].includes(r.attachment) && r.footprint?.columns == null && !r.footprint?.columns_options && r.dimensions_in?.w == null && r.dimensions_cm?.w == null)
      warn("[no-footprint] no published PALS footprint or dimensions - user must enter one to place it");
  }
  const fieldIds = new Set((r.molle_fields ?? []).map((f) => f.id));
  for (const f of r.molle_fields ?? []) {
    if (!f.below) continue;
    if (!has(tax.field_below_types, f.below.type)) err(`molle ${f.id}: unknown below.type "${f.below.type}"`);
    if (f.below.type === "field" && !fieldIds.has(f.below.field)) err(`molle ${f.id}: below.field "${f.below.field}" not on this platform`);
  }

  for (const c of r.compatible ?? []) {
    if (!has(tax.relations, c.relation)) err(`compatible: unknown relation "${c.relation}"`);
    if (c.ref && !ids.has(c.ref)) warn(`[dangling-ref] compatible ref "${c.ref}" not in DB`);
    if (!c.ref && !c.name) err("compatible entry needs ref or name");
  }
  for (const l of r.listings ?? []) {
    if (!retailerIds.has(l.retailer)) err(`listing: unknown retailer "${l.retailer}"`);
    if (!l.url) err(`listing ${l.retailer}: missing url`);
  }
  // Scope is US + Canada. A maker's own US/CA store counts; AU-only (e.g. SORD Australia) doesn't.
  const usca = (r.listings ?? []).filter((l) => ["US", "CA"].includes(retailers.find((x) => x.id === l.retailer)?.country));
  if (!usca.length) warn("[no-usca-listing] no US/CA listing (direct or retailer)");
  else if (!usca.some((l) => !l.retailer.endsWith("_direct"))) info.push(`${at}: [direct-only] sold direct only in US/CA`);
}

// Summary
const byCat = {};
for (const p of platforms) byCat[p.category] = (byCat[p.category] ?? 0) + 1;
console.log(`${platforms.length} platforms, ${inserts.length} insert families, ${pouches.length} pouches from ${brandFiles.length} brand files`);
console.log("  by category:", Object.entries(byCat).map(([k, v]) => `${k} ${v}`).join(", "));
const verify = warnings.filter((w) => w.includes("NEEDS VERIFICATION"));
const other = warnings.filter((w) => !w.includes("NEEDS VERIFICATION"));
if (verify.length) { console.log(`\nNeeds verification (${verify.length}):`); verify.forEach((w) => console.log("  ! " + w)); }
// Group the rest by [tag] so the summary stays readable; --verbose lists every line.
const groups = {};
for (const w of [...other, ...info]) {
  const tag = w.match(/\[([a-z-]+)\]/)?.[1] ?? "other";
  (groups[tag] ??= []).push(w.replace(/ ?\[[a-z-]+\]/, ""));
}
const isInfo = (t) => t === "direct-only";
for (const [tag, list] of Object.entries(groups)) {
  console.log(`\n${isInfo(tag) ? "Info" : "Warnings"} [${tag}] (${list.length})${verbose ? ":" : ` - e.g. ${list[0].split(":")[0]}`}`);
  if (verbose) list.forEach((w) => console.log("  - " + w));
}
if (!verbose && other.length) console.log("\n(run with --verbose to list every warning)");
if (errors.length) { console.log(`\nERRORS (${errors.length}):`); errors.forEach((e) => console.log("  x " + e)); process.exit(1); }

if (!process.argv.includes("--check")) {
  const strip = ({ _file, _sources, _srcIds, ...r }) => r;
  const sourcesByBrand = Object.fromEntries(brandFiles.map((f) => { const b = read(`data/brands/${f}`); return [b.brand, b.sources]; }));
  mkdirSync(join(root, "dist"), { recursive: true });
  writeFileSync(join(root, "dist/db.json"), JSON.stringify({
    built: new Date().toISOString(), taxonomy: tax, retailers, sources: sourcesByBrand,
    platforms: platforms.map(strip), inserts: inserts.map(strip), pouches: pouches.map(strip),
    images: existsSync(join(root, "data/images.json")) ? read("data/images.json") : {},
  }, null, 1));
  console.log("\nWrote dist/db.json");
}
