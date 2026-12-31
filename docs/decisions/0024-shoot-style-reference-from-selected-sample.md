---
status: proposed
date: 2026-12-31
---

# ADR-0024: A chosen style sample enters the engine as a separate style reference picture

## Context and problem statement

The style sample lightbox (ADR-0023) lets people browse the samples of a preset, but its only action selects the preset itself; the picture being viewed never reaches generation. People expect a chosen sample to tell the engine "draw like this picture". How does a selected local sample become an engine reference without disturbing the portrait, outfit and pose slots, the default reference strength, or the remote-reference rules?

## Decision drivers

- The style reference is a picture of a look (colour, lighting, brush, texture), not the person, outfit or pose; portrait, outfit and pose reference allocation must stay unchanged.
- Reference strength already defaults to 1.0 and is clamped to 0.5–1.5 (`shared/shoot/prompt.ts`); choosing a style sample must not change that default.
- Local samples live under the runtime data root (`<data root>/shoot/styles/<styleId>/images/...`) and are resolved by main (`shootStyles.ts`, `gallery.ts`); no development-machine absolute path may be hard-coded in the renderer.
- Remote `category: 'style'` index items are runtime references only and are never downloaded or mirrored (ADR-0021, ADR-0023), so they cannot become local reference files.
- Missing sample files must produce a readable Chinese error, not a crash, both when choosing and when starting a batch.

## Considered options

1. Keep samples display-only and let the preset text prompt carry the look.
2. Put the selected sample into the existing portrait/outfit/pose reference slots or change the default strength.
3. Add an optional `recipe.styleReference` (`{ styleId, imageId, path, file?, author?, license? }`) resolved through main's `shoot:styles-image` handler, attach it only to combos of its own preset, and place it in the free 4th `visionReferences` slot as role `style` (50,000 pixel budget).

## Decision outcome

Chosen option: 3. Option 1 leaves the user's explicit choice ignored; option 2 would change existing slot rules and prompt output for people who did not choose a sample.

What holds:

- **Model and expansion.** `shootStyleReferenceSchema` is optional on `ShootRecipe` and `ShootCombo` (`shared/shoot/model.ts`). `expandRecipe` copies it only into combos whose `style.id` matches its `styleId`, so batches with other styles stay unchanged. Without a selection, recipes, combos, prompts and task requests are identical to before.
- **Runtime path resolution.** `shootStore.selectStyleSample` calls `Ipc.shootStylesImage` (`shoot:styles-image`), which validates `styleId`/`imageId`, resolves `manifest.json` under `paths.shootStyles()`, stats the file and returns the runtime path; a missing file answers `E_NOT_FOUND` with `样片文件已不在本机上`. Before enqueue, `useShootQueue.startNewBatch` resolves it again and refuses with `风格参考样片「…」找不到了，请重新选用一张样片` instead of freezing a stale path. Remote style items are disabled in the lightbox (`远端样片只作展示`).
- **Engine slots.** `compileShootPrompt` appends the sample as `{ role: 'style', path, maxPixels: REFERENCE_MAX_PIXELS }` in the unused 4th `visionReferences` slot (portrait + outfit + pose stay in `SHOOT_DEFAULT_VISION_MAX = 3`; an edit adapter keeps portrait in vision and outfit/pose in `references`, with the style sample beside the portrait). The style prompt line adds `画风、色彩与笔触参考所选风格样片`. `portraitStrength` default stays 1.0 and still drives `vision_references.weight` unchanged.
- **Main allowed roots.** `engineJobStart.ts` adds `paths.shootStyles()` to `imageRoots` beside gallery roots and the project's assets folder, so `validateJobInputs` accepts the resolved sample path (and still rejects files outside allowed folders or non-PNG/JPEG files with readable errors).
- **UI echo and cleanup.** The lightbox has `选用这张样片`; selecting adds the style when needed and stores the reference. The style strip shows a `风格参考 <imageId>` card, the combo row shows a `风格参考` tag, and task cards carry `data-task-style-reference` plus the same tag. Deselecting or replacing the style, clearing the axis, deleting or replacing the chosen sample clears the reference.
- **Design review.** The new lightbox action and style strip card are UI behaviour; a maintainer design review is still required before merging to `main` (same rule as ADR-0023).

### Consequences

- Good: choosing a sample makes the picture an actual engine input while people who ignore the action get exactly the old output.
- Good: no sample bytes enter the repository or installer; only the runtime path of an already-local sample is stored.
- Good: remote style samples remain credited, display-only runtime references.
- Bad: a WebP sample passes the style gallery but `validateJobInputs` rejects it for the engine (`不是 PNG 或 JPEG 图片`); conversion is out of scope here.
- Bad: the choice is tied to one preset per recipe; mixing several styles uses one sample for its own preset only.

## More information

- Related: [ADR-0019](0019-shoot-page-and-flat-batches.md), [ADR-0021](0021-remote-asset-index-and-read-only-cache.md), [ADR-0023](0023-shoot-style-sample-gallery.md).
- Reference: `docs/reference/shoot.md#style-sample-gallery` and `docs/reference/shoot.md#style-reference-from-a-selected-sample`.
- Code: `apps/desktop/src/shared/shoot/model.ts`, `prompt.ts`, `expand.ts`, `apps/desktop/src/main/services/engineJobStart.ts`, `apps/desktop/src/renderer/src/pages/shoot/shootStore.ts`, `useShootQueue.ts`, `StyleSampleLightbox.tsx`, `AssetDrawer.tsx`, `AxisStrip.tsx`, `ComboBar.tsx`, `TaskCard.tsx`.
