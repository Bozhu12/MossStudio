---
status: proposed
date: 2026-12-31
---

# ADR-0020: Batch retry policy is shared while task requests are frozen snapshots and scheduling stays in the renderer

## Context and problem statement

Both 漫画 chapters and 快速出片 batches draw many pictures through `moss-server`, where a failure (for example running out of GPU memory) often succeeds on a later attempt. 漫画 already has a tested retry policy (`MAX_ATTEMPTS = 3`, `RETRY_BACKOFF_MS = 15_000` times attempt) in `apps/desktop/src/shared/manga/queue.ts`. 出片 needs the same retry numbers, different task states (`waiting`, `sending`, `cancelled` and pause/resume instead of review/approve), and reproducible batch definitions. Where does retry policy live, what is frozen per task, and which process drives the queue?

## Decision drivers

- Retry counts and backoff delays must not drift between two hard-coded copies (hand-synced lists).
- Extracting the policy must not force 漫画 and 出片 to share one state machine: 漫画 has panel review and approval, while 出片 has pause, cancel-all and keep-markers (`kept`).
- Editing the recipe after pressing 开始出片 must not silently change tasks that are already queued, nor turn a new idea into a half-edited old batch.
- Reference image paths sent to the engine must pass main's `validateJobInputs` checks (local files inside project assets or gallery roots).
- Only one writer mutates batch state; main persists JSON and answers `jobs:*`.

## Considered options

1. Copy `MAX_ATTEMPTS` and `RETRY_BACKOFF_MS` into `shared/shoot/queue.ts` and re-type them by hand.
2. Generalize `shared/manga/queue.ts` into one shared state machine covering both review/approve and pause/cancel.
3. Extract only the retry/concurrency policy into `apps/desktop/src/shared/batchPolicy.ts`, keep two small pure state machines, and freeze each task's `request` at enqueue time.

## Decision outcome

Chosen option: 3. Option 1 creates drifting constants. Option 2 merges two genuinely different workflows into conditionals (`if (kind === 'manga')`); the domain types diverge (漫画 has `takes`, `chosen`, `draft`/`review`/`approved`; 出片 has `outputs`, `kept`, `queued`/`sending`/`waiting`/`paused` batch). Only the policy is common.

What holds (as built in this slice):

- **Shared policy.** `apps/desktop/src/shared/batchPolicy.ts` exports `MAX_ATTEMPTS` (3), `RETRY_BACKOFF_MS` (15,000), `retryDelay(attempts)` (`RETRY_BACKOFF_MS * attempts`) and `DEFAULT_CONCURRENCY` (2). `apps/desktop/src/shared/shoot/queue.ts` imports from `@shared/batchPolicy` rather than defining its own numbers. (The retry-policy refactor slice also moves `apps/desktop/src/shared/manga/queue.ts` onto the same module.)
- **Frozen task requests.** `expandRecipe` (`apps/desktop/src/shared/shoot/expand.ts`) compiles each combination once through `compileShootPrompt` (`prompt.ts`) into `ShootTask.request` (prompt, negative, vision/reference paths, adapters, width, height, steps, cfg, optional sampling) and stores `credits` on the task (`model.ts`). `startBatch` also stores a deep copy of the recipe. Task ids are `${batchId}-${index}`.
- **Fresh seed per attempt, not frozen.** `request` deliberately has no `seed`. Every submit attempt builds its engine body with a new `randomSeed()` (`queue.ts`, matching 漫画's `panelRequest` behaviour), so an automatic or manual retry produces a new draw.
- **Failure backoff states.** A failed attempt increments `attempts` and moves the task to `waiting` with `retryAt = now + retryDelay(attempts)` while `attempts < MAX_ATTEMPTS`, then `failed`. Manual `retry` resets `attempts` to 0 and returns the task to `queued`, appending new outputs rather than overwriting earlier ones.
- **Pause and cancel semantics.** `pause` stops `nextToSubmit` while letting running jobs finish via `applyJob`. `cancelAll` turns `queued` and `waiting` tasks into `cancelled` at once and leaves `running` jobs for the caller to cancel over `jobs:cancel` (`runningJobIds`).
- **Single writer.** Pure functions in `shared/shoot/queue.ts` take a batch or task and return the next value. The renderer's queue driver applies them, calls `jobs:cancel`, and persists through `shoot:save`; main's persistence service only validates and writes JSON. After restart, `reconcile(batch, jobs, complete, now)` applies job records found by `jobId` and treats `running`/`sending` tasks missing from a complete job list as failed attempts (same semantics as 漫画's `reconcile`).

### Planned

- Moving `postPanelJob` from `apps/desktop/src/renderer/src/pages/manga/submit.ts` into a shared `apps/desktop/src/renderer/src/lib/engineJobSubmit.ts` belongs to the retry-policy refactor slice. The 出片 page slice adds `apps/desktop/src/renderer/src/pages/shoot/submit.ts`, which resolves the model bundle and omits `visionReferences` / `references` when their `paths` are empty before POSTing without `canvasId`.
- Main-process persistence (`apps/desktop/src/main/services/shoot.ts`) for `shoot:list`, `shoot:save` and `shoot:delete` is delivered in the persistence slice.

### Consequences

- Good: 漫画 and 出片 retry on the same numbers with one place to change them, while neither state machine inherits the other's review or pause branches.
- Good: recipe edits never race running tasks; a user starts a new batch to draw a changed recipe, and old results stay attributable to their exact prompt, paths and LoRAs.
- Good: paths in frozen `request` are local project asset files, so `imageRoots` validation passes without new allowlisted folders.
- Bad: a batch makes progress only while the renderer that started it is running (mitigated by `reconcile` on restart, not by background scheduling in main).

## More information

- Related: [ADR-0019](0019-shoot-page-and-flat-batches.md) (where the queue lives and why jobs omit `canvasId`).
- Code: `apps/desktop/src/shared/batchPolicy.ts`, `apps/desktop/src/shared/shoot/{model,expand,prompt,queue}.ts`, `apps/desktop/src/shared/manga/queue.ts`, `apps/desktop/src/shared/generationError.ts`.
