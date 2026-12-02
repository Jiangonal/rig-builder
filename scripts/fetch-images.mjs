// Finds a product photo URL for every platform / pouch / insert and records it in data/images.json.
// We store the URL + the page it came from (hotlinked, never copied into the repo).
// Existing entries (and their grid calibrations) are kept; only missing `url`s are looked up.
// Usage: node scripts/fetch-images.mjs [--only id1,id2] [--refresh]
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const root = new URL("..", import.meta.url);
const db = JSON.parse(readFileSync(new URL("dist/db.json", root)));
const file = new URL("data/images.json", root);
const out = existsSync(file) ? JSON.parse(readFileSync(file)) : {};
const args = process.argv.slice(2);
const only = args.includes("--only") ? new Set(args[args.indexOf("--only") + 1].split(",")) : null;
const refresh = args.includes("--refresh");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lastHit = {};

function candidates(item) {
  const srcs = db.sources[item.brand] ?? [];
  const byId = Object.fromEntries(srcs.map((s) => [s.id, s]));
  const fromSrc = (item.src ?? []).map((id) => byId[id]).filter(Boolean)
    .sort((a, b) => (a.type === "manufacturer" ? -1 : 0) - (b.type === "manufacturer" ? -1 : 0)).map((s) => s.url);
  const fromListings = (item.listings ?? []).map((l) => l.url);
  return [...new Set([...fromSrc, ...fromListings].filter((u) => /^https?:/.test(u ?? "")))];
}

const pick = (html, re) => { const m = html.match(re); return m ? m[1].replace(/&amp;/g, "&") : null; };
async function ogImage(url) {
  const host = new URL(url).host;
  const wait = 1500 - (Date.now() - (lastHit[host] ?? 0));
  if (wait > 0) await sleep(wait);
  lastHit[host] = Date.now();
  const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (rig-builder image finder)", accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  let img = pick(html, /<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)["']/i)
    ?? pick(html, /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i)
    ?? pick(html, /<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i);
  if (!img) return null;
  if (img.startsWith("//")) img = "https:" + img;
  return new URL(img, url).href;
}

const items = [...db.platforms, ...db.pouches, ...db.inserts].filter((i) => !only || only.has(i.id));
let found = 0, missing = [];
for (const it of items) {
  if (out[it.id]?.url && !refresh) continue;
  let got = null;
  for (const url of candidates(it)) {
    try { const img = await ogImage(url); if (img) { got = { url: img, page: url }; break; } }
    catch (e) { console.error(`  ${it.id}: ${url} -> ${e.message}`); }
  }
  if (got) { out[it.id] = { ...(out[it.id] ?? {}), ...got }; found++; console.log(`ok  ${it.id}`); }
  else { missing.push(it.id); console.log(`--  ${it.id}`); }
  writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
}
console.log(`\n${found} found, ${missing.length} missing${missing.length ? ": " + missing.join(", ") : ""}`);
