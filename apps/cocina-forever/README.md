# Cocina Forever

Which WoW Forever cooking recipes are worth making to sell on the auction house, and a
visual shopping list. Served at **https://wow.marmibas.dev** as its own Vercel project
(root directory `apps/cocina-forever` of this repository). All UI text is Spanish.

## How prices stay fresh

- Source: [Umbral Market](https://umbralmarket.com/forever) API (Blizzard Game Data API dumps).
- A Vercel cron calls `/api/refresh` every 15 minutes. It polls `GET /houses?region=eu`
  (small) and downloads `GET /items?region=eu&set=…&faction=…` only when the house's
  `updated` (Blizzard publish time) changed: at most once per house per publish (~hourly).
  It keeps EU PvP Alliance and its Blackwater house warm.
- Sets are resolved by `ruleset` (`pvp`, `normal`, `rp`, `rppvp`), never by letter.
- `/api/data` serves the page from the server cache (instance memory + Vercel Runtime
  Cache). Other houses chosen in the UI are fetched on first use with the same rule.
- The page polls `/api/data` every 5 minutes and always shows the dump time and source,
  with the "Data by Umbral Market" link and item links to Umbral.
- Only cooking items are kept; the page shows computed results, never a raw price dump.

## Static data (`src/data/static-data.ts`)

`npm run snapshot` regenerates it: Spanish names and icons (Wowhead Forever tooltip JSON),
vendor sell prices (vendor buy price is estimated as 4×, editable in the UI), recipe sources
and the Iron Oven station from wow.gg. The server resolves any id missing from it.

## Player files

`CraftProfit.lua` (known recipes) is read in the browser with a small Lua table reader and
kept in `localStorage`. It is never uploaded. The shopping list always shows the full
quantity to buy; bag contents are not read.

In Chrome and Edge (desktop) the owner can grant read access to the WoW `WTF` folder once
(File System Access API). The directory handle is kept in IndexedDB, and **🔄 Actualizar**
re-reads `WTF/Account/<account>/<realm>/<character>/SavedVariables/CraftProfit.lua` after a
`/reload`. The install folder,
`WTF/Account`, an account folder or a `SavedVariables` folder are accepted too. With several
characters, the one in the character selector is read. Firefox, Safari and mobile keep
the file picker and drag-and-drop only: the whole page accepts dropped `.lua` files.
Chrome refuses folders inside `Program Files`, so the game must live elsewhere to use the folder.

## Auctionator scan prices

Flow: AH → Auctionator scan → `/reload` → **🔄 Actualizar** (or drop `Auctionator.lua`). The page
reads `WTF/Account/<account>/SavedVariables/Auctionator.lua` in the browser (never uploaded) and
keeps only the cooking item ids in `localStorage` (`cocina-forever:scan`).

- Realm: Auctionator keys its prices by `"<Realm> <Alliance|Horde>"`. The key of the chosen
  house's faction is used; when several match (or for the neutral Blackwater house, which
  Auctionator does not tell apart) a small selector appears and the choice is remembered.
- Per item, the scan's latest minimum buyout replaces Umbral's `minp` only when the scan is
  newer than the Umbral dump in use (`updated`). Quantity listed, sales per day and TSM average
  stay Umbral's, so the outlier filter applies unchanged. Items Umbral lacks get the quantity
  Auctionator saw that day.
- Scan time: the file's `lastModified` (the `/reload`). Per item: the fork's `s` timestamp if
  present; else the file time when the item's latest history day is the file's day; else the
  end of that older day.
- The price line shows `Tu escaneo HH:MM` and a **✕** (Quitar escaneo); prices in the table
  and shopping list carry a small `escaneo` / `Umbral` marker while a scan is loaded.

### File format

