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

Player files (`CraftProfit.lua`, `Auctionator.lua`, `LibroDeSubasta.lua`) reach the page only
through the server sync (see «Server sync»): the sync client uploads them after a `/reload`, and
the logged-in page polls `/api/sync` and applies them. There is no manual file loading, folder
access or drag-and-drop. Known recipes are kept in `localStorage`. The shopping list always shows
the full quantity to buy; bag contents are not read. Older versions kept a WoW folder handle in
IndexedDB (key `wtf`); the page deletes it on start.

## Auctionator scan prices

Flow: AH → Auctionator scan → `/reload` → the sync client uploads `Auctionator.lua` → the page
updates by itself. The server keeps only the cooking item ids; the page stores them in
`localStorage` (`cocina-forever:scan`).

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
`nombres`, `personajes`; copper, unix seconds, any key may be missing). The sync client
uploads it and the server reads it with the Lua reader in `src/core/libro.ts`.

- History: every import is merged into IndexedDB (`cocina-forever` / key `libro-de-subasta`).
  Merge key: `list + pj + t + id + cant + (total|neto|unidad)` (name when id is missing),
  counted as a multiset, so the same file twice adds nothing and an emptied file
  (`/libro borrar confirmar`) removes nothing. **⬇ Copia JSON** downloads the merged history. **🗑 Borrar historial** asks for confirmation.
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

The header's **❓** button (title "Cómo se usa") opens a nine-step `<dialog>` describing the sync flow. It opens by itself
on the first visit; closing it stores `cocina-forever:tutorial-seen` in `localStorage`.

## Header and controls

- One price line: dump time (UTC), house and the **Data by Umbral Market** link; the read/cache
  times and the house id are in its tooltip.
- Main row: Personaje, one **Subasta** selector (region · realms · faction with its fee),
  the two filters (with **Ver todo**, shown while a filter is on, to turn both off; the sort is kept),
  **✨ Sugerir** and **Vaciar**.
- **⚙️ Ajustes** (talent, share, optional max recipes per dish, Tanda mínima, oven minutes,
  seconds per recipe, optional gold budget) is collapsed; its open state is kept in `localStorage`
  (`cocina-forever:settings-open`).

## Suggested amounts (`src/core/limit.ts`)

- Market limit: dishes per batch = sales per day (our own estimate once it covers 24 h, else
  Umbral/TSM regional) × Cuota % × 1 listing day
  (Forever auctions last at most 24 h). Cuota is the safety margin over regional data.
- Real limit, once the Libro de Subasta has at least 3 sales of the dish for the chosen character
  (all characters while it is the default "Mi personaje") in the last 14 days: your units sold per
  day (sale time `tventa`, else `t`) × 1.2 × sell-through (sold / (sold + caducadas + canceladas)).
- Crafts = floor(dishes / dishes per recipe), then the optional **Máx. recetas/plato** and one oven
  for oven dishes. The Hacer cell's tooltip says which limit applied.
- ✨ Sugerir favours few dishes in big batches: it keeps only dishes whose suggested crafts reach
  **Tanda mínima** (default 20, browser setting) and picks the top 3 by batch profit (profit ×
  crafts, ties to more crafts). The market limit still caps each batch; when no dish reaches the
  minimum it says «Ningún plato llega a la tanda mínima; bájala o sube la cuota de mercado».
- **Oro máx.** (optional): in that order each dish gets its full batch, or what the gold left pays
  for; a dish the gold left cannot pay for at least Tanda mínima crafts is skipped, never added as a
  small batch.
- Stored states from before this change with the old fixed default of 200 are migrated to no cap.
- File status is one small muted line; details are in its tooltip.
- Shopping ticks: the first column of the recipe table is a checkbox. Only ticked recipes count for
  the **Lista de la compra**, its totals and **📋 Copiar para Auctionator**; unticked rows keep their
  Hacer number but add nothing. Rows start unticked; the header checkbox ticks every recipe with
  Hacer > 0 or clears every mark. ✨ Sugerir and the automatic plan never change ticks. Ticks are
  saved per character in the browser state (`ticks` in `cocina-forever:v1`).

## Server sync (owner only)

The PC client (`sync/`) uploads the addon files whenever the game writes them; the owner logs in
on the page to use them. Without logging in the page works exactly as before (local files only).

