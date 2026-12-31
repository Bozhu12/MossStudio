---
status: proposed
date: 2026-12-31
---

# ADR-0021: Remote asset index and read-only runtime cache pipeline

## Context and problem statement

快速出片 offers portraits, outfits, poses and styles from public galleries, but the source sites forbid bulk downloading, automatic collection, redistribution, rehosting and mirroring. Pictures must stay on the source hosts and load one at a time when a person opens or selects them, while a licence or an entry may need to change or be withdrawn without an app release. Where does the asset metadata live, how does main fetch pictures under those terms, and how do cached thumbnails reach the renderer without tainting a canvas?

## Decision drivers

- Pictures must never be bundled in the installer, the repository, a project file or an export, and no source is downloaded in bulk.
- Licence, attribution and withdrawal metadata must be updatable without shipping an app release.
- Only hostnames named by the index may be contacted for pictures; a typo or a misconfigured entry must fail closed.
- The renderer should not fetch third-party images directly: a directly loaded `<img>` taints the canvas that composes reference sheets and exports.
- Offline starts should still show the last known asset list and already cached thumbnails, clearly marked as possibly out of date.
- The cache is read-only from the app's point of view and bounded by a user setting; it is never exported or packed into projects.

## Considered options

1. Bundle a fixed set of pictures and metadata into the installer.
2. Let the renderer load `<img src="https://...">` straight from each source host and keep metadata in app code.
3. Publish metadata in a separate index repository, fetch it in main with a mirror chain, ETag and a six-hour cache; fetch allowed thumbnails into an LRU cache under the data root, import originals into project assets, and serve cached pictures through `clover://local?path=`.
4. Run a background synchroniser that mirrors whole sources into the data root.

## Decision outcome

Chosen option: 3. Option 1 and option 4 redistribute or mirror pictures, which the source terms forbid. Option 2 cannot guarantee the host whitelist, fails offline and taints canvases that read images back.

What holds (as built in this slice):

- **Metadata index.** The index is plain JSON matching the format in `tools/shoot-index/` (`version`, `updatedAt`, top-level `allowedHosts`, `sources[]` with `bulkDownloadAllowed: false`, flat `items[]` referring to a source by `sourceId`). Main validates the shape and cross-field rules (unique ids, known `sourceId`, `nsfw` agreeing with `rating`) before using or caching it. The default URL constants live in `apps/desktop/src/shared/shootIndex.ts`: GitHub Raw (`https://raw.githubusercontent.com/Bozhu12/mossstudio-shoot-index/main/index.json`) and its jsDelivr equivalent. `MOSSSTUDIO_SHOOT_INDEX_URL` overrides the whole chain; after the index repository exists only this constant (or the environment variable) needs changing.
- **Index fetching and caching.** `main/services/shootAssets.ts` tries jsDelivr and GitHub Raw and then the GitHub mirrors from `main/services/network.ts` (`githubMirrorChain` + `applyGitMirror`); direct network mode keeps GitHub Raw only. Every request uses `AbortSignal.timeout` (15 s for the index, 30 s for pictures). The last valid index is stored with its URL, ETag and fetch time in `<data root>/cache/shoot-index.json`, outside the folder served to the renderer. Freshness is bound to the source URL: the cached copy is reused for at most six hours only while the URL it was actually fetched from is still one of the current candidates (`shootIndexCandidates`: jsDelivr → GitHub Raw → GitHub mirrors, or the single `MOSSSTUDIO_SHOOT_INDEX_URL` override). Changing the override, repository URL, network mode or mirror set so the cached URL leaves the chain makes the cache not fresh and forces an immediate refetch; after the six-hour window a refresh is revalidated with `If-None-Match`. If every candidate fails, the last valid copy is returned with `stale: true` and the error instead of failing, even when its URL is no longer in the chain.
- **Host whitelist.** Thumbnail and full URLs must be `https:` and their hostname must be listed in the index's `allowedHosts`; anything else fails with `E_SHOOT_HOST` before a request is made.
- **Thumbnail cache.** Thumbnails land in `<data root>/cache/shoot-assets/thumbs/<sourceId>/<assetId>.<ext>` via a temp file and rename. Files are validated with the existing image header reader; a corrupted cached file is deleted and fetched again. A cache hit refreshes the file's mtime; when the folder exceeds `Settings.shootAssetCacheMb` (default 256 MB), least recently used files are evicted until it fits, never deleting the file just written. The cache is read-only for the rest of the app.
- **Originals.** `shoot:asset-fetch` with `kind: 'full'` downloads the original once (30 s timeout, capped by `MAX_IMPORT_BYTES`) and calls `importImageBytes(projectId, bytes)`, which stores it under a content hash in the project's assets; repeated imports of the same bytes map to the same file. After that the task request no longer depends on the remote URL.
- **Serving through `clover`.** `registerGalleryProtocol` in `main/services/gallery.ts` allows picture files under the shoot cache folder in addition to gallery roots and project assets, so thumbnails use the existing `clover://local?path=` URL with `access-control-allow-origin: *` and `crossOrigin="anonymous"`; no new custom scheme is introduced. `shoot:asset-fetch` returns the local path and that `clover://` URL.
- **IPC surface.** `shoot:asset-index` returns `{ index, stale, fetchedAt, error? }`; `shoot:asset-fetch` takes `{ sourceId, assetId, projectId, kind? }` (default `thumb`) and returns `{ kind, path, url, width?, height?, cached }`. Batch persistence (`shoot:list` / `shoot:save` / `shoot:delete`) lives in `main/services/shoot.ts` and stores full batches under `<data root>/shoot/<id>.json`; main only persists and never changes task state.