Taken from Auctionator's source as forked for WoW Forever:
[fiote/AuctionatorForever@f230af8](https://github.com/fiote/AuctionatorForever/tree/f230af8a9de5e8383fd83cbfb129067ae9a508fe)
(`Source/Variables/Main.lua`, `Source/Database/Mixin.lua`, `Source_LegacyAH/Variables/Main.lua`,
`Source/Utilities/DBKeyFromLink.lua`). The upstream repository is no longer public on GitHub.

```lua
AUCTIONATOR_PRICE_DATABASE = {
  ["__dbversion"] = 8,
  ["Soulseeker Alliance"] = {        -- GetRealmName() .. " " .. UnitFactionGroup("player")
    ["2680"] = {                     -- plain item id; gear "g:…"/"gr:…" and pets "p:…" are skipped
      ["m"] = 150,                   -- latest minimum buyout, copper
      ["s"] = 1796760000,            -- fork only: unix time of that price
      ["h"] = { ["2533"] = 180 },    -- highest low price per day
      ["l"] = { ["2533"] = 150 },    -- lowest low price per day (only when different)
      ["a"] = { ["2533"] = 35 },     -- most units seen per day
    },
    ["version"] = 2,
  },
  ["Soulseeker Horde"] = "<CBOR>",   -- realms not in use are serialized with CBOR
}
```

Day keys are `floor((time() - SCAN_DAY_0) / 86400)` with `SCAN_DAY_0` = local 2020-01-01 00:00.
On clients with `C_EncodingUtil` even the current realm is written as CBOR at logout, so the file
is read as bytes and CBOR strings are decoded (`src/core/scan.ts`).

Verified with a real WoW Forever file written by the official Auctionator (version 359,
`Source/Variables/Main.lua`): the client has `C_EncodingUtil`, and on logout every realm,
the current one included, is saved in parts of up to 10000 items, which are merged on read:

```lua
["PvP Alliance"] = {
  "<CBOR map: item key -> { a, h, l, m }>",   -- binary escaped as \r, \n, \000, \\, \"
  "<CBOR map>",
  ["serialized"] = true,
},
```

Fixtures: `tests/fixtures/Auctionator.lua` (fork layout) and `tests/fixtures/AuctionatorOfficial.lua`
(trimmed from the real file: a few cooking items in two CBOR parts).

## Libro de Subasta (real profit)

The owner's own addon writes `WTF/Account/<account>/SavedVariables/LibroDeSubasta.lua`
(`LibroDeSubastaDB`: `compras`, `publicadas`, `ventas`, `caducadas`, `canceladas`, `fabricadas`,
`nombres`, `personajes`; copper, unix seconds, any key may be missing). It is read by
**🔄 Actualizar** or drag-and-drop with the same Lua reader (`src/core/libro.ts`), never uploaded.

- History: every import is merged into IndexedDB (`cocina-forever` / key `libro-de-subasta`).
  Merge key: `list + pj + t + id + cant + (total|neto|unidad)` (name when id is missing),
  counted as a multiset, so the same file twice adds nothing and an emptied file
  (`/libro borrar confirmar`) removes nothing. **⬇ Copia JSON** downloads the merged history;
  dropping that JSON back merges it. **🗑 Borrar historial** asks for confirmation.
- Missing ids are resolved through the file's `nombres`, then the app's Spanish names.
- **📊 Estadísticas** (`#estadisticas`, `src/core/stats.ts`), filtered by character and period:
  income = bruto − comision; material cost = weighted average of all purchases (never-bought
  materials at 0 or the current market price); cost per dish = Σ reagent cost of all crafts of
  that dish / Σ dishes produced (crafts with `cant` 0 skipped); lost deposit = deposito ×
  returned / listed of the latest earlier listing of the same id and character; profit =
  income − cost − lost deposits, next to the app's estimate. Measured talent = average of
  `cant − (min+max)/2` over crafts with `cant > 0`; **Usar este talento** sets the Talento field.
- **📈 Gráficos** (`#graficos`, `src/ui/charts.ts`, plain HTML/SVG, no library): profit by dish,
  profit per day (top 5 + Otros), profit per dish vs units sold, totals, real vs estimated.

## Tutorial

The header's **❓** button (title "Cómo se usa") opens an eight-step `<dialog>`. It opens by itself
on the first visit; closing it stores `cocina-forever:tutorial-seen` in `localStorage`.

## Header and controls

- One price line: dump time (UTC), house and the **Data by Umbral Market** link; the read/cache
  times and the house id are in its tooltip.
- Main row: Personaje, one **Subasta** selector (region · realms · faction with its fee),
  the two filters, **✨ Sugerir**, **Vaciar**, **🔄 Actualizar** and a 📂 file picker.
- **⚙️ Ajustes** (talent, share, optional max recipes per dish, oven minutes, seconds per recipe,
  optional gold budget) is collapsed; its open state is kept in `localStorage`
  (`cocina-forever:settings-open`).

## Suggested amounts (`src/core/limit.ts`)

- Market limit: dishes per batch = regional sales per day (Umbral/TSM) × Cuota % × 1 listing day
  (Forever auctions last at most 24 h). Cuota is the safety margin over regional data.
- Real limit, once the Libro de Subasta has at least 3 sales of the dish for the chosen character
  (all characters while it is the default "Mi personaje") in the last 14 days: your units sold per
  day (sale time `tventa`, else `t`) × 1.2 × sell-through (sold / (sold + caducadas + canceladas)).
- Crafts = floor(dishes / dishes per recipe), then the optional **Máx. recetas/plato** and one oven
  for oven dishes. The Hacer cell's tooltip says which limit applied.
- **Oro máx.** (optional): ✨ Sugerir keeps its ranking (profit × crafts, top 5) and adds crafts in
  that order until the ingredient spend (ingredients + oven share) would exceed it, filling the last
  dish partially.
- Stored states from before this change with the old fixed default of 200 are migrated to no cap.
- File status is one small muted line; details are in its tooltip.

## Environment

| Variable      | Required | Purpose                                                        |
| ------------- | -------- | -------------------------------------------------------------- |
| `CRON_SECRET` | optional | When set, `/api/refresh` only accepts Vercel's cron requests. |

## Scripts

```sh
npm install
npm run dev        # Vite + local /api handlers against the live Umbral API
npm test           # Lua reader, parsers, Auctionator scan, Libro de Subasta merge and stats, charts, WTF discovery, calculations, export, refresh
npm run typecheck
npm run build
```