- `POST /api/sync` (`Authorization: Bearer $COCINA_SYNC_TOKEN`, `application/gzip` JSON, ≤ 4 MB,
  unknown fields rejected): parses the files server-side with the page's own readers
  (`server/sync.ts`) and keeps only known cooking recipes per character, the Auctionator scan
  reduced to cooking item ids, and the merged Libro de Subasta history (same entry `uid` = same
  entry, else the composite key; an emptied file never removes anything). Raw files are not kept.
  An older file never replaces a newer one.
- `GET /api/addon` (same Bearer token, `Cache-Control: no-store`): the page's calculation for the
  owner's house, settings and synced recipes (`server/addon.ts`: items with current minimum,
  vendor price and usual-price summary; every recipe with cost, sale price, break-even, profit,
  cheap/dear verdicts; ✨ Sugerir and «Rentables a N»), as JSON following `DATOS.md` of Libro de
  Subasta. Only derived values. «Hacer» lives in the browser, so `plan` is not sent; ✨ Sugerir
  uses the page's default «Recetas mín.» (100) and «Ventas mín./día» (200). After each upload
  pass (in `watch`, after an upload or every 15 min) the client downloads it and writes the add-on
  `Interface/AddOns/LibroDeSubastaDatos/` (`LibroDeSubastaDatos.toc` + `Datos.lua` with the global
  `LibroDeSubastaWeb`), atomically and only when something changed; a failure only logs a line.
- Storage: one private JSON document in Vercel Blob (`sync/state.json`, store
  `cocina-forever-sync`), written with ETag optimistic concurrency (`server/store.ts`). One owner
  and a few uploads a day do not need a database.
- Request timeouts (`server/timeout.ts`): every outbound request of the cron path is aborted
  after a fixed time (Umbral `/houses` and `/recipes` 20 s, `/items` 60 s; Blizzard token 20 s,
  auctions 60 s), so a hung upstream fails fast and is logged (or the cached copy is served) and
  the next cron retries, instead of holding `/api/refresh` until the 300 s function limit.
- Price history (`server/history.ts`): one private Blob document per UTC day
  (`history/YYYY-MM-DD.json`, `{ version: 1, day, readings: [...] }`). `/api/refresh` appends one
  `umbral` reading per warm house when a new dump appears (`house`, `updated`, and per cooking item
  `[minBuyout, quantity, soldPerDay, avgSale]`); `/api/sync` appends one `scan` reading per
  Auctionator realm when a newer scan arrives (`[price, quantity|null]`). Appends use ETag
  compare-and-swap; the same house + `updated` or realm + scan time is skipped. No extra Umbral
  requests, and a history failure is only logged. Umbral forbids republishing raw data, so no
  endpoint returns raw history; future endpoints may only return derived values.
- Login (`server/auth.ts`): one user, `COCINA_USER` + `COCINA_PASSWORD_HASH` (scrypt), compared in
  constant time; signed `cf_session` cookie (httpOnly, Secure, SameSite=Lax, 30 days) keyed with
  `COCINA_SESSION_SECRET` and the password hash, so changing the password logs everyone out.
  Rate limit per IP, shared by every function instance (`server/ratelimit.ts`): each attempt is
  reserved atomically in a private Blob document (`ratelimit/login.json`, ETag compare-and-swap)
  before the password is checked, so parallel bursts get no extra tries. The first 5 attempts are
  free, then each attempt locks that IP for 1, 2, 4… minutes, at most 1 hour; a successful login
  clears it and an idle IP is forgotten after a day. There is no global cap, so nobody can lock the
  owner out from other IPs. Hashes weaker than scrypt N=2^14, r=8 are refused.
- Lua files nested deeper than 64 tables are refused with a clear error; character names such as
  `__proto__` are rejected.
- `GET /api/me`, `GET /api/me/data` (ETag, 304 when unchanged), `PUT /api/me/settings` need the
  session. Umbral data is never part of these responses.
- `GET /api/me/sales?house=&faction=` (session) contrasts our snapshot-diff sales estimate with the
  owner's real sales from the Libro (`src/core/salescheck.ts`): per-dish rates and hour counts
  only, shown in 📊 Estadísticas → «Ventas/día: contraste» next to Umbral/TSM's sold per day.
