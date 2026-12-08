# Cocina Forever

Objective: web at wow.marmibas.dev that shows which WoW Forever cooking recipes are profitable and a shopping list.
Branch: `feature/cocina-forever` · Delivery: single PR · Test runner: vitest (`apps/cocina-forever`).

## Specs

- S1 Prices from Umbral Market following its rules (credit link, item links, User-Agent, one request per house per publish); `/houses` polled ~15 min, `/items` only when `updated` changes; server-side cache via cron; set letters read from `ruleset`/`label`.
- S2 Spanish names and icons from `nether.wowhead.com/forever/es/tooltip/item/{id}`, cached forever.
- S3 Iron Oven recipes (fixed list, matches wow.gg `station: 279982`), wow.gg recipe sources under unknown recipes.
- S4 CraftProfit.lua and BagBrother.lua parsed in the browser only, kept in localStorage; small Lua table reader.
- S5 Calculations: dishes per craft, recipe cost, profit, oven cost, stock days, "✨ Sugerir", outlier filter.
- S6 Layout: controls, sortable recipe table, shopping list, "📋 Copiar para Auctionator" (14 fields, no commas).
- S7 Deploy at wow.marmibas.dev (owner change); no login (owner change).

## Tasks

- T1 S1–S7 inline — app in `apps/cocina-forever`, separate Vercel project.

## Log

- L1 Owner request "Encargo: web Cocina Forever en marmibas.dev" (full text in the orchestrator task).
- L2 Owner changes: subdomain wow.marmibas.dev; login requested then dropped ("for now NO username/password is needed").
- L3 Known recipes fallback: 31 item ids until CraftProfit.lua is loaded.
- L4 Verified 2026-12-08: EU PvP = set A, Alliance house 110; Raptor Flesh (12184) minp 397 at the 14:00 UTC dump, 366 at 15:00 UTC. 29 unit tests pass.
