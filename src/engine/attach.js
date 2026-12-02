// Attachment + insert engine. Pure ES module: runs in the browser and in Node.
//
// checkMount(item, host)          - can this placard / flap / rig front go on this carrier / rig / harness?
// checkInsert(insert, variantId, host, storageId) - does this insert variant fit this pocket?
// mountCandidates(item, hosts)    - checkMount against every host, ranked
// insertCandidates(host, storageId, inserts) - every insert variant against one pocket, ranked
//
// Result: { level, verdict, checks: [{ level, code, msg, src? }] }
//   level   = ok | info | warn | unknown | error (worst thing that matters)
//   verdict = "stated"   manufacturer says it fits
//           | "matched"  our data shows a mating interface (no maker statement)
//           | "unknown"  not enough published data to decide
//           | "no"       maker says no, or no interface in common
//
// Rules: a maker's explicit statement beats interface inference, in both directions.
// We only ever say "fits" from published interfaces - never from guesses about unpublished hardware.

const RANK = { error: 0, warn: 1, unknown: 2, info: 3, ok: 4 };
const worst = (levels) => levels.reduce((a, b) => (RANK[b] < RANK[a] ? b : a), "ok");
const VERDICT_RANK = { stated: 0, matched: 1, unknown: 2, no: 3 };

export const MOUNTABLE = new Set(["placard", "flap", "chest_rig", "chest_rig_front", "plate_bag"]);
export const HOSTS = new Set(["plate_carrier", "plate_bag", "chest_rig", "harness", "back_panel", "chest_rig_front"]);

// How an item's connector (left) meets a host's accepted interface (right).
// Anything not listed and not identical = no mate. Each entry explains itself so the UI can show why.
const MATES = {
  "buckle_unspecified|buckle_1in": { level: "unknown", msg: "buckle size not published - fits only if it is 1in" },
  "buckle_unspecified|buckle_1.5in": { level: "unknown", msg: "buckle size not published - fits only if it is 1.5in" },
  "buckle_unspecified|buckle_unspecified": { level: "unknown", msg: "neither side publishes buckle size" },
  "buckle_1in|buckle_unspecified": { level: "unknown", msg: "host buckle size not published - fits only if it is 1in" },
  "buckle_1.5in|buckle_unspecified": { level: "unknown", msg: "host buckle size not published - fits only if it is 1.5in" },
  "buckle_fastex_nz|buckle_1in": { level: "warn", msg: "NZ Fastex is reported NOT cross-compatible with North American ITW 1in buckles (Loadout Room)" },
  "buckle_1in|buckle_fastex_nz": { level: "warn", msg: "NZ Fastex is reported NOT cross-compatible with North American ITW 1in buckles (Loadout Room)" },
  "buckle_1in|itw_qasm": { level: "info", msg: "host takes ITW QASM buckles (1in ITW side-release) in its laser-cut slots - QASM usually sold separately" },
  "split_bar_1in|itw_qasm": { level: "unknown", msg: "host takes ITW QASM; whether the split-bar hardware mates depends on the QASM version" },
  "duraflex_taktic_split_bar|split_bar_1in": { level: "info", msg: "Duraflex Taktic is a 1in split-bar buckle" },
  "split_bar_1in|duraflex_taktic_split_bar": { level: "info", msg: "Duraflex Taktic is a 1in split-bar buckle" },
};
const SKIP_CONNECTORS = new Set(["harness_x", "harness_h", "attach_point_half_inch", "shock_cord_expansion"]);

const label = (x) => (x ?? "").replaceAll("_", " ");
const nameOf = (x) => `${x.brand ?? ""} ${x.model ?? x.id}${x.version ? " " + x.version : ""}`.trim();

