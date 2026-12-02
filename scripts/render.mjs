// Visual test render: draws every scenario in scripts/scenarios.mjs as MOLLE grids with the
// engine's verdicts, and marks each scenario PASS/FAIL against its expectations.
// Usage: node scripts/render.mjs   ->  dist/test-render.html (self-contained, open in a browser)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { scenarios, evaluate } from "./scenarios.mjs";

const db = JSON.parse(readFileSync(new URL("../dist/db.json", import.meta.url)));
const P = Object.fromEntries(db.platforms.map((p) => [p.id, p]));
const POUCH = Object.fromEntries(db.pouches.map((p) => [p.id, p]));

const COL = 36;   // px per PALS column (1.5in)
const IN = 24;    // px per inch (1 standard row)
const PAD = 8;
const LEVEL = {
  ok:      { fill: "#3f9d5a", label: "OK" },
  info:    { fill: "#3d7fc4", label: "Info" },
  warn:    { fill: "#d39a1f", label: "Warn" },
  unknown: { fill: "#8a8f98", label: "Unknown" },
  error:   { fill: "#c8453c", label: "Error" },
};
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const clip = (s, px) => { const n = Math.max(3, Math.floor(px / 6.2)); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

function fieldSvg(field, placed, surfaceLabel) {
  const k = field.webbing === "half_inch" ? 2 : 1;
  const rowH = IN / k;
  if (field.columns == null || field.rows == null) {
    return `<div class="unknown-field"><b>${esc(field.id)}</b> (${esc(field.face)}) — grid not published: ${field.columns ?? "?"} cols × ${field.rows ?? "?"} rows</div>`;
  }
  const W = field.columns * COL, H = field.rows * rowH;
  const overhang = Math.max(0, ...placed.map((p) => p.geometry.row + p.geometry.h - field.rows));
  const totalH = H + overhang * rowH + 26;
  const out = [];
  // PALS rows: webbing strips with column tacks
  for (let r = 0; r < field.rows; r++) {
    const y = r * rowH + rowH * 0.22;
    out.push(`<rect x="0" y="${y}" width="${W}" height="${rowH * 0.56}" fill="#cfc7a8" />`);
    for (let c = 0; c <= field.columns; c++) out.push(`<line x1="${c * COL}" y1="${y}" x2="${c * COL}" y2="${y + rowH * 0.56}" stroke="#8d8466" stroke-width="1.2"/>`);
  }
  out.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="none" stroke="#555" stroke-width="1.5"/>`);
  // Bottom edge type
  const below = field.below?.type ?? "unknown";
  if (below === "blocked") out.push(`<rect x="0" y="${H}" width="${W}" height="6" fill="url(#hatch)"/>`);
  out.push(`<text x="${W + 6}" y="${H + 4}" class="edge">edge: ${esc(below === "field" ? `→ ${field.below.field}` : below)}</text>`);
  // Pouches
  for (const p of placed) {
    const g = p.geometry, lv = LEVEL[p.level];
    const x = g.col * COL, y = g.row * rowH, w = g.w * COL, h = g.h * rowH;
    out.push(`<g class="pouch"><title>${esc(`${p.model} (${p.id}) — ${g.w} col × ${g.h / g.k} in${g.estimated ? " (estimated footprint)" : ""}\nstrap rows engaged ${g.engaged}/${g.strapRows}`)}</title>`);
    out.push(`<rect x="${x + 1.5}" y="${y + 1.5}" width="${w - 3}" height="${h - 3}" rx="4" fill="${lv.fill}" fill-opacity="0.55" stroke="${lv.fill}" stroke-width="2" ${g.estimated ? 'stroke-dasharray="5 3"' : ""}/>`);
    // strap rows: solid = engaged, red dashed = nothing to weave into
    for (let i = 0; i < g.strapRows; i++) {
      const r = g.strapTop + i, sy = r * rowH + rowH / 2;
      const ok = r < field.rows;
      out.push(`<line x1="${x + 5}" y1="${sy}" x2="${x + w - 5}" y2="${sy}" stroke="${ok ? "#1d1d1d" : "#c8453c"}" stroke-width="${ok ? 3 : 2}" ${ok ? "" : 'stroke-dasharray="4 3"'} stroke-linecap="round"/>`);
    }
    out.push(`<text x="${x + 5}" y="${y + 13}" class="plabel">${esc(clip(p.id, w - 8))}</text>`);
    if (h > 30) out.push(`<text x="${x + 5}" y="${y + 25}" class="pmodel">${esc(clip(p.model, w - 8))}</text>`);
    out.push(`</g>`);
  }
  const svg = `<svg width="${W + 120}" height="${totalH}" viewBox="-1 -1 ${W + 121} ${totalH}">
    <defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="3" height="6" fill="#c8453c"/></pattern></defs>
    ${out.join("\n")}</svg>`;
  const meta = `${field.columns} × ${field.rows} ${k === 2 ? "half-inch rows" : "rows"} · ${esc(field.webbing ?? "unspecified")}${field.confidence && field.confidence !== "confirmed" ? ` · <span class="flag">${esc(field.confidence)}</span>` : ""}`;
  return `<div class="field"><div class="fhead"><b>${esc(field.id)}</b> <span class="muted">(${esc(field.face)}) ${meta}</span></div>${svg}</div>`;
}