### CC0 offline pack (added 2026-12-31)

**Only the CC0 1.0 subset may be mirrored locally, as an opt-in self-use offline pack.**

Why only this subset: the source terms were checked on 2026-12-31. ギア (ai-costume-gallery.pages.dev / ai-costume-anime-gallery.pages.dev) forbids «一括でダウンロードすること（ツール等による自動取得を含む）», redistribution, reposting and mirroring; CharaDB forbids redistributing, reposting or reselling the images; the anhao pose library is licensed for personal study / AI reference only and forbids repacking or paid distribution. Only two sources carry CC0 1.0: anhao portraits (1,499 entries, `ai-pose-gallery.anhao.app/guide`) and Shisei Chinese historical costumes (57 entries, `github.com/wquguru/shisei/blob/main/LICENSE-images`; the repository root `LICENSE` is Apache-2.0 and covers code only, while `images/` and `data/` are dedicated to CC0 1.0, and the site asks for source credit). That is 1,556 entries. On this machine the real local download measured 304,893,576 B (≈ 290.8 MiB) of originals plus 28,258,650 B (≈ 26.9 MiB) of thumbnails — 333,152,226 B (≈ 317.7 MiB) total on disk, read from `manifest.jsonl` after downloading all 1,556 entries (not the E2E mock value `bytes: 248_500_000`). The other 4,606 entries stay remote-reference only; there is no bulk-crawl entry point for them.

What holds (as built):

