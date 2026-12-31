---
status: current
last-verified: 2026-12-31 (7542b1c)
code: apps/desktop/src/renderer/src/pages/shoot/, apps/desktop/src/renderer/src/pages/Shoot.tsx, apps/desktop/src/shared/shoot/, apps/desktop/src/main/services/shoot.ts, apps/desktop/src/main/services/shootAssets.ts, apps/desktop/src/main/services/shootCatalog.ts, apps/desktop/src/main/services/shootStyles.ts
---

# 快速出片 (shoot page)

快速出片 (`/shoot`) expands portraits, outfits, poses and styles into one flat batch of engine jobs that do not carry `canvasId`, so the board's per-branch rules never block a batch. Main only persists batch documents and fetches remote asset metadata and pictures; the renderer's Zustand store and queue runner own task states. Asset pictures are never bundled with the app: metadata is mapped at run time from the reference site's public JSON files (pose/portrait and four costume sources) into the existing index shape, cached under the data root, and pictures load one by one from their source hosts at run time. The 26-entry curated index stays bundled as the last offline fallback.

## Turning the page on and using it

The page sits behind `Settings.shootEnabled`, which defaults to `false` ([ADR-0019](/docs/decisions/0019-shoot-page-and-flat-batches.md)). While it is off, the Rail hides 出片 and unknown `/shoot` links fall back to `/studio`. Turn 出片 on in 设置 › 功能; that also opens 设置 › 功能 › 出片 (`ShootSettings`) for concurrency, cache cap and 安全模式.

Once on, pick in 设置 › 功能 › 出片 or open `/shoot` from the Rail:

1. Pick assets on four horizontal strips: 人像, 服装, 姿势 and 风格. 风格 starts with `realistic` (写实人像写真) already selected, 姿势 is optional, 草稿模式 starts on, and 同时画 starts from `Settings.shootConcurrency` (default 2).
   - 选人像 / 选服装 / 选姿势 / 选风格 opens the right-hand 素材库 sheet (`AssetDrawer`) for that category. A category capsule row switches between 人像, 服装, 姿势 and 风格. Under 人像 / 服装 / 姿势 a horizontally scrolling secondary-category strip shows facets derived from the real catalog fields with their item counts (人像: 发长 / 分区 / 发型; 服装: 分类 / 来源; 姿势: 视角 / 体系 / 体位); clicking a chip filters the grid and clicking again clears it. The search box matches across name, tags, hairstyle, pose description, costume source/season and English keywords, stacking with the selected secondary category. The grid renders `CATALOG_PAGE_SIZE` (60) cards first and loads the next batch when the sentinel nears the bottom (`IntersectionObserver`), with 「共 N 条 / 已显示 M 条」 shown above it.
   - 上传 on 人像 and 服装 imports local files through `studio:import-image` into the 出片 project assets. 随机捏人 adds a text-only portrait built from `APPEARANCE_WORD_BANK`.
   - 姿势 accepts a pose reference picture (a soft prompt cue in phase 1, never a control net) and a one-line description typed into 姿势描述 (press Enter to add).
   - Hover a selected thumbnail on a strip to press 换一个 (swaps to another item from the same category) or 移除. 高级 on the combo row holds 每组份数 (1/2/4/8 via `SHOOT_COPIES`), 出图尺寸, 参考强度 (slider 0.5–1.5, default 1) and 补充描述. With an engine that reports `vision_guidance` (`features.visionGuidance`), `taskRequest` in `submit.ts` sends `portraitStrength` as `vision_references.weight` (`plain + w * (with_images - plain)`: below 1 weakens, above 1 strengthens, engine range 0–2; 1.0 omits `weight` to avoid the extra cond pass). Without `vision_guidance`, `weight` is omitted and a note explains it draws at default strength.
2. Read 共 N 张 on the combo row. The N comes from `combinationTotal` in `shootStore.ts`; `expandRecipe` from `@shared/shoot` expands portrait-first (portrait → outfit → pose → style → copies), skipping empty outfit or pose axes, deduplicating by asset id or local path, and refusing more than `MAX_BATCH_TASKS` (64) tasks. Above `SOFT_BATCH_TASKS` (24) a non-blocking time notice appears.
3. Press 开始出片（N 张） (or 1-click 随机一组). Each press starts a new batch and leaves older batches untouched. Shortest path: pick a portrait, pick an outfit, press 开始出片（N 张）.

