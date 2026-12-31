---
status: proposed
date: 2026-12-31
---

# ADR-0023: Style sample galleries live in data-root manifests and merge remote index items at run time

## Context and problem statement

Style preset cards in 快速出片 were text only, which makes it hard to choose a look by taste. We need a set of sample images per preset (for example around 20 generated locally, plus uploaded ones) with a card cover, a lightbox to browse and an admin editor to upload, replace, delete, sort and pick the cover. The local sample generator and the app run concurrently and must agree on one on-disk layout, while ADR-0021 forbids bundling or mirroring remote gallery pictures. Where do sample images and their order live, how are they served to the renderer, and how do remote style index items fit in?

## Decision drivers

- The local sample generator writes `<data root>/shoot/styles/<styleId>/manifest.json` and `images/` independently of the app build; the app must read that exact shape without a migration step and survive missing or half-written manifests.
- Sample pictures are for the user's local machine only; image bytes must never be bundled into git or the installer, and remote source terms still forbid bulk download or mirroring (ADR-0021).
- Upload, replace, delete, reorder and set-cover must be reflected immediately and must not corrupt concurrent edits.
- Ordinary users picking a style must not accidentally edit or delete files.

## Considered options

1. Bundle sample images and a manifest with the app (`resources/` or `public/`).
2. Store sample metadata inside `shoot/<batch>.json` or `settings.json`, with a separate cover field in manifest.
3. Keep one `manifest.json` and an `images/` folder per style under `<data root>/shoot/styles/<styleId>/`, treat `images[0]` as the cover, serve local files through `clover://`, and merge remote `category: 'style'` index items in the renderer without persisting them.

## Decision outcome

Chosen option: 3. Option 1 ships local machine output in the installer and violates the no-bundling rule for images; option 2 couples reusable style samples to batches or global settings and duplicates the manifest contract.

What holds:

- **Storage contract.** Each preset id (`SHOOT_STYLE_PRESETS`) maps to `<data root>/shoot/styles/<styleId>/` with `manifest.json` (`{ styleId, updatedAt, images[] }`) and `images/<imageId>.<ext>`. `images[0]` is the cover, so 设为封面 reorders rather than writing a separate `coverId` that external generators might drop. Unknown fields in `manifest.json` and entries are preserved on write (`passthrough` in `shootStyles.ts`).
- **Safe degradation and atomic writes.** Missing or malformed `manifest.json` reads as an empty list; entries pointing outside `images/` or to missing files are skipped on read. All uploaded files are validated (80 MB `MAX_IMPORT_BYTES`, `readImageHeader`, `MAX_IMAGE_EDGE`) before any write. Image files write via temp file plus `renameWithRetry`, manifests via `writeFileAtomic`, serialized per style by an in-process promise lock. Mutating IPC handlers return the full refreshed `ShootStyleSampleList` so the store updates immediately.
- **Serving and editing surface.** Six `shoot:styles-*` channels (`list`, `image`, `upload`, `delete`, `cover`, `reorder`) live beside the other 出片 channels in `main/ipc.ts`. `registerGalleryProtocol` serves picture extensions under `paths.shootStyles()`. Admin controls live only under 设置 › 功能 › 出片 › 画风样片管理, out of the normal style-picking drawer.
- **Remote style items are runtime references only.** Index items with `category: 'style'` matching a preset merge after local samples in `mergeStyleSamples` with author, licence and links. They are never written to `manifest.json`, respect 安全模式, and display through main's read-only LRU thumbnail cache (`shoot:asset-fetch` `kind: 'thumb'`), never direct origin URLs.

### Consequences

- Good: an external generator and the running app can share the folder without schema negotiations; deleting or reordering in the UI preserves generator attribution fields.
- Good: no sample picture enters git or the installer; remote items stay runtime references with credit, consistent with ADR-0021.
- Good: settings-only admin entry keeps ordinary style selection clean.
- Bad: putting a local image at the front to make it cover changes its position in the browsing order too (acceptable because cover is defined as `images[0]`).
- Bad: requires maintainer design review of the new style cards, lightbox and settings manager before merging to `main`.

## More information

- Related: [ADR-0019](0019-shoot-page-and-flat-batches.md) (`/shoot` page), [ADR-0021](0021-remote-asset-index-and-read-only-cache.md) (remote index and read-only cache).
- Reference: [shoot.md](../reference/shoot.md#style-sample-gallery) (storage, channels and UI behaviour).
- Code: `apps/desktop/src/main/services/shootStyles.ts`, `apps/desktop/src/main/services/gallery.ts`, `apps/desktop/src/renderer/src/pages/shoot/styleSamples.ts`, `StyleCoverThumb.tsx`, `StyleSampleLightbox.tsx`, `StyleSampleManager.tsx`.