/** Maker statements between a and b, looked up in both records. */
function stated(a, b) {
  const out = [];
  for (const c of a.compatible ?? []) if (c.ref === b.id) out.push({ ...c, from: a });
  for (const c of b.compatible ?? []) if (c.ref === a.id) out.push({ ...c, from: b });
  return out;
}
function statedNo(no) {
  const who = [...new Set(no.map((c) => c.from.brand))].join(" and ");
  const note = no.find((c) => c.note)?.note;
  return { level: "error", code: "stated_no", msg: `NOT compatible per ${who}${note ? ` - ${note}` : ""}`, src: [...new Set(no.flatMap((c) => c.src ?? []))] };
}
// Both records often carry the same statement; keep one per brand, preferring the one with a note.
const onePerBrand = (list) => [...new Map([...list].sort((a, b) => !!a.note - !!b.note).map((c) => [c.from.brand, c])).values()];
const MAG = { ar15_stanag: "5.56 (AR/STANAG)", sr25_308: "7.62x51 (SR-25)", ak: "AK", rifle_multi: "rifle (multi)", smg_large: "SMG", pistol_double_stack: "pistol", pistol_or_utility: "pistol/utility", f88_aug: "F88/AUG", grenade_40mm: "40mm" };
const magLabel = (f) => MAG[f] ?? label(f);
const isInferred = (c) => c.confidence === "derived" || c.confidence === "needs_verification" || /\binferred\b/i.test(c.note ?? "");

function finish(checks, verdict) {
  const level = verdict === "no" ? "error" : verdict === "unknown" ? worst(["unknown", ...checks.map((c) => c.level)]) : worst(checks.map((c) => c.level));
  return { level, verdict, checks };
}

/** Can `item` (placard, flap, rig front, plate bag, detachable rig) mount on `host`? */
export function checkMount(item, host) {
  const checks = [];
  if (!item || !host) return finish([{ level: "unknown", code: "missing", msg: "Pick both an item and a host" }], "unknown");
  if (item.id === host.id) return finish([{ level: "error", code: "self", msg: "Same item" }], "no");

  // 1. What the makers say.
  const st = stated(item, host);
  const no = st.filter((c) => c.relation === "not_compatible");
  const yes = onePerBrand(st.filter((c) => ["mounts_on", "accepts", "mates_with"].includes(c.relation)));
  if (no.length) checks.push(statedNo(no));
  for (const c of yes) {
    const soft = isInferred(c);
    checks.push({ level: soft ? "info" : "ok", code: soft ? "stated_soft" : "stated_yes", msg: `${c.from.brand} lists ${c.from.id === item.id ? nameOf(host) : nameOf(item)} as ${c.relation === "accepts" ? "accepted" : c.relation === "mates_with" ? "a matching part" : "a host"}${c.note ? ` - ${c.note}` : ""}${soft ? " (our inference from the wording)" : ""}`, src: c.src });
  }

  // 2. What the published interfaces say.
  const conns = (item.mounting?.connectors ?? []).filter((c) => !SKIP_CONNECTORS.has(c.interface));
  const accepts = host.accepts ?? [];
  const hostIf = new Set(accepts.map((a) => a.interface));
  const hostLoop = hostIf.has("loop_field") || (host.loop_fields ?? []).length > 0;
  const hook = item.mounting?.hook_backing;
  const mated = [], soft = [];

  for (const c of conns) {
    if (hostIf.has(c.interface) && !c.interface.endsWith("_unspecified")) {
      const a = accepts.find((x) => x.interface === c.interface);
      mated.push({ level: "ok", code: "iface_match", msg: `${label(c.interface)}: item has it, host takes it${a?.note ? ` (${a.note})` : ""}`, src: [...(c.src ?? []), ...(a?.src ?? [])] });
      continue;
    }
    for (const h of hostIf) {
      let m = MATES[`${c.interface}|${h}`];
      if (!m) continue;
      const a = accepts.find((x) => x.interface === h);
      if (h === "itw_qasm" && !/placard|rig|flap/i.test(a?.note ?? "")) {
        m = { level: "unknown", msg: `host has ITW QASM points${a?.note ? ` (${a.note})` : ""} - not stated to be for placards` };
      }
      (m.level === "info" || m.level === "ok" ? mated : soft).push({ level: m.level, code: "iface_partial", msg: `${label(c.interface)} -> ${label(h)}: ${m.msg}`, src: a?.src });
    }
  }
  // Hook backing on a loop field holds the bottom/centre; it is a mate on its own only for flaps/plate bags.
  if (hook && hostLoop) {
    const lf = (host.loop_fields ?? []).find((l) => l.width_in && l.height_in);
    let msg = "hook backing onto host loop field";
    let lv = "ok";
    if (hook.width_in && lf) {
      if (hook.width_in > lf.width_in + 0.5) { lv = "warn"; msg += ` - backing ${hook.width_in}in wide vs loop ${lf.width_in}in; edges will not be held`; }
      else msg += ` (${hook.width_in}x${hook.height_in}in on ${lf.width_in}x${lf.height_in}in)`;
    }
    const hookOnly = conns.length === 0;
    if (hookOnly || item.category === "flap") mated.push({ level: lv, code: "hook_loop", msg });
    else checks.push({ level: lv === "ok" ? "info" : lv, code: "hook_loop", msg: msg + " - adds hold, but the buckles/hooks carry the load", src: hook.src });
  } else if (hook && !hostLoop && accepts.length) {
    checks.push({ level: "info", code: "hook_unused", msg: "item's hook backing has no loop field on this host to grip - it rides on the hardware alone" });
  }

  const hasData = conns.length > 0 || hook;
  if (!hasData) checks.push({ level: "unknown", code: "no_item_data", msg: `${nameOf(item)}: attachment hardware not published` });
  if (!accepts.length && !(host.loop_fields ?? []).length) checks.push({ level: "unknown", code: "no_host_data", msg: `${nameOf(host)}: what it accepts is not published` });

  checks.push(...mated, ...soft);

  // Verdict: maker statements win; then interfaces.
  let verdict;
  if (no.length) verdict = "no";
  else if (yes.some((c) => !isInferred(c))) verdict = "stated";
  else if (mated.length) verdict = "matched";
  else if (yes.length || soft.length || !hasData || !accepts.length) verdict = "unknown";
  else if (hook && hostLoop) {
    verdict = "unknown";
    checks.push({ level: "warn", code: "hook_only", msg: `Only the hook backing engages - none of its hardware (${conns.map((c) => label(c.interface)).join(", ")}) matches what the host takes (${[...hostIf].map(label).join(", ")}). Expect an adapter or a hook-only hold` });
  } else {
    verdict = "no";
    checks.push({ level: "error", code: "no_common", msg: `No attachment in common: item uses ${conns.map((c) => label(c.interface)).join(", ") || "hook backing"}; host takes ${[...hostIf].map(label).join(", ")}` });
  }
  return finish(checks, verdict);
}