## What happens while a batch runs

- The runner in `useShootQueue.ts` (`createShootQueueRunner` / `useShootQueue`) calls `saveNewShootBatch` first. That first `shoot:save` omits `id` so main's `saveShootBatch` assigns the batch id; the store then stores `ShootBatch.id` and every later save sends that id. Saves are throttled by `SHOOT_SAVE_THROTTLE_MS` (800 ms).
- The sliding window sends `nextToSubmit(batch, shootConcurrency)` tasks to `/api/engine-jobs` through `postEngineJob` (`lib/engineJobSubmit.ts`). In-flight (`sending` + `running`) tasks stay within `min(6, shootConcurrency + 2)` (`inFlightLimit` in `@shared/shoot`). Bodies built by `taskRequest` in `submit.ts` carry `projectId` and `canvasTitle` (`出片 · …`), never `canvasId` or `canvasLineage`. `resolveBundle` (`studio/readiness.ts`) resolves the installed model bundle (preferred bundle from `localStorage` or the recommended installed bundle), `profileFor` (`studio/defaults.ts`) maps steps to `dmd8` (draft, 8 steps) or `base` (full, 20 steps), and `randomSeed` draws a new seed per attempt.
- `useShootQueue` subscribes to `Events.job` (`event:job`) and folds each `JobRecord` into its task via `applyJobToBatch`. Task cards in `TaskCard.tsx` show `排队中`, `正在画` (with a `ProgressBar`), `N 秒后重试` (waiting for backoff, `retryDelay(attempts)` from `@shared/batchPolicy`, up to `MAX_ATTEMPTS` = 3), `完成`, `失败` and `已取消`. `retryCountdownSeconds` in `logic.ts` computes `N` from `retryAt` against `Date.now()` at render time, clamped to `[1, retryDelay(attempts)]` seconds, so the first frame of `waiting` never shows a mount-time snapshot.
- 暂停 stops sending new tasks and lets current engine jobs finish naturally (`画完当前的 X 张后停下`); 继续 resumes. 全部取消 asks in a `ConfirmDialog`, marks `queued` and `waiting` cancelled at once, and sends `jobs:cancel` for running jobs; completed pictures stay. 再来一张 on a done card, or 重试 on a failed/cancelled card, re-queues that single task with fresh attempts.
- Restart recovery calls `shoot:list` and `jobs:list`, applies `reconcile(batch, jobs, true)` once, and then resumes active batches. A `running` or `sending` task with no matching `jobId` in the full job list is treated as a failed run and waits for retry (`找不到这次生成的记录`).
- Queue and results share one grid (`QueuePanel.tsx`) grouped by portrait, so the first portrait's matrix finishes first. Finished cards support ❤ 保留 (`task.kept`, persisted), 再来一张, 看大图 (global `ImageLightbox`) and 发送到画板 (`requestStudioReuse` with `useAs: 'start'`, which opens `/studio` with the picture as a new canvas's 起始图).

## Where assets come from and the IPC contract

Remote assets come from `Ipc.shootAssetIndex` (`shoot:asset-index`, optional `{ force?: boolean }`), which main's `fetchShootAssetCatalog` answers with `ShootAssetIndexResponse`:

- `index` is `ShootAssetIndex` (`shared/types.ts`): `version`, `updatedAt`, `allowedHosts: string[]`, `sources: ShootAssetIndexSource[]` (`id`, `name`, `author`, `license`, `licenseUrl`, `homepage`, `rating`, `notes`, `bulkDownloadAllowed`) and flat `items: ShootAssetIndexItem[]` (`id`, `sourceId`, `name`, `category`, `thumb`, `full`, `author`, `license`, `licenseUrl`, `sourceUrl`, `rating`, `tags`, `nsfw`, `attribution`, `attributionNote`, `createdAt`, optional `facets`). It matches `tools/shoot-index/schema.json`; `apps/desktop/resources/shoot-index.json` is the bundled 26-entry copy.
- **Runtime full catalog:** `main/services/shootCatalog.ts` maps the six public JSON files (`pose-zh.json`, `portrait-zh.json`, `costume-zh.json`, `costume-anime-zh.json`, `costume-gia-anime-zh.json`, `costume-shisei-zh.json`) using their real fields. Outfits split into four sources by the real `source` field: `gia-costumes` (ギア 写实), `gia-anime-costumes` (ギア 动漫), `shisei-costumes` (Shisei 中国历代, CC0-1.0) and `charadb-costumes` (たき AI · CharaDB). `allowedHosts` covers `ai-pose-gallery.anhao.app`, `ai-costume-gallery.pages.dev`, `ai-costume-anime-gallery.pages.dev` and `charadb-2fi.pages.dev`. The mapped catalog is cached for six hours in `<data root>/cache/shoot-catalog.json`; nothing is written to the repository and no picture is downloaded by the metadata fetch. Items are deduplicated against the bundled 26 entries by `sourceId + category + picture file name`.
- `stale: boolean`, `fetchedAt: string`, `error?: string` and `fallback?: 'cache' | 'bundled'` mark an offline answer. Origin failure serves the cached full catalog plus bundled entries (`fallback: 'cache'`, 「素材列表已过期」 notice with 重新加载), or the bundled 26 entries only when no cache exists (`fallback: 'bundled'`, notice says it is the bundled fallback and not the real catalog size, with 重试 calling `shoot:asset-index` with `{ force: true }`). Both retry buttons force a refresh.
- **Safe mode ratings:** poses in 全身单人・性感系 / 双人缠绵 and categories 性感・大胆系 / 挤胸・强调事业线系, plus outfits in 内衣・睡衣 / 性感穿搭 or marked 敏感, carry `rating: 'r18'` / `nsfw: true` and stay hidden while 安全模式 is on.

`Ipc.shootAssetFetch` (`shoot:asset-fetch`) takes `{ sourceId, assetId, projectId, kind?: 'thumb' | 'full' }` (validated by `schemas.shootAssetFetch`) and answers `ShootAssetFetchResult`:

- `kind: 'full'` returns `{ kind: 'full', path, url, width?, height?, cached }` where `path` is the local file imported into the project's assets. `shootStore` writes `path` to the chosen asset's `localPath` before enqueueing (`task.request` paths stay inside project assets for main's image-root validation). While `localPath` is not yet present, a pending `fetchingKeys` counter disables 开始出片 and shows 「正在下载选中的素材原图」. A failed fetch removes the asset again and shows 「素材下载失败，请检查网络」.
- `kind: 'thumb'` (default) returns the cached thumbnail path (`<data root>/cache/shoot-assets/thumbs/...`) and a `clover://local?path=...` URL in `url`. Drawer thumbnail cards (`CachedAssetThumb` in `AssetDrawer.tsx`) request it through `shootStore.requestThumbs` only when the card enters (or nears, `rootMargin: 120px`) the viewport via `IntersectionObserver`, capped at `SHOOT_THUMB_CONCURRENCY` (4) concurrent IPC calls, and cache the resulting `clover://` URLs in `thumbUrls` by `thumbKeyOf(sourceId, assetId)`. `<img>` renders only that cached local URL (`crossOrigin="anonymous"`); failures show a placeholder and never fall back to `item.thumb` directly, so `allowedHosts`, main's read-only LRU cache and canvas CORS safety all stay in force. Selected strip thumbnails and the asset detail lightbox likewise use project-local `localPath` via `cloverUrl` or cached thumbnails, never direct origin URLs.

Other batch channels: `shoot:list` (`Ipc.shootList`) returns `ShootBatch[]`, `shoot:save` (`Ipc.shootSave`, `shootBatchSaveSchema`) returns the saved `ShootBatch` (and rejects an unknown `id` with `E_NOT_FOUND`), and `shoot:delete` (`Ipc.shootDelete`, `{ id }`) returns `true`.

## Licence policy and age gate

- Attribution before selection: the 素材库 sheet opens with a notice explaining that pictures are referenced from public galleries at run time, credited in the UI, and never bundled or mirrored. Every remote card carries a source badge and an `作者 · 许可` line; 详情 shows source, author, license link, `attributionNote`, the original page link and 「本软件在运行时引用该图，不随软件分发」.
- `/shoot/credits` (`CreditsPage`, linked from the page header, drawer footer and 设置 › 功能 › 出片) lists every `index.sources` entry with its author, license name and link, homepage, notes and `bulkDownloadAllowed`. It also states the app's practice for each source's terms:
  - anhao portrait library (CC0 1.0): free to use one picture at a time as a generation reference, credit appreciated but not required.
  - anhao pose library (`AI-Reference-Only`): free for personal study and AI generation reference; resale or paid distribution is forbidden.
  - ギア 写实服装 / ギア 动漫服装 (`AI-Reference-Only`): free for AI generation reference, credit optional; bulk download, redistribution, mirroring and reposting are forbidden.
  - Shisei 中国历代 (`CC0-1.0`): AI-generated historical costume reference, attribution requested by the author.
  - CharaDB 二次元 (CharaDB image terms, not MIT/CC0): free to use without credit, but no redistribution/repost/resale of the images, no real people or minors, and the base model terms also apply.
  - All sources are referenced one picture at a time at run time; the app never bulk-downloads or mirrors them.
- Generated images do not burn an attribution watermark. The credits for every asset used by a task are frozen into `ShootTask.credits` at enqueue time and shown on the card's detail line.
- Safe mode (`Settings.shootSfwOnly`, default `true`) hides items and sources whose `rating` is `r18` or `nsfw: true`, in both the drawer and store selection helpers (`canUseAsset`). Turning 安全模式 off opens `AgeGate` (「部分素材仅适合成年人。请确认你已满 18 岁。」). Only 我已满 18 岁 persists `shootAdultConfirmed: true` together with `shootSfwOnly: false`, and the drawer also requires `shootAdultConfirmed === true && shootSfwOnly === false` before showing r18 items.

## Style sample gallery

Each style preset card in 素材库 › 风格 (`AssetDrawer`) shows a cover thumbnail above its name and prompt, with a `N 张样片` count on the bottom row. When a preset has no samples, the card shows a non-clickable placeholder reading 暂无样片 and selection by its text card still works. The lightbox and the cover thumbnail read the same `shootStore.styleSamples` cache.

### Sources and storage on disk

- Local samples live under `<data root>/shoot/styles/<styleId>/` (`MOSSSTUDIO_DATA` when set), managed by `main/services/shootStyles.ts`:
  - `manifest.json` has `{ "styleId": "<preset id>", "updatedAt": "<ISO time>", "images": [{ "id": "img-0001", "file": "images/img-0001.png", "source": "generated|uploaded|remote", "author": "…", "license": "…", "attributionNote": "…", "createdAt": "YYYY-MM-DD" }] }`. This is the contract shared with the external local sample generator; extra top-level or per-entry fields are preserved on rewrite (`passthrough`).
  - Image bytes sit in `images/<imageId>.<ext>` (`png`, `jpg`, `jpeg`, `webp`). They never enter the repository or the installer package, and remote images are never downloaded into this folder.
  - The first entry `images[0]` is the cover. 设为封面 moves that entry to index 0 instead of adding a separate `coverId` field, so external generators that only write `styleId`/`updatedAt`/`images` stay compatible.
  - Reads degrade instead of throwing when `manifest.json` is missing, has broken JSON or fails validation: the card falls back to 暂无样片 (or remote samples if any exist). Entries whose `file` escapes `images/` (for example `../` paths or non-picture extensions) or whose file is missing on disk are skipped.
- Remote style samples: `index.items` with `category: 'style'` that match a preset (`item.id === styleId` or a tag equal to `styleId` or the preset's Chinese label) are merged after local samples in the renderer (`mergeStyleSamples` in `pages/shoot/styleSamples.ts`), carrying `author`, `license`, `licenseUrl`, `sourceUrl` and `attributionNote` and a `远端图库` badge. They respect 安全模式, are **never written into `manifest.json`**, and their thumbnails load only through `shoot:asset-fetch` (`kind: 'thumb'`, the bounded LRU cache under `<data root>/cache/shoot-assets/`, never a direct origin `<img>` URL). Local sample files load via `clover://local?path=...`; `registerGalleryProtocol` in `main/services/gallery.ts` allows picture extensions under `paths.shootStyles()` in addition to the shoot thumb cache. Remote samples are runtime references only with attribution, never bulk-downloaded or mirrored (ADR-0021 and ADR-0023).

### Thumbnail and lightbox behaviour

- `StyleCoverThumb.tsx` loads the manifest list per preset and renders its `<img>` only once the card nears the viewport (`IntersectionObserver`, `rootMargin: 120px`), reusing the lazy pattern from `CachedAssetThumb`. Remote covers only request the single cover's cached thumbnail, never all samples.
- Clicking a cover opens `StyleSampleLightbox.tsx` over the drawer (clicking the card text still toggles style selection). It supports 上一张 / 下一张 buttons and the left/right overlay buttons, keyboard `←` / `→` (wrapping), Esc to close the lightbox without closing the drawer, and shows `第 n / N 张`. Adjacent images are preloaded and pre-decoded (`new Image()` + `decode()`) and the active `<img>` uses `decoding="sync"` so stepping through cached samples does not stutter. The lightbox shows author, licence, remote attribution links and a 选用「…」画风 action.

### Admin editing entry

- Entry: 设置 › 功能 › 出片 › 画风样片管理 › 管理样片 (`ShootSettings.tsx` → `StyleSampleManager.tsx`). It sits only in settings so ordinary users picking a style never hit edit controls by accident.
- Operators can pick a preset from the dropdown, then:
  - 上传样片: opens a native file dialog (`png`, `jpg`, `jpeg`, `webp`), validates size (`MAX_IMPORT_BYTES` = 80 MB) and image header (`readImageHeader`, `MAX_IMAGE_EDGE`) before writing anything (all-or-nothing validation), writes files atomically to `images/` and updates `manifest.json` via temp-file rename (`writeFileAtomic` + `renameWithRetry`) under a per-style lock. New files get sequential `img-NNNN` ids and `source: 'uploaded'`.
  - 设为封面 (moves entry to index 0), 上移 / 下移 (adjacent swap, boundary buttons disabled), 替换 (replaces a local entry's image file in its current position), 删除 (`ConfirmDialog`, deletes both manifest entry and local image file).
  - Every mutating IPC returns the full updated `ShootStyleSampleList`; the store writes it straight into `styleSamples[styleId]`, so both the manager and the style card cover reflect changes immediately.

### Style sample IPC channels

All channels are declared in `shared/channels.ts`, validated by `shared/schemas.ts` (`toResult` maps zod failures to `BAD_REQUEST` and service errors to their `E_*` code), and registered in `main/ipc.ts`:

| Channel | Payload | Result |
| --- | --- | --- |
| `shoot:styles-list` (`Ipc.shootStylesList`) | `{ styleId }` | `ShootStyleSampleList` (`{ styleId, updatedAt, images: ShootStyleSample[] }`, local entries with `path` and `clover://` `url` including `&v=<mtime>` cache buster) |
| `shoot:styles-image` (`Ipc.shootStylesImage`) | `{ styleId, imageId }` | `ShootStyleImageReply` (`{ path, url, width?, height? }`), or `E_NOT_FOUND` |
| `shoot:styles-upload` (`Ipc.shootStylesUpload`) | `{ styleId, paths?: string[], replaceImageId?: string }` (`paths` omitted/empty opens file dialog; canceled dialog returns current list) | `ShootStyleSampleList` after import; `E_INPUT_PATH`, `E_IMAGE_FORMAT` or `E_IMAGE_TOO_LARGE` on invalid files |
| `shoot:styles-delete` (`Ipc.shootStylesDelete`) | `{ styleId, imageId }` | `ShootStyleSampleList`, or `E_NOT_FOUND` |
| `shoot:styles-cover` (`Ipc.shootStylesCover`) | `{ styleId, imageId }` | `ShootStyleSampleList` with `imageId` first, or `E_NOT_FOUND` |
| `shoot:styles-reorder` (`Ipc.shootStylesReorder`) | `{ styleId, imageId, direction: 'up' \| 'down' }` | `ShootStyleSampleList`, or `E_NOT_FOUND` |

`styleId` must match `^[a-z0-9]+(?:-[a-z0-9]+)*$` and `imageId` `^[A-Za-z0-9][A-Za-z0-9_-]*$`. UI changes in this slice require maintainer design review (ADR-0023).

## Not built yet

Pose control adapters (depth / skeleton control) and in-page 精修 (hires re-run) of selected pictures are out of phase 1 scope; 精修 today goes through 发送到画板 or 作品. The 1,000 original character cards (`character-zh.json`) are intentionally not wired into the four shoot axes yet; that is a second-phase item. The pose JSON has no depth-image flag or entries, so the pose secondary categories use the real fields (视角 / 体系 / 体位) only.