function loopHtml(loop, placed) {
  const size = loop.width_in != null && loop.height_in != null ? `${loop.width_in}×${loop.height_in}in` : "size unpublished";
  const chips = placed.map((p) => `<span class="chip" style="border-color:${LEVEL[p.level].fill}"><i style="background:${LEVEL[p.level].fill}"></i>${esc(p.id)} · ${esc(p.model)}</span>`).join(" ");
  return `<div class="field"><div class="fhead"><b>${esc(loop.id)}</b> <span class="muted">(${esc(loop.face)}) ${loop.kind === "velcro_sandwich" ? "Velcro sandwich" : "loop field"} · ${size}</span></div><div class="loop">${chips || '<span class="muted">empty</span>'}</div></div>`;
}

function scenarioHtml(sc, idx) {
  const { r, fails } = evaluate(sc, P, POUCH);
  const pass = fails.length === 0;
  const platform = P[sc.platform];
  if (!r) return `<section class="card fail"><h2>${esc(sc.name)}</h2><p>${esc(fails.join("; "))}</p></section>`;
  const surfaces = r.layout.surfaces;
  const used = new Set(sc.placements.map((p) => `${p.host ?? "platform"}::${p.field}`));
  const blocks = [];
  for (const s of surfaces) {
    const fields = s.fields.filter((f) => used.has(`${s.key}::${f.id}`) || s.fields.some((o) => used.has(`${s.key}::${o.id}`) && o.below?.field === f.id));
    const loops = s.loops.filter((l) => used.has(`${s.key}::${l.id}`));
    if (!fields.length && !loops.length) continue;
    const title = s.depth === 0 ? `Platform: ${esc(s.label)}` : `Mounted on pouch: ${esc(s.label)} <span class="muted">(placement “${esc(s.key)}”)</span>`;
    const parts = fields.map((f) => fieldSvg(f, r.layout.placements.filter((p) => p.geometry?.surface === s.key && p.geometry.field === f.id), s.label));
    parts.push(...loops.map((l) => loopHtml(l, r.layout.placements.filter((p) => (p.host ?? "platform") === s.key && p.field === l.id))));
    blocks.push(`<div class="surface"><h3>${title}</h3><div class="fields">${parts.join("")}</div></div>`);
  }
  const offGrid = r.layout.placements.filter((p) => !p.geometry && !surfaces.some((s) => s.loops.some((l) => l.id === p.field && (p.host ?? "platform") === s.key)));
  if (offGrid.length)
    blocks.push(`<div class="surface"><h3>Not placed on a grid</h3><div class="loop">${offGrid.map((p) => `<span class="chip" style="border-color:${LEVEL[p.level].fill}"><i style="background:${LEVEL[p.level].fill}"></i>${esc(p.id)} · ${esc(p.model)} → ${esc(p.field)}</span>`).join(" ")}</div></div>`);

  const order = ["error", "warn", "unknown", "info", "ok"];
  const rows = [...r.checks].sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level))
    .map((c) => `<tr><td><span class="badge" style="background:${LEVEL[c.level].fill}">${LEVEL[c.level].label}</span></td><td class="code">${esc(c.code)}</td><td>${esc(c.placement?.id ?? "")}</td><td>${esc(c.msg)}</td></tr>`).join("");
  const opts = [sc.size && `size ${sc.size}`, sc.overrides && `grid entered: ${JSON.stringify(sc.overrides)}`, sc.pouchOverrides && `footprint entered: ${JSON.stringify(sc.pouchOverrides)}`].filter(Boolean).join(" · ");
  return `<section class="card ${pass ? "pass" : "fail"}" id="s${idx}">
    <header><span class="result ${pass ? "pass" : "fail"}">${pass ? "PASS" : "FAIL"}</span>
      <h2>${idx + 1}. ${esc(sc.name)}</h2>
      <span class="overall" style="background:${LEVEL[r.level].fill}">overall: ${LEVEL[r.level].label}</span></header>
    ${sc.note ? `<p class="note">${esc(sc.note)}</p>` : ""}
    <p class="muted">${esc(platform.brand)} ${esc(platform.model)}${opts ? ` · ${esc(opts)}` : ""}</p>
    ${pass ? "" : `<p class="fails">Expectation failures: ${esc(fails.join("; "))}</p>`}
    ${blocks.join("")}
    <details ${pass ? "" : "open"}><summary>${r.checks.length} checks</summary><table>${rows}</table></details>
  </section>`;
}