- Page (`src/ui/account.ts`): **🔑 Entrar**; once logged in it polls `/api/me/data` every 30 s and on
  focus, shows `Sincronizado: recetas HH:MM · escaneo HH:MM · libro HH:MM`, and when the PC brings
  new data it rebuilds the plan with ✨ Sugerir's logic (`Plan actualizado HH:MM (datos de tu PC
  HH:MM)`); manual «Hacer» edits stay until the next upload. Settings (house, character, talent,
  share, caps, oven, budget, scan realm, vendor prices) are saved on the server. **🔄 Sincronizar**
  re-reads the server; a warning shows when the PC never uploaded or has been silent for a day.

## Own sales estimate (`src/core/sales.ts`, `server/sales.ts`, `server/blizzard.ts`)

Umbral's sold per day (TSM, regional) undercounts busy dishes, so the server also infers sales from
Blizzard's hourly auction snapshots, the same method Forever Goldcraft describes ("a stack that
shrank or a cheap listing that vanished was bought"). Only the method is shared; no Goldcraft data
or endpoints are used.

- Source: Blizzard Game Data API, OAuth client credentials (`BLIZZARD_CLIENT_ID`,
  `BLIZZARD_CLIENT_SECRET`), host `eu.api.blizzard.com`, namespace `dynamic-forever-eu`,
  `/data/wow/ruleset/{ruleset}/auctions/{house}` and `…/{house}/commodities` (ruleset ids
  pvp 1, normal 2, rp 3, rppvp 15). The house ids are Umbral's (EU PvP Alliance and its Blackwater
  house). Without the credentials nothing runs, nothing is read and the page shows Umbral's value.
- `/api/refresh` downloads a house at most once per hour and only when a conditional request
  (`If-Modified-Since`) says Blizzard published a new snapshot. Only cooking items are kept.
- Diff of consecutive snapshots: a cheap auction (unit price at most 1.25 × the item's floor, the
  price reached by its cheapest 10 % of listed units in the older snapshot) that vanished with
  MEDIUM, LONG or VERY_LONG time left was sold (its quantity); one that vanished while SHORT
  probably expired and a dear one was probably cancelled to undercut and relist, so both count as
  gone unsold; a vanished listing with an identical new twin (same item, quantity and unit price under
  a new id) was relisted, not bought; a stack whose quantity went down sold the difference; new auctions add nothing; a
  repeated snapshot is ignored and snapshots more than 2 h 15 min apart are not diffed (they only
  become the new baseline). Relisting is common: counting every vanished listing (v1) gave about
  40 % of all listed Longjaw Mud Snapper per hour, hence the cheap rule. A cancelled cheap listing
  still looks like a sale: accepted noise. `/api/refresh` reports per house the interval seconds
  and unit totals (sold vanished by time left, sold from stacks, expired, dear, relisted, appeared,
  units listed before and listings that kept their id).
- Private Blob documents: `sales/v3/state/{house}.json` (last snapshot: auction id, item,
  quantity, unit price, time left), `sales/v3/days/YYYY-MM-DD.json` (per house, item and UTC hour:
  units sold, copper traded, sale events, units gone unsold, plus the seconds of snapshot interval
  each hour covers) and `sales/v3/summary.json` (sold per day over 7 days and 24 h, gold and events
  per day, hour-of-day and day-of-week profiles for later charts). Rates divide by covered time, so
  a missed hour never reads as "no sales". The v1/v2 documents overcounted relists and are no longer read.
- **Calibration hold**: `SALES_ESTIMATE_PUBLIC` (`server/sales.ts`) is `false`. On the live houses
  the diff reads 15-25x Umbral (house 110: ~98k cheap units vanish per hour of ~530k listed, ids
  mostly stable, identical relists only ~3k), so the page keeps Umbral's value until the method is
  calibrated. Collection and the private summary keep running.
- When enabled, `/api/data` adds only the derived `ownSales` (`{ house, hours, at, items: { id: [7 d, 24 h] } }`).
  The page uses it once it covers 24 h: **Ventas/día** shows our 7-day value with a small ◆ and the
  tooltip "Estimación propia (fotos horarias de Blizzard)", and the market limit per dish uses it;
  your Libro de Subasta pace still wins. A summary older than 6 h is ignored.

## Environment

| Variable                | Required  | Purpose                                                        |
| ----------------------- | --------- | -------------------------------------------------------------- |
| `CRON_SECRET`           | optional  | When set, `/api/refresh` only accepts Vercel's cron requests. |
| `BLOB_READ_WRITE_TOKEN` | sync      | Set by the connected Blob store.                               |
| `COCINA_SYNC_TOKEN`     | sync      | Bearer token of the PC client (≥ 32 chars).                    |
| `COCINA_SESSION_SECRET` | login     | Cookie signing key (≥ 32 chars).                               |
| `COCINA_USER`           | login     | Owner user name.                                               |
| `COCINA_PASSWORD_HASH`  | login     | `node scripts/hash-password.mjs` output.                       |
| `COCINA_SYNC_BLOB_PATH` | optional  | Blob pathname for local tests (default `sync/state.json`).     |
| `COCINA_LIMITS_BLOB_PATH` | optional | Login limiter document (default `ratelimit/login.json`).      |
| `BLIZZARD_CLIENT_ID`    | optional  | Battle.net API client, enables the own sales estimate.         |
| `BLIZZARD_CLIENT_SECRET` | optional | Its secret (never logged).                                     |

## Sincronización automática (guía para el dueño)

Tu PC sube solo los archivos de los addons a la web cada vez que el juego los guarda; tú entras en
https://wow.marmibas.dev con tu contraseña y ves qué cocinar y qué comprar, sin cargar nada a mano.

### 1. Poner la contraseña (una vez)

```sh
cd apps/cocina-forever
node scripts/hash-password.mjs          # te pide la contraseña dos veces y imprime el hash
vercel env add COCINA_USER production           # escribe tu usuario
vercel env add COCINA_PASSWORD_HASH production  # pega el hash (empieza por scrypt$)
vercel deploy --prod                            # o vuelve a desplegar desde el panel de Vercel
```

También puedes crear `COCINA_USER` y `COCINA_PASSWORD_HASH` en el panel de Vercel (proyecto
`cocina-forever` → Settings → Environment Variables → Production) y luego **Redeploy**.

### 2. Instalar el sincronizador

Necesitas Node.js 18 o superior y el token de sincronización (`COCINA_SYNC_TOKEN`; en el Mac ya
está en `~/.cocina-forever/config.json`, cópialo de ahí, nunca lo subas a git). El instalador lo
pide sin mostrarlo en pantalla; el servidor tiene que ser `https://` (http solo para localhost).

