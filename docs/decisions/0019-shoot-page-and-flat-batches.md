---
status: proposed
date: 2026-12-31
amends: ADR-0011
---

# ADR-0019: 快速出片 lives on its own rail page and expands into flat engine batches

## Context and problem statement

Creators want to pick portraits, outfits, poses and styles, spread them into a combination matrix and draw a batch at once (出片). ADR-0011 chose rail navigation and the node board on `/studio` for creation, and every board 画面 generates with one value per input kind. Combining several outfits or styles on one 画面 would either force a node per combination or break the board's branch rules. Where does matrix batching live, and how do its jobs avoid the per-branch limits built for the board?

## Decision drivers

- The shortest flow to a picture is three steps: pick a portrait, pick an outfit, press 开始出片. Style defaults to the first preset and pose is optional.
- The board's rules for 画面 source branches (`canvasBranchesConflict` and `MAX_QUEUED_RUNS` in `apps/desktop/src/shared/canvasJobBranch.ts`, applied in `apps/desktop/src/main/services/supervisor.ts`) protect canvas lineage, not independent combination tasks.
- A batch of 24 to 64 combinations would be unreadable as 24 to 64 board cards and would hit per-source queue caps.
- New entry points ship behind an off-by-default setting until the slice is ready (AGENTS.md, Size and scope).
- Board work that needs fine control must remain possible: a chosen result can go back to the board.

## Considered options

1. Model each combination as a 画面 card on the Studio board.
2. Add a mode switch inside 创作 that swaps between board and matrix views.
3. Add a dedicated rail destination `/shoot` (label 出片) behind `Settings.shootEnabled`, with a flat task queue whose engine jobs carry `projectId` and no `canvasId`.

## Decision outcome

Chosen option: 3. Option 1 multiplies cards, conflicts with one-value-per-kind 画面 inputs and trips branch conflict checks on tasks that merely share a portrait. Option 2 couples matrix batching into the already large board page and its tests.

What holds:

- **Rail and route.** `PRIMARY_ROUTES` in `apps/desktop/src/renderer/src/components/shell/routes.ts` lists `/shoot` with `feature: 'shootEnabled'`. `visibleRoutes` hides it while `Settings.shootEnabled` is false (default), and `App.tsx` already falls back unknown or hidden routes to `/studio`. This amends ADR-0011's rail list only by adding one optional destination while the flag is on; the rail, Activity panel and `/studio` board are unchanged.
- **Feature toggle.** `shootEnabled` is an optional feature in `apps/desktop/src/renderer/src/lib/features.ts` (设置 › 功能), off by default (`DEFAULT_SETTINGS` in `apps/desktop/src/main/services/settings.ts` and `settingsFixture` in `apps/desktop/test/mocks/backend/fixtures.ts`).
- **Flat tasks without `canvasId`.** A recipe expands once into `ShootTask[]` (`apps/desktop/src/shared/shoot/expand.ts`, `apps/desktop/src/shared/shoot/model.ts`) in portrait-first order. Submitted jobs carry `projectId` (so outputs land in the project's outputs and 作品) and omit `canvasId` and `canvasLineage`, using `canvasTitle` only for display (出片 · …). Because `apps/desktop/src/main/services/supervisor.ts` runs `canvasBranchesConflict` and `MAX_QUEUED_RUNS` only for jobs with both `projectId` and `canvasId`, combination tasks neither block each other nor touch `apps/desktop/src/shared/canvasJobBranch.ts` or `apps/desktop/src/main/services/supervisor.ts`.
- **Sliding window in the renderer.** `nextToSubmit` (`apps/desktop/src/shared/shoot/queue.ts`) keeps in-flight (`sending` + `running`) tasks at most `min(6, shootConcurrency + 2)`, well below engine queue limits.

### Planned

- The 出片 page (`apps/desktop/src/renderer/src/pages/Shoot.tsx`, four `AxisStrip` bands, `QueuePanel`, asset drawer, age gate) and job submission from `useShootQueue` arrive in later UI slices. Until then `/shoot` renders a minimal placeholder component in `apps/desktop/src/renderer/src/App.tsx` and main-process `shoot:*` handlers are added by the persistence slice (only channel names and zod schemas exist so far).
- Returning a chosen result to the board through project asset import (`studio:import-image`) and an image card is part of the page slice.

### Consequences

- Good: combination batching never fights board branch rules or the 8-run per-source cap, and `apps/desktop/src/main/services/supervisor.ts` stays untouched.
- Good: portrait-first expansion lets the user start picking after the first portrait's combinations finish, before the whole matrix completes.
- Good: `shootEnabled` defaults to `false`, so existing users and E2E scenarios see no change until they opt in.
- Bad: `/shoot` adds one more rail destination when enabled, requiring maintainer design review alongside this ADR (screenshots land with the page PR).
- Bad: scheduling runs in the renderer, so batches only advance while the window is open (restarted cleanly through `shoot:list`, `jobs:list` and `reconcile`).

## More information

- Amends [ADR-0011](0011-rail-navigation-and-node-board.md), rail destinations: adds optional `/shoot` behind `shootEnabled`.
- Related: [ADR-0020](0020-batch-policy-and-task-snapshots.md) (retry policy and snapshots), [ADR-0022](0022-pose-control-phasing.md) (pose inputs per phase).
- Code: `apps/desktop/src/shared/shoot/`, `apps/desktop/src/shared/canvasJobBranch.ts`, `apps/desktop/src/renderer/src/components/shell/routes.ts`.
