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

`CraftProfit.lua` (known recipes) and `BagBrother.lua` (bags and bank) are read in the
browser with a small Lua table reader and kept in `localStorage`. They are never uploaded.

In Chrome and Edge (desktop) the owner can grant read access to the WoW `WTF` folder once
(File System Access API). The directory handle is kept in IndexedDB, and **🔄 Actualizar**
re-reads `WTF/Account/<account>/<realm>/<character>/SavedVariables/CraftProfit.lua` and
`WTF/Account/<account>/SavedVariables/BagBrother.lua` after a `/reload`. The install folder,
`WTF/Account`, an account folder or a `SavedVariables` folder are accepted too. With several
characters, the one in the character selector is read. `Auctionator.lua` is only detected for
now (price reading pending). Firefox, Safari and mobile keep drag-and-drop only.

## Tutorial

The header's **❓ Cómo se usa** button opens a six-step `<dialog>`. It opens by itself on the
first visit; closing it stores `cocina-forever:tutorial-seen` in `localStorage`.

## Environment

| Variable      | Required | Purpose                                                        |
| ------------- | -------- | -------------------------------------------------------------- |
| `CRON_SECRET` | optional | When set, `/api/refresh` only accepts Vercel's cron requests. |

## Scripts

```sh
npm install
npm run dev        # Vite + local /api handlers against the live Umbral API
npm test           # Lua reader, parsers, WTF folder discovery, calculations, Auctionator export, refresh logic
npm run typecheck
npm run build
```
