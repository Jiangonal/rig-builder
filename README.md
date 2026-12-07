# Rig Builder

Cross-brand compatibility checker for chest rigs, plate carriers, placards, pouches and inserts.
Goal: an interactive page where users search kit, drag it onto a platform, and see what fits before they buy.

## Data
- `data/brands/<brand>.json` — one file per brand: `sources`, `records` (platforms), `inserts`
- `data/retailers.json` — US / CA retailers (plus direct manufacturer stores)
- `data/taxonomy.json` — allowed values (categories, interfaces, mag formats, faces, relations)

Every fact carries `src` (ids into the brand's `sources`) and optionally `confidence`.
Unpublished values are `null` and listed in `unknowns` — never guessed.

Key fields used by the compatibility engine:
- `mounting.connectors` / `mounting.hook_backing` — how an item attaches to a host
- `accepts` — interfaces a host offers (loop field, 1in buckles, Tubes, G-hooks, QASM...)
- `molle_fields` — PALS real estate per face (columns x rows, webbing type)
- `storage[].insert_interfaces` + `capacity` — what pockets take and how many mags
- `compatible[]` — manufacturer-stated relations (`mates_with`, `mounts_on`, `accepts`, `fits_inside`, `not_compatible`)
- `listings[]` — retailer, url, price, currency, stock

## MOLLE grid engine (`src/engine/molle.js`)
Browser + Node ES module. `checkLayout(platform, pouches, placements, { size, overrides })` returns
`{ level, checks[], summary }`. Grid: col 0 = left, row 0 = top; 1 row ≈ 1in, 1 column ≈ 1.5in.

Handles: bounds, overlaps, webbing vs attachment (sewn / laser-cut / 1/2in, straps vs Malice clips),
**under-mounting** (pouch placed lower so fewer strap rows engage; body overhangs the edge),
what's below each field edge (`below`: open / blocked / another field / unknown), side faces,
deep pouches blocking a top-opening pouch beneath, horizontal mounting, hook-backed pouches on loop fields,
per-size column counts, and user-entered grid sizes when the maker doesn't publish them.
**Pouch-on-pouch**: a placement with `host: <placement id>` mounts onto that pouch's own `molle_fields` /
`loop_fields` (e.g. SORD knife pouch on the D/A shingle). Checks stacking depth, Velcro-held hosts carrying load,
covering the host's opening, and total standoff. Pouches offering a choice of widths use `footprint.columns_options`
(e.g. Arctic MODSAW: 3 or 4 columns). 1/2in-interval fields count 2 rows per inch and warn to confirm strap fit.
Pouch footprints come from the maker's published MOLLE spec (e.g. Spiritus "Molle Columns / Molle Rows");
only when a pouch has none is it estimated from inch dimensions, and the result says so.

## Attachment + insert engine (`src/engine/attach.js`)
`checkMount(item, host)`: can a placard / flap / rig front / plate bag go on a carrier, rig or harness?
`checkInsert(insert, variantId, host, pocketId)`: does an insert variant fit a pocket?
Each returns `{ level, verdict, checks[] }`. `verdict` is one of:
`stated` (the maker says it fits), `matched` (published interfaces mate), `unknown` (not enough data) or `no`.
Maker statements override inference in both directions, and duplicate statements collapse to one per brand.
Interface matching uses `mounting.connectors` + `hook_backing` against `accepts` + `loop_fields`. Near-matches
(unspecified buckle size, NZ Fastex vs ITW, QASM) are listed in `MATES` with a reason and never count as a plain "fits".
ITW QASM only counts when the host's note says those points are for placards or rigs. Inserts are checked on the
insert system, loop lining, width vs pocket length, and mag count vs the pocket's published rating.
`mountCandidates` / `mountableOnto` / `insertCandidates` rank every option for the UI.

## Photos (`data/images.json`)
Each item has a product photo **hotlinked** from the maker or retailer page it came from (`url`, plus `full` for the
large platform photo, and `page` for credit). Photos are never copied into the repo.
- `trim`: box around the product (fractions of the photo), measured by `scripts/trim-images.py`. `crop` is a
  manual override, e.g. to pick one pouch out of a colour lineup.
- Pouches use a **straight-on front photo** picked from the product gallery (`scripts/fetch-gallery.mjs` lists them).
  `body` = the pouch body box, stretched exactly onto the PALS footprint so its edges land on the column/row lines;
  `show` = what is drawn (body + magazine / antenna sticking out), so those overhang the footprint like on the real rig.
- `quad`: for angled photos, the four corners of the pouch's front face (TL, TR, BR, BL with the pouch upright).
  The browser perspective-corrects that face onto the footprint (homography -> CSS `matrix3d`), giving a straight-on
  view without editing or re-hosting the photo.
- Magazines in the photos are cropped away (mag pouches draw only the pouch body). **Show mags** draws magazines
  instead: type and count from the pouch's `capacity`, standing proud of the pouch by (mag length - pouch height).
- On a platform photo, pouch size comes from the column scale (1 column = 1.5in), so pouches keep true proportions
  even where a photo's webbing spacing and the published row count disagree.
- `grid`: where each MOLLE field sits on a platform photo, as `{ fieldId: [x, y, w, h] }` fractions of the full photo.
  The builder draws the PALS grid over the photo there, and pouches are drawn as their photos at true footprint scale.
  Near-white is keyed out with an SVG filter so they sit on the rig.
- `grid_cols`: when the photo shows one size of a grid whose column count changes with size (ATG belt, SORD SCS
  front), the number of columns the aligned rect holds. Other sizes keep the photo's column pitch and grow or
  shrink about the centre.
- `photo_size`: the size the photo shows (SORD SCS front: Small, ATG belt: Medium). A new build starts at that size,
  so the default grid sits on the photo's webbing.
- Pouches whose footprint is estimated from the published size round the height to the nearest inch-row and are
  drawn at that true size, centred on their columns.
- Grids are aligned with column lines on the bar tacks or slit centres. Rows are 1in: on sewn PALS a strap and a gap
  are one row each (n straps = 2n-1 rows); on laser-cut, each slit row is a row centred on its slits.
- Fields without a `grid` entry go on the photo at an estimated spot (front faces only). Use **Align grid to photo**
  in the builder, then **Copy alignment** and paste the JSON into `images.json`.

```
node scripts/fetch-images.mjs      # find og:image for items missing a photo (keeps existing entries)
python scripts/trim-images.py      # measure size + trim box (needs Pillow; downloads to a temp dir only)
```

## Builder flow (`web/`)
1. **Platform**: pick a rig, placard or carrier (photo with its grids, size, specs), then save it.
2. **Back**: add what goes on the back: a back panel the maker pairs with it (`compatible` `mates_with` a
   `back_panel`, e.g. SORD SCS / Chest Rig backs), or the carrier's **own rear MOLLE** (rear faces become their own
   view, and a photo that shows both sides is zoomed to each side). Zip-on backs and backs not in the data are listed.
3. **Pouches**: front and back boards side by side (or one at a time); drag pouches onto either, or between them.
4. **Review**: fit check for both sides, mounting and inserts, parts list with prices and weight, share link.

State is `{ step, front: {platformId, size, overrides, placements}, back: null | {kind: "panel", ...view} |
{kind: "integral", placements} }`; older single-platform saves and share links are migrated.

## Build, test, render
```
npm run build    # validate data + write dist/db.json (warnings grouped; add --verbose for every line)
npm test         # build + engine tests (MOLLE unit tests + every scenario in scripts/scenarios.mjs + attach tests)
npm run render   # build + dist/test-render.html: every scenario drawn as MOLLE grids with PASS/FAIL
```
`scripts/scenarios.mjs` is the single list of real-gear layouts: the test suite asserts each one's
`expect`, and the render draws the same layouts, so the picture is exactly what's tested.
Partial render: `node scripts/render.mjs --only 7-11 --out some.html`.