- **Dual licence gate.** `shared/shootIndex.ts` hard-codes the two allowed source ids with their licence evidence (`SHOOT_MIRROR_SOURCES`, `SHOOT_MIRROR_LICENSE = 'CC0-1.0'`), never a fuzzy licence match. `main/services/shootMirror.ts` requires both the whitelist id and that the index/catalog source declares `CC0-1.0` (`isMirrorSourceAllowed` / `assertMirrorSourceAllowed`). Requesting any other source fails with `E_SHOOT_MIRROR_LICENSE` before any request is made, and `findMirroredAssetFile` refuses non-CC0 ids even if a file exists on disk. `tools/shoot-index/schema.json` and `validate.mjs` document and enforce the same licence rule on the index.
- **Storage and layout.** The pack lives only under the user's own data root: `<data root>/shoot-mirror/<sourceId>/{thumb,full}/<assetId>.<ext>`, plus `manifest.jsonl` (one JSON line per file: `sourceId`, `assetId`, `kind`, `file`, `url`, `etag`, `bytes`, `sha256`, `fetchedAt`, `license`) and `catalog/portrait-zh.json` + `catalog/costume-shisei-zh.json`. Only those two CC0 catalog JSON files are saved. The pack never enters the repository, installer, project assets export or any share artefact, and the app offers no export or copy UI for it.
- **Polite downloader.** Every source image has a thumb and a full job; concurrency is capped at 4, request starts are serialized so the gap is at least 150 ms, and every request has a timeout and `user-agent: MossStudio`. A run is resumable: a file whose manifest entry exists and whose local size matches is skipped; a failed file leaves `<target>.tmp` for the next attempt and the run reports an error while keeping the rest. The size cap is `Settings.shootMirrorLimitMb` (default 512 MB); crossing it stops the run and keeps what already fit. Start/pause/cancel/clear are separate operations, and clear deletes the whole `shoot-mirror` folder.
- **Offline metadata and images.** `fetchShootAssetCatalog` falls back to the saved CC0 catalogs with `fallback: 'offline'` when the origin is unreachable, so the drawer still lists all 1,556 CC0 entries offline; items are annotated `offlinePack: true` only when their full picture is in the pack and `Settings.shootOfflinePackEnabled` is on. Non-CC0 items (from the cached full catalog or bundled fallback) stay listed as 需联网. `fetchShootAsset` checks the mirror before the network for both `thumb` and `full` (a mirrored original is still imported through `importImageBytes` into project assets), and `clover://` serves picture extensions under `shoot-mirror` so canvases stay untainted. The renderer labels every remote card 离线包内 or 需联网, and 设置 › 功能 › 出片 › CC0 离线包 exposes the switch, one-click download, pause/resume/cancel, clear, downloaded count and disk usage.
- **Default off.** `Settings.shootOfflinePackEnabled` defaults to `false`; turning it on only enables using (and downloading) the CC0 pack. The existing LRU thumbnail cache, host whitelist and runtime-reference behaviour are unchanged for every other source.

### Planned

- The separate repository `Bozhu12/mossstudio-shoot-index` still has to be created and populated from `tools/shoot-index/`; until then the default URL returns 404 and the UI shows the index load error. Switching repositories or branches is a one-line change to `SHOOT_INDEX_URL` or the `MOSSSTUDIO_SHOOT_INDEX_URL` environment variable.
- SFW filtering and the age gate live in the renderer; the index carries `rating` and `nsfw` so both can derive from it.

### Consequences

- Good: no picture is redistributed by the app or packed into a release; taking an entry down or fixing a licence is an index commit picked up on the next refresh.
- Good: a canvas can read cached thumbnails back without tainting because all pictures arrive through main and `clover`.
- Good: offline starts keep the last list and cached thumbnails, marked stale; a broken cache self-heals on the next fetch.
- Bad: the first thumbnail of an asset needs a network round trip and the UI must show an offline placeholder for uncached items.
- Bad: the index itself is trusted to define `allowedHosts`; the whitelist protects against typos and stray URLs, not a compromised index repository, so changes there need review.

## More information

- Related: [ADR-0019](0019-shoot-page-and-flat-batches.md) (the `/shoot` page), [ADR-0020](0020-batch-policy-and-task-snapshots.md) (frozen task requests and credits).
- Code: `apps/desktop/src/shared/shootIndex.ts`, `apps/desktop/src/main/services/shootAssets.ts`, `apps/desktop/src/main/services/shootMirror.ts`, `apps/desktop/src/main/services/shoot.ts`, `apps/desktop/src/main/services/gallery.ts`, `apps/desktop/src/main/ipc.ts`, `apps/desktop/src/main/lib/paths.ts`.
- Index format and operating rules: `tools/shoot-index/` (`schema.json`, `index.json`, `validate.mjs`) and `docs/reference/shoot-asset-index.md` (delivered with the index slice).
- CC0 offline pack reference: `docs/reference/shoot.md` (§ CC0 offline pack) and the unit tests in `apps/desktop/test/main/shoot/shootMirror.test.ts`.
