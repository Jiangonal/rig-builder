// Lists every gallery photo on each item's product pages, so a straight-on front view can be chosen
// (og:image is often an angled hero shot). Writes a scratch file - nothing goes into the repo.
// Usage: [GALLERY_MAX=60] [EXTRA=pages.json] node scripts/fetch-gallery.mjs <out.json> [--only id1,id2] [--kind pouches|platforms|all]
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const root = new URL("..", import.meta.url);
const db = JSON.parse(readFileSync(new URL("dist/db.json", root)));
const images = JSON.parse(readFileSync(new URL("data/images.json", root)));
const [outPath, ...args] = process.argv.slice(2);
const only = args.includes("--only") ? new Set(args[args.indexOf("--only") + 1].split(",")) : null;
const kind = args.includes("--kind") ? args[args.indexOf("--kind") + 1] : "pouches";
const out = existsSync(outPath) ? JSON.parse(readFileSync(outPath)) : {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lastHit = {};

function pages(item) {
  const byId = Object.fromEntries((db.sources[item.brand] ?? []).map((s) => [s.id, s]));
  const src = (item.src ?? []).map((id) => byId[id]).filter(Boolean)
    .sort((a, b) => (b.type === "manufacturer") - (a.type === "manufacturer")).map((s) => s.url);
  return [...new Set([...src, ...(item.listings ?? []).map((l) => l.url)].filter((u) => /^https?:/.test(u ?? "")))];
}

// Same-product filter: keep images that share the product key of the page's og:image.
function productKey(u) {
  let m;
  if ((m = u.match(/bigcommerce\.com\/s-[^/]+\/(?:images\/stencil\/[^/]+\/)?products\/(\d+)\//))) return "bc:" + m[1];
  if (/\/media\/catalog\/product\//.test(u)) return "magento";
  if ((m = u.match(/cdn\.shopify\.com\/s\/files\/[^?]+\/products\//))) return "shopify";
  if ((m = u.match(/\/assets\/(?:full|thumb|alt_\d+|[a-z_]+)\/([A-Z0-9]+)/i))) return "sord:" + m[1].replace(/_\d+$/, "");
  return new URL(u).host + new URL(u).pathname.replace(/[^/]+$/, "");
}
function bigVersion(u) {
  return u.replace(/\/images\/stencil\/\d+x\d+\//, "/images/stencil/1280x1280/")
    .replace(/\.(\d+)\.(\d+)\.(jpe?g|png|webp)/i, ".1280.1280.$3")
    .replace(/\/media\/catalog\/product\/cache\/[0-9a-f]+\//, "/media/catalog/product/")
    .replace(/\/assets\/(thumb|thumbL|alt_thumb)\//, "/assets/full/");
}
const normKey = (u) => bigVersion(u).replace(/\?.*$/, "").replace(/__\d+\.\d+\.\d+\.\d+/, "").replace(/\.\d+\.\d+\.(jpe?g|png|webp)$/i, "").toLowerCase();

async function gallery(url, og) {
  const host = new URL(url).host;
  const wait = 1500 - (Date.now() - (lastHit[host] ?? 0));
  if (wait > 0) await sleep(wait);
  lastHit[host] = Date.now();
  const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (rig-builder gallery)" }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = (await res.text()).replace(/\\\//g, "/");
  const found = [...html.matchAll(/(?:https?:)?\/\/[^\s"'()<>,\\]+?\.(?:jpe?g|png|webp)(?:\?[^\s"'()<>\\]*)?/gi)].map((m) => (m[0].startsWith("//") ? "https:" + m[0] : m[0]));
  const key = og ? productKey(og) : null;
  const seen = new Set(), list = [];
  for (const u of found) {
    if (/logo|icon|sprite|badge|payment|flag|banner|placeholder|swatch/i.test(u)) continue;
    if (key && productKey(u) !== key) continue;
    const k = normKey(u);
    if (seen.has(k)) continue;
    seen.add(k); list.push(bigVersion(u));
  }
  return list.slice(0, Number(process.env.GALLERY_MAX ?? 12));
}

const pool = kind === "platforms" ? db.platforms : kind === "all" ? [...db.platforms, ...db.pouches] : db.pouches;
for (const it of pool.filter((i) => !only || only.has(i.id))) {
  if (out[it.id]?.length) continue;
  // EXTRA=<json file> maps item id -> extra retailer pages; those are scanned without the same-product CDN filter
  const extra = process.env.EXTRA ? JSON.parse(readFileSync(process.env.EXTRA))[it.id] : null;
  const og = extra ? null : images[it.id]?.url;
  let list = [];
  for (const u of extra ?? pages(it)) {
    try { list = await gallery(u, og); } catch (e) { console.error(`  ${it.id}: ${e.message}`); }
    if (list.length >= 2) break;
  }
  if (og && !list.some((u) => normKey(u) === normKey(og))) list.unshift(images[it.id].full ?? og);
  out[it.id] = list;
  console.log(`${String(list.length).padStart(2)}  ${it.id}`);
  writeFileSync(outPath, JSON.stringify(out, null, 1));
}