// Optional: --only 7-15 (1-based) and --out <file> for partial renders
const argv = process.argv.slice(2);
const onlyArg = argv[argv.indexOf("--only") + 1];
const [lo, hi] = argv.includes("--only") ? onlyArg.split("-").map(Number) : [1, scenarios.length];
const cards = scenarios.map((sc, i) => (i + 1 >= lo && i + 1 <= (hi || lo) ? scenarioHtml(sc, i) : "")).filter(Boolean);
const passed = scenarios.filter((sc) => evaluate(sc, P, POUCH).fails.length === 0).length;
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Rig Builder — layout test render</title>
<style>
  :root { color-scheme: light; --ink:#1f2328; --muted:#667085; --line:#e3e5e8; }
  body { font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--ink); background:#f6f7f8; margin:0; padding:24px; }
  h1 { font-size: 22px; margin: 0 0 4px; } h2 { font-size: 16px; margin: 0; flex: 1; } h3 { font-size: 13px; margin: 14px 0 6px; color:#344; }
  .top { max-width: 1100px; margin: 0 auto 18px; } .muted { color: var(--muted); } .note { margin: 6px 0 2px; }
  .legend span { display:inline-flex; align-items:center; gap:6px; margin-right:14px; } .legend i, .chip i { width:12px; height:12px; border-radius:3px; display:inline-block; }
  .card { max-width: 1100px; margin: 0 auto 16px; background:#fff; border:1px solid var(--line); border-left:5px solid #3f9d5a; border-radius:8px; padding:14px 18px; }
  .card.fail { border-left-color:#c8453c; }
  header { display:flex; align-items:center; gap:10px; }
  .result { font-weight:700; font-size:12px; padding:3px 8px; border-radius:4px; color:#fff; } .result.pass { background:#3f9d5a; } .result.fail { background:#c8453c; }
  .overall, .badge { color:#fff; font-size:11px; font-weight:600; padding:2px 7px; border-radius:4px; white-space:nowrap; }
  .fails { color:#c8453c; font-weight:600; }
  .fields { display:flex; flex-wrap:wrap; gap:18px; align-items:flex-start; }
  .fhead { font-size:12px; margin-bottom:4px; } .flag { color:#b7791f; font-weight:600; }
  .unknown-field { font-size:12px; padding:10px; border:1px dashed #aaa; border-radius:6px; color:#555; }
  .loop { min-height: 30px; padding:8px; border:2px dashed #9aa; border-radius:6px; background:#f1f4f6; display:flex; flex-wrap:wrap; gap:6px; }
  .chip { display:inline-flex; align-items:center; gap:6px; border:2px solid; border-radius:14px; padding:2px 10px 2px 6px; font-size:12px; background:#fff; }
  svg text.plabel, svg text.pmodel { paint-order: stroke; stroke: #fff; stroke-width: 3px; stroke-linejoin: round; }
  svg text.plabel { font: 600 11px system-ui, sans-serif; fill:#111; } svg text.pmodel { font: 10px system-ui, sans-serif; fill:#222; } svg text.edge { font: 10px system-ui, sans-serif; fill:#667085; }
  table { border-collapse: collapse; width:100%; margin-top:6px; font-size:12px; } td { border-top:1px solid var(--line); padding:4px 6px; vertical-align:top; } td.code { font-family: ui-monospace, Consolas, monospace; color:#445; white-space:nowrap; }
  summary { cursor:pointer; color:#445; margin-top:8px; }
</style></head><body>
<div class="top">
  <h1>Rig Builder — layout test render</h1>
  <p class="muted">${passed}/${scenarios.length} scenarios match their expectations · DB built ${esc(db.built)} · same scenarios as <code>node --test scripts/test-molle.mjs</code></p>
  <p class="legend">${Object.values(LEVEL).map((l) => `<span><i style="background:${l.fill}"></i>${l.label}</span>`).join("")}
    <span><svg width="34" height="10"><line x1="2" y1="5" x2="32" y2="5" stroke="#1d1d1d" stroke-width="3"/></svg>strap row engaged</span>
    <span><svg width="34" height="10"><line x1="2" y1="5" x2="32" y2="5" stroke="#c8453c" stroke-width="2" stroke-dasharray="4 3"/></svg>strap row with nothing to weave into</span>
    <span><svg width="22" height="14"><rect x="1" y="1" width="20" height="12" rx="3" fill="none" stroke="#555" stroke-dasharray="4 2"/></svg>estimated / user-entered footprint</span></p>
</div>
${cards.join("\n")}
</body></html>`;

mkdirSync(new URL("../dist/", import.meta.url), { recursive: true });
const outPath = argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : new URL("../dist/test-render.html", import.meta.url);
writeFileSync(outPath, html);
console.log(`Wrote ${outPath} - ${passed}/${scenarios.length} scenarios pass`);
