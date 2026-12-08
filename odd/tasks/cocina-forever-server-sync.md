# Cocina Forever server sync

Objective: the player's PC uploads its WoW SavedVariables automatically to wow.marmibas.dev; the owner logs in to see them.
Branch: feature/cocina-forever-server-sync · Delivery: single PR (owner approved publishing) · Runner: vitest (`npm test` in apps/cocina-forever).

## Specs

- S1 Owner request: "quiero que desarrolles un sistema para que no haga falta que haga yo nada manual. quiero que por medio de estar hablando con la ia en mi pc tu te encargues de forma automática de actualizar todos los documentos en la web en base a lo que tenga el pco"
- S2 Owner choice: "quiero subirlo al servidor con contraseña"
- S3 Sync client (Node, macOS + Windows): config outside the repo (~/.cocina-forever/config.json); `watch` (debounced, gzip), `sync`, `status`; MCP stdio server with tools `sincronizar_ahora`, `estado`, `que_cocinar`; launchd installer and Windows Task Scheduler script.
- S4 POST /api/sync with Bearer COCINA_SYNC_TOKEN: server-side parsing with the existing parsers; stores known recipes per character, the Auctionator scan reduced to cooking ids, and the merged Libro de Subasta (uid dedupe, else composite key; an emptied file never deletes history). No raw files kept.
- S5 Login: single user from COCINA_USER / COCINA_PASSWORD_HASH (scrypt), signed httpOnly Secure SameSite=Lax session cookie (COCINA_SESSION_SECRET), rate limit, constant-time compare. GET /api/me/* protected.
- S6 Web: public page unchanged; "Entrar" button; logged in → loads synced data, refreshes every ~30 s and on focus, shows "Sincronizado HH:MM" per source; local files still work.
- S7 README section in Spanish for the owner; tests for auth, sync merge, storage adapter, client discovery/debounce, MCP handlers.

## Tasks

- T1 S4-S5 server (auth, store, sync, me, suggest) · inline
- T2 S6 web login + synced data · inline
- T3 S3 sync client + MCP + autostart · inline
- T4 S7 docs, deploy, first sync from this Mac · inline

## Log

- L1 2026-12-08 Task dispatched with the owner's request quoted in S1-S2.
- L2 Storage: Vercel Blob private store `cocina-forever-sync` (one JSON document, ETag optimistic concurrency).
- L3 2026-12-08 Owner (verbatim): "al final la idea base ya lo sabes. quiero que esté todo más o menos automatizado y que simplemente dándole a sincronizar o pidiéndole cosas a la ia pueda saber qué es lo que tengo que terminar cocinando". Coordinator adds: explicit "Sincronizar" (MCP tool, CLI, web button that re-fetches and shows the PC's last upload with a hint when stale); que_cocinar returns dishes + crafts, shopping list with quantities and where, spend, profit, price source and scan time, and the Auctionator import text, using the owner's saved settings; a sales-stats tool; web settings saved server-side while logged in.
- L4 2026-12-08 Owner correction (verbatim): "pero lo que quiero es que se sincronice solo y que lo que tenga que cocinar lo vea directamente en la web, no que me lo diga la ia". No MCP, no AI tools. Web logged in: plan and shopping list computed automatically when synced data loads/changes (✨ Sugerir logic, saved settings), manual "Hacer" edits kept until new data, "Plan actualizado HH:MM (datos de tu PC HH:MM)"; "Sincronizar" button = manual refresh + stale-PC warning; settings saved server-side.
