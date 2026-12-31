---
status: current
last-verified: 2026-12-31 (7542b1c)
code: apps/desktop/src/renderer/src/pages/shoot/, apps/desktop/src/renderer/src/pages/Shoot.tsx, apps/desktop/src/shared/shoot/, apps/desktop/src/main/services/shoot.ts, apps/desktop/src/main/services/shootAssets.ts
---

# 快速出片 (shoot page)

快速出片 (`/shoot`) expands portraits, outfits, poses and styles into one flat batch of engine jobs that do not carry `canvasId`, so the board's per-branch rules never block a batch. Main only persists batch documents and fetches remote asset metadata and pictures; the renderer's Zustand store and queue runner own task states. Asset pictures are never bundled with the app: metadata comes from a remote index and pictures load one by one from their source hosts at run time.

## Turning the page on and using it

The page sits behind `Settings.shootEnabled`, which defaults to `false` ([ADR-0019](/docs/decisions/0019-shoot-page-and-flat-batches.md)). While it is off, the Rail hides 出片 and unknown `/shoot` links fall back to `/studio`. Turn 出片 on in 设置 › 功能; that also opens 设置 › 功能 › 出片 (`ShootSettings`) for concurrency, cache cap and 安全模式.

Once on, pick in 设置 › 功能 › 出片 or open `/shoot` from the Rail:

1. Pick assets on four horizontal strips: 人像, 服装, 姿势 and 风格. 风格 starts with `realistic` (写实人像写真) already selected, 姿势 is optional, 草稿模式 starts on, and 同时画 starts from `Settings.shootConcurrency` (default 2).
   - 选人像 / 选服装 / 选姿势 / 选风格 opens the right-hand 素材库 sheet (`AssetDrawer`) for that category. A category capsule row switches between 人像, 服装, 姿势 and 风格; the search box filters by name, author or tag.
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

Remote assets come from `Ipc.shootAssetIndex` (`shoot:asset-index`, no payload), which main's `fetchShootAssetIndex` answers with `ShootAssetIndexResponse`:

- `index` is `ShootAssetIndex` (`shared/types.ts`): `version`, `updatedAt`, `allowedHosts: string[]`, `sources: ShootAssetIndexSource[]` (`id`, `name`, `author`, `license`, `licenseUrl`, `homepage`, `rating`, `notes`, `bulkDownloadAllowed`) and flat `items: ShootAssetIndexItem[]` (`id`, `sourceId`, `name`, `category`, `thumb`, `full`, `author`, `license`, `licenseUrl`, `sourceUrl`, `rating`, `tags`, `nsfw`, `attribution`, `attributionNote`, `createdAt`). It matches `tools/shoot-index/schema.json`.
- `stale: boolean` and `fetchedAt: string` (`error?: string` when `stale` is true) mark the last cached copy served after a failed refresh. The drawer and 素材来源与许可 page show 「素材列表可能过期」 when `stale` is true.

`Ipc.shootAssetFetch` (`shoot:asset-fetch`) takes `{ sourceId, assetId, projectId, kind?: 'thumb' | 'full' }` (validated by `schemas.shootAssetFetch`) and answers `ShootAssetFetchResult`:

- `kind: 'full'` returns `{ kind: 'full', path, url, width?, height?, cached }` where `path` is the local file imported into the project's assets. `shootStore` writes `path` to the chosen asset's `localPath` before enqueueing (`task.request` paths stay inside project assets for main's image-root validation). While `localPath` is not yet present, a pending `fetchingKeys` counter disables 开始出片 and shows 「正在下载选中的素材原图」. A failed fetch removes the asset again and shows 「素材下载失败，请检查网络」.
- `kind: 'thumb'` (default) returns the cached thumbnail path (`<data root>/cache/shoot-assets/thumbs/...`) and a `clover://local?path=...` URL in `url`. Drawer thumbnail cards (`CachedAssetThumb` in `AssetDrawer.tsx`) request it through `shootStore.requestThumbs` only when the card enters (or nears, `rootMargin: 120px`) the viewport via `IntersectionObserver`, capped at `SHOOT_THUMB_CONCURRENCY` (4) concurrent IPC calls, and cache the resulting `clover://` URLs in `thumbUrls` by `thumbKeyOf(sourceId, assetId)`. `<img>` renders only that cached local URL (`crossOrigin="anonymous"`); failures show a placeholder and never fall back to `item.thumb` directly, so `allowedHosts`, main's read-only LRU cache and canvas CORS safety all stay in force. Selected strip thumbnails and the asset detail lightbox likewise use project-local `localPath` via `cloverUrl` or cached thumbnails, never direct origin URLs.

Other batch channels: `shoot:list` (`Ipc.shootList`) returns `ShootBatch[]`, `shoot:save` (`Ipc.shootSave`, `shootBatchSaveSchema`) returns the saved `ShootBatch` (and rejects an unknown `id` with `E_NOT_FOUND`), and `shoot:delete` (`Ipc.shootDelete`, `{ id }`) returns `true`.

## Licence policy and age gate

- Attribution before selection: the 素材库 sheet opens with a notice explaining that pictures are referenced from public galleries at run time, credited in the UI, and never bundled or mirrored. Every remote card carries a source badge and an `作者 · 许可` line; 详情 shows source, author, license link, `attributionNote`, the original page link and 「本软件在运行时引用该图，不随软件分发」.
- `/shoot/credits` (`CreditsPage`, linked from the page header, drawer footer and 设置 › 功能 › 出片) lists every `index.sources` entry with its author, license name and link, homepage, notes and `bulkDownloadAllowed`. It also states the app's practice for each source's terms:
  - anhao portrait library (CC0 1.0): free to use one picture at a time as a generation reference, credit appreciated but not required.
  - Hand-picked costume subsets (`curated-outfits`): used one picture at a time as a generation reference only; bulk download, automated scraping, redistribution and mirroring are forbidden. Only a curated subset of metadata is indexed, never a full-site crawl.
- Generated images do not burn an attribution watermark. The credits for every asset used by a task are frozen into `ShootTask.credits` at enqueue time and shown on the card's detail line.
- Safe mode (`Settings.shootSfwOnly`, default `true`) hides items and sources whose `rating` is `r18` or `nsfw: true`, in both the drawer and store selection helpers (`canUseAsset`). Turning 安全模式 off opens `AgeGate` (「部分素材仅适合成年人。请确认你已满 18 岁。」). Only 我已满 18 岁 persists `shootAdultConfirmed: true` together with `shootSfwOnly: false`, and the drawer also requires `shootAdultConfirmed === true && shootSfwOnly === false` before showing r18 items.

## Not built yet

Pose control adapters (depth / skeleton control), bulk metadata beyond curated outfit subsets, and in-page 精修 (hires re-run) of selected pictures are out of phase 1 scope; 精修 today goes through 发送到画板 or 作品.