/** Every host the item could go on, best first. */
export function mountCandidates(item, hosts) {
  return hosts
    .filter((h) => h.id !== item.id && HOSTS.has(h.category))
    .map((h) => ({ host: h, ...checkMount(item, h) }))
    .sort((a, b) => VERDICT_RANK[a.verdict] - VERDICT_RANK[b.verdict] || RANK[b.level] - RANK[a.level] || nameOf(a.host).localeCompare(nameOf(b.host)));
}
/** Every item that could go on the host, best first. */
export function mountableOnto(host, items) {
  return items
    .filter((i) => i.id !== host.id && MOUNTABLE.has(i.category))
    .map((i) => ({ item: i, ...checkMount(i, host) }))
    .sort((a, b) => VERDICT_RANK[a.verdict] - VERDICT_RANK[b.verdict] || RANK[b.level] - RANK[a.level] || nameOf(a.item).localeCompare(nameOf(b.item)));
}

// ---------------------------------------------------------------- inserts

/** Pockets on a host that can take inserts at all. */
export function insertPockets(host) {
  return (host.storage ?? []).filter((s) => (s.insert_interfaces ?? []).some((i) => i !== "fixed_pouches" && i !== "open_pocket"));
}

/** Does `insert`'s variant fit pocket `storageId` on `host`? */
export function checkInsert(insert, variantId, host, storageId) {
  const checks = [];
  const v = (insert.variants ?? []).find((x) => x.id === variantId);
  const pocket = (host.storage ?? []).find((s) => s.id === storageId);
  if (!v || !pocket) return finish([{ level: "unknown", code: "missing", msg: "Unknown insert variant or pocket" }], "unknown");

  // 1. Maker statements (insert family level).
  const st = stated(insert, host);
  const no = st.filter((c) => c.relation === "not_compatible");
  const yes = onePerBrand(st.filter((c) => ["fits_inside", "accepts"].includes(c.relation)));
  if (no.length) checks.push(statedNo(no));
  for (const c of yes) checks.push({ level: "ok", code: "stated_yes", msg: `${c.from.brand} lists these inserts for this ${host.model}`, src: c.src });
  if (/\bonly\b/i.test(v.note ?? "") && !(host.version && v.note.toLowerCase().includes(host.version.toLowerCase()))) {
    checks.push({ level: "warn", code: "variant_note", msg: `${v.id}: ${v.note}` });
  }
  for (const c of yes) if (/\bonly\b/i.test(c.note ?? "")) checks.push({ level: "info", code: "variant_restricted", msg: `Check the variant: ${c.note}` });

  // 2. Interface.
  const pIf = pocket.insert_interfaces ?? [];
  const common = (insert.fits_interfaces ?? []).filter((i) => pIf.includes(i));
  const proprietary = common.filter((i) => i !== "loop_lined_pocket");
  let ifaceOk = false;
  if (proprietary.length) { ifaceOk = true; checks.push({ level: "ok", code: "insert_system", msg: `Same insert system (${proprietary.map(label).join(", ")})` }); }
  else if (common.includes("loop_lined_pocket")) { ifaceOk = true; checks.push({ level: yes.length ? "ok" : "info", code: "loop_pocket", msg: "Hook-backed insert in a loop-lined pocket - holds if the insert fits the pocket size" }); }
  else if (pIf.includes("fixed_pouches")) checks.push({ level: "error", code: "fixed", msg: "This pocket has fixed sewn-in pouches - it does not take inserts" });
  else if (pIf.includes("open_pocket")) checks.push({ level: "warn", code: "open_pocket", msg: "Plain pocket with no loop lining - a hook-backed insert has nothing to grip" });
  else checks.push({ level: "error", code: "no_common", msg: `Insert fits ${(insert.fits_interfaces ?? []).map(label).join(", ")}; pocket takes ${pIf.map(label).join(", ")}` });

  // 3. Size: insert width vs pocket length.
  const iw = (v.dimensions_in ?? v.dims_in)?.w, pl = pocket.pocket_dims_in?.l;
  if (iw != null && pl != null) {
    if (iw > pl + 0.1) checks.push({ level: "error", code: "too_wide", msg: `Insert is ${iw}in wide; pocket is ${pl}in` });
    else if (pl - iw < 0.3) checks.push({ level: "warn", code: "tight", msg: `Tight: insert ${iw}in in a ${pl}in pocket` });
    else checks.push({ level: "ok", code: "width_ok", msg: `Insert ${iw}in wide fits the ${pl}in pocket` });
  } else if (!proprietary.length && !yes.length) {
    checks.push({ level: "unknown", code: "size_unknown", msg: `Size can't be checked - ${iw == null ? "insert" : "pocket"} dimensions not published` });
  }

  // 4. Mag count: does the pocket's published capacity for this format reach the insert's count?
  for (const cap of v.capacity ?? []) {
    const same = (pocket.capacity ?? []).filter((c) => c.mag_format === cap.mag_format && c.count != null && c.arrangement !== "double_stack");
    if (!same.length) {
      const multi = (pocket.capacity ?? []).some((c) => c.mag_format === "rifle_multi");
      checks.push({ level: yes.length ? "info" : "unknown", code: "mag_unrated", msg: `Pocket has no published ${magLabel(cap.mag_format)} capacity${multi ? " (rated for 'rifle, multiple formats')" : ""} - ${cap.count}x may or may not fit` });
      continue;
    }
    const max = Math.max(...same.map((c) => c.count));
    if (cap.count > max) checks.push({ level: "error", code: "too_many", msg: `${cap.count}x ${magLabel(cap.mag_format)} insert in a pocket rated for ${max}x` });
    else checks.push({ level: "ok", code: "mag_ok", msg: `${cap.count}x ${magLabel(cap.mag_format)} within the pocket's ${max}x rating` });
  }

  let verdict;
  if (no.length || checks.some((c) => c.level === "error")) verdict = "no";
  else if (yes.length) verdict = "stated";
  else if (ifaceOk && !checks.some((c) => c.level === "unknown")) verdict = "matched";
  else verdict = "unknown";
  return finish(checks, verdict);
}

/** Every insert variant against one pocket, best first. */
export function insertCandidates(host, storageId, inserts) {
  const out = [];
  for (const ins of inserts) for (const v of ins.variants ?? []) out.push({ insert: ins, variant: v, ...checkInsert(ins, v.id, host, storageId) });
  return out.sort((a, b) => VERDICT_RANK[a.verdict] - VERDICT_RANK[b.verdict] || RANK[b.level] - RANK[a.level] || nameOf(a.insert).localeCompare(nameOf(b.insert)));
}
