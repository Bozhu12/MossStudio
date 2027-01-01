---
status: proposed
date: 2026-12-31
---

# ADR-0022: Pose support ships in two phases: reference picture and text first, then depth or pose control adapters

## Context and problem statement

Users want to vary pose alongside portrait and outfit in 快速出片. Reliable pose reproduction in diffusion usually comes from a control adapter fed a skeleton, depth map or line drawing, which requires pose assets and an extraction or rendering pipeline (for example headless Blender white-model plus depth renders). Phase 1 already needs to ship a small, reviewable 出片 loop. How should pose work in phase 1 without promising hard pose fidelity or blocking the rest of the feature?

## Decision drivers

- Phase 1 value comes from portrait x outfit x style combinations drawn quickly in draft quality and refined after picking; pose is optional and empty by default.
- Honest UI: users must not read a phase 1 pose reference picture as an exact skeleton constraint.
- Data written to disk in phase 1 must remain readable after phase 2 extends poses, without a migration that rewrites batches.
- Asking the engine and installed adapters what they support (`controlKinds`, `EngineFeatures`) beats hard-coding GPU or model rules (AGENTS.md).
- Reference picture slots are limited: `visionReferences` and `references` each hold at most 4 images (`MANGA_MAX_REFERENCES` / engine limits).

## Considered options

1. Require Blender white-model and depth-map generation plus pose control adapters in phase 1 before any 出片 ships.
2. Skip pose entirely in phase 1 and add the `poses` axis later with a breaking schema change.
3. Ship phase 1 pose as an optional `ShootPose` with a reference picture and a short text description (soft constraint), reserving optional `control` in the persisted shape for phase 2.

## Decision outcome

Chosen option: 3. Option 1 delays the whole feature by an offline asset-production pipeline and cannot support every GPU tier on day one. Option 2 drops a common user need (姿势/服装/人像 mixing was the stated goal) and forces a schema migration later.

Phase 1 (as built in `apps/desktop/src/shared/shoot/`):

- **Model.** `shootPoseSchema` (`apps/desktop/src/shared/shoot/model.ts`) is `{ asset?: ShootAssetRef; description: string }` where `asset` is optional. A pose can be a reference image, a Chinese description (for example a standing pose with hands in pockets), or both. Phase 2 adds an optional `control` field to `shootPoseSchema`; fields added as optional are a backward-compatible schema extension, so existing phase 1 JSON (no `control`) validates unchanged.
- **Slot allocation (amended 2027-01-01).** In the default scene (no edit adapter), `compileShootPrompt` (`apps/desktop/src/shared/shoot/prompt.ts`) puts only the **portrait** local path into `visionReferences` (`SHOOT_DEFAULT_VISION_MAX = 1`). The outfit and pose reference pictures are **not** injected into `visionReferences` or `references` any more: the outfit library pictures are headless mannequins and the pose library pictures are black-and-white line-art dolls, and the model painted them into finished pictures when they entered the vision pool. Outfit is described by name, tags and English keywords (文字描述 + 分类词); pose is described by its description or asset name plus camera keywords. A chosen style sample still takes the next free vision slot. When an edit adapter is used, `visionReferences` carries only the portrait and `references` stays empty. `compileShootPrompt` returns Chinese notes explaining that outfit (mannequin) and pose pictures are not sent.
- **Pose control limitation.** The local engine protocol does expose control adapters (`MI_CAP_CONTROL`, `control` in `apps/desktop/src/main/services/generateParams.ts`, `controlKinds` on `ControlAdapterEntry`), but **no pose control adapter is installed or bundled** and the pose library has no depth or skeleton maps, so phase 1/2 has no working pose control path: **姿势控制暂不支持，姿势靠文字描述近似**. Wiring an installed depth/pose adapter with a `strength` remains the planned phase 2 step below and stays opt-in until such an adapter exists.
- **Pixel budgets.** Portrait image budget is 100,000 pixels (`PORTRAIT_MAX_PIXELS`, the engine default that preserves facial features); outfit and pose image budgets are 50,000 (`REFERENCE_MAX_PIXELS`, fewer vision tokens so framing comes from text). Because `vision_references.max_pixels` is a single value per request in the engine protocol (`apps/desktop/src/main/services/generateParams.ts`), a shared vision pool sends `maxPixels` 100,000 to protect the portrait and also returns per-image `visionBudget` entries in `CompiledShootPrompt`. Outfits and poses share the portrait's vision pool; `references` is only sent when an edit adapter is selected.
- **Degrades by engine features, not GPU model.** `compileShootPrompt` takes `EngineFeatures`: when `features.visionReferences` is false (and `features` is known) it drops vision pictures and returns a Chinese note; when `portraitStrength` is below 1 and `features.visionGuidance` is false it omits `weight` (draws at 100%) with a Chinese note; when `features.lora` is false it drops LoRAs with a note. `features` of `null`/`undefined` means unknown and drops nothing.
- **Soft constraint wording.** The pose line in the prompt describes the action plus camera angle and never claims exact skeleton binding; UI copy for pose uses wording such as 姿势仅供参考 and the 开始出片 flow treats an empty pose axis as a single empty slot.

### Planned (phase 2)

- Offline-generated white-model and depth pose library metadata in the remote index; images still referenced from origin hosts rather than bundled.
- Optional `control` on `ShootPose` resolved against installed control adapters' `controlKinds` (queried from the engine, as Studio already does in `apps/desktop/src/renderer/src/pages/studio/jobInputs.ts`); poses whose kind is unsupported on the target adapter (for example depth on GPUs or adapters without depth support) fall back to line art or a vision reference rather than failing silently.
- Per-kind pose strength and start/end windows exposed in 高级, stored inside the frozen `request.control` snapshot (`JobControl` is already accepted by `shootTaskRequestSchema`).

### Consequences

- Good: phase 1 delivers portrait x outfit x style plus lightweight pose inside one small domain slice, and pose input can be a picture, text, or nothing.
- Good: optional-field extension means phase 1 batches on disk continue to load in phase 2, and phase 1 builds do not reject phase 2 JSON on read validation.
- Good: slot and feature-degrade rules match measured 漫画 experience (`visionReferences` works without an edit adapter, `weight < 1` needs `visionGuidance`, `references` needs an edit adapter).
- Bad: in phase 1 pose fidelity is a soft prompt only (no pose reference picture is sent), not a guaranteed pose copy; copy and product messaging must state plainly that 姿势控制暂不支持，姿势靠描述近似.

## More information

- Related: [ADR-0019](0019-shoot-page-and-flat-batches.md) (page and batch shape), [ADR-0020](0020-batch-policy-and-task-snapshots.md) (frozen task snapshots).
- Code: `apps/desktop/src/shared/shoot/{model,prompt,presets}.ts`, `apps/desktop/src/main/services/jobInputs.ts`, `apps/desktop/src/main/services/generateParams.ts`, `apps/desktop/src/renderer/src/pages/manga/submit.ts`.
- Consistency measurements: [2026-11-13 manga consistency record](/docs/records/2026-11-13-manga-consistency.md) (named in `shared/manga/prompt.ts`).
