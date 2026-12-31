---
status: current
last-verified: 2026-12-31 (2792d04)
code: tools/shoot-index/, apps/desktop/src/shared/shootIndex.ts, apps/desktop/src/main/services/shootAssets.ts
---

# Shoot remote asset index

The 快速出片 page reads its asset metadata from a JSON index instead of bundling pictures or metadata in the app (ADR-0021). This reference describes the index file in `tools/shoot-index/`, the rules the app enforces before using it, and the local preview server used while the public index repository does not exist yet.

## File shape

`index.json` matches `schema.json` (JSON Schema draft 2020-12) and has five top-level keys:

- `version`: format version, currently `1`. Raise it only when an older app would misread the file.
- `updatedAt`: ISO date (`YYYY-MM-DD`) of the last change to the file.
- `allowedHosts`: hostnames the app may load thumbnails and full images from. Every item URL must use one of them; the app fails closed with `E_SHOOT_HOST` for any other host (`shootAssets.ts`).
- `sources`: source sites with `id`, `name`, `author`, `license`, `licenseUrl`, `homepage`, `rating` (`sfw` or `r18`), `notes` and `bulkDownloadAllowed: false`.
- `items`: flat list of entries, each referring to a source by `sourceId` and carrying `id`, `name`, `category` (`portrait`, `outfit`, `pose` or `style`), `thumb` and `full` HTTPS URLs, `author`, `license`, `licenseUrl`, `sourceUrl`, `rating`, `tags`, `nsfw`, `attribution`, `attributionNote`, `createdAt` and optional `facets` (dimension id to values, for example `hairLength`).

The index holds metadata only. `thumb` and `full` point at the source site's own URLs; pictures are never stored in the index repository and are never downloaded in bulk by the app.

## Cross-field rules

`tools/shoot-index/validate.mjs` (added with the offline-pack slice) checks the rules the JSON Schema cannot express: unique item and source ids, every `sourceId` resolving to a source, every picture URL using an `allowedHosts` host, `nsfw` matching `rating === 'r18'`, and a non-empty `attributionNote` when `attribution` is true.

## Where the app reads it

`apps/desktop/src/shared/shootIndex.ts` defines the default chain: GitHub Raw (`https://raw.githubusercontent.com/Bozhu12/mossstudio-shoot-index/main/index.json`) and its jsDelivr copy. `MOSSSTUDIO_SHOOT_INDEX_URL` overrides the whole chain, for example to point at the local preview server. `main/services/shootAssets.ts` fetches the index in main with a 15 s timeout, validates it with zod, caches the last valid copy under `<data root>/cache/shoot-index.json` with its URL, ETag and fetch time, and serves it to the renderer through `shoot:asset-index` (ADR-0021). Pictures load from the whitelisted source hosts at run time; thumbnails go through main's LRU cache and `clover://`, never a direct renderer fetch.

## Local preview server

`tools/shoot-index/serve.mjs` is a read-only loopback server for editing and previewing the index while the public index repository is not published:

```bash
node tools/shoot-index/serve.mjs [--host 127.0.0.1] [--port 18443]
MOSSSTUDIO_SHOOT_INDEX_URL=http://127.0.0.1:18443/index.json pnpm dev
```

It serves `GET /index.json` and `GET /schema.json` only (405 for other methods, 404 for other paths) with an ETag and `304 Not Modified` support matching the app's cache contract. Every request re-reads the file, so editing `index.json` and pressing 重新加载 in the drawer picks up the change. It never serves, proxies or caches pictures.