**Mac**

```sh
sh apps/cocina-forever/sync/install-macos.sh "/Applications/World of Warcraft/_forever_/WTF"
```

Arranca solo al iniciar sesión (launchd, `dev.marmibas.cocina-sync`). Registro:
`~/.cocina-forever/sync.log`. Quitarlo: `sh install-macos.sh --uninstall`.

**Windows** (PowerShell, copiando la carpeta `sync` al PC):

```powershell
powershell -ExecutionPolicy Bypass -File install-windows.ps1 -Wtf "C:\...\World of Warcraft\_forever_\WTF"
```

Te pide el token una vez y crea la tarea programada `CocinaForeverSync` (al iniciar sesión, sin
ventana). Registro: `%USERPROFILE%\.cocina-forever\sync.log`. Quitarlo: `-Uninstall`.

### 3. Qué pasa al jugar

1. Escaneas la subasta con Auctionator, cocinas, vendes…
2. Escribes **/reload** o sales del juego: WoW guarda `Auctionator.lua`, `LibroDeSubasta.lua` y
   `CraftProfit.lua`.
3. A los pocos segundos el sincronizador sube los que cambiaron (también revisa cada minuto).
4. La web (con sesión iniciada) lo recoge en menos de 30 s, rehace el plan y la lista de la compra.
   Pulsa **🔄 Sincronizar** si no quieres esperar.
5. Después el sincronizador baja lo que calcula la web (precios habituales, recetas rentables,
   sugerencias) y lo deja en el add-on **LibroDeSubastaDatos** (`Interface/AddOns`), que Libro de
   Subasta enseña dentro del juego. El juego lo lee al entrar o con el siguiente **/reload**.
   Actívalo una vez en la lista de add-ons del juego.

Comandos a mano: `node ~/.cocina-forever/app/cocina-sync.mjs sync` (subir ya, `--force` para
todo), `status` (qué se subió y cuándo), `watch` (lo que ejecuta el arranque automático).

## Scripts

```sh
npm install
npm run dev        # Vite + local /api handlers against the live Umbral API
npm test           # auth, sync API and client, Lua reader, parsers, Auctionator scan, Libro de Subasta merge and stats, charts, filters, calculations, export, refresh
npm run typecheck
npm run build
```
