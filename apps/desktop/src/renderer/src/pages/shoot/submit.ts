import { adapterStatuses } from '@shared/adapters'
import type { ShootBatch, ShootTask } from '@shared/shoot'
import type { Catalog, EngineFeatures } from '@shared/types'
import { profileFor, randomSeed } from '../studio/defaults'
import { resolveBundle } from '../studio/readiness'

/**
 * One frozen `ShootTask` snapshot as an engine job request for the local backend's
 * `/api/engine-jobs`. Jobs carry `projectId` and never `canvasId`, so the board's
 * per-source branch conflict and MAX_QUEUED_RUNS rules do not apply (design 3.5).
 * Every attempt draws a fresh seed from `studio/defaults`; model binding comes
 * from `studio/readiness`'s `resolveBundle` and the sampler profile from `profileFor`.
 */

export type ShootTaskRequest = { ok: true; body: Record<string, unknown>; notes: string[] } | { ok: false; message: string; retry: boolean }

export interface TaskRequestOptions {
  preferredBundleId?: string | null
  random?: () => number
}

/** Matches `shootRecipeSchema.portraitStrength` (0.5–1.5). */
export function clampShootStrength(value: number | undefined): number {
  const numeric = value ?? 1
  return Number.isFinite(numeric) ? Math.min(1.5, Math.max(0.5, numeric)) : 1
}

const BUNDLE_STORAGE_KEY = 'mossstudio.modelBundleId'

/** The model bundle chosen in 模型页 (localStorage), or null for resolveBundle's default. */
export function preferredBundleId(): string | null {
  try {
    return localStorage.getItem(BUNDLE_STORAGE_KEY)
  } catch {
    // Storage unavailable (private mode): resolveBundle picks the installed default.
    return null
  }
}

/** An installed adapter tagged `edit` selects the edit-reference pool (design 3.6); none by default. */
export function editAdapterFor(catalog: Pick<Catalog, 'adapters'> | null | undefined): { id: string; strength: number } | null {
  const entry = catalog?.adapters.find((item) => item.installed && item.tags?.some((tag) => /^(edit|image-edit)$/i.test(tag)))
  return entry ? { id: entry.id, strength: 1 } : null
}

export function taskRequest(
  batch: ShootBatch,
  task: ShootTask,
  catalog: Pick<Catalog, 'bundles' | 'models' | 'adapters'> | null,
  features: EngineFeatures | null,
  options: TaskRequestOptions = {},
): ShootTaskRequest {
  if (!catalog) return { ok: false, message: '正在读取模型库…', retry: true }

  const choice = resolveBundle(
    catalog,
    undefined,
    options.preferredBundleId === undefined ? preferredBundleId() : options.preferredBundleId,
  )
  if (!choice.bundle) {
    const message = choice.unavailable ? '所选模型已不在模型库里，请到模型页选择' : '还没有可用的模型，请先到模型页下载'
    return { ok: false, message, retry: false }
  }
  if (!choice.installed) return { ok: false, message: `「${choice.bundle.name}」还没有下载完`, retry: false }

  const missing = adapterStatuses(task.request.adapters, catalog.adapters).filter((item) => !item.installed)
  if (missing.length) {
    return {
      ok: false,
      message: `LoRA ${missing.map((item) => `「${item.name}」`).join('')}找不到了，请到模型库重新安装或换一个画风`,
      retry: false,
    }
  }

  const notes: string[] = []
  const dropAdapters = task.request.adapters.length > 0 && Boolean(features && !features.lora)
  const adapters = dropAdapters ? [] : task.request.adapters
  if (dropAdapters) notes.push('当前引擎不支持 LoRA，这组没有用画风 LoRA')

  // Image pools follow what the engine reports; without support, prompts still run as text.
  let vision = task.request.visionReferences
  if (vision.paths.length && features && !features.visionReferences) {
    notes.push('当前引擎还不支持人物参考图，这组只用文字描述')
    vision = { ...vision, paths: [] }
  }
  // MossInfer's `vision_guidance` blends `plain + w * (with_images - plain)` for w in 0..2
  // (mossinfer.h): below 1 pulls less, above 1 pulls more. Domain compile already writes
  // w < 1 into the frozen request; weights >= 1 need to come from the frozen recipe so >1 works.
  if (vision.paths.length && vision.weight !== undefined && vision.weight >= 1) {
    const { weight: _weight, ...rest } = vision
    vision = rest
  }
  if (vision.paths.length) {
    const desired = clampShootStrength(batch.recipe.portraitStrength)
    if (features?.visionGuidance === true) {
      if (desired !== 1) vision = { ...vision, weight: desired }
      if (desired > 1) notes.push('参考强度高于 100% 会多跑一次无参考编码，单张稍慢')
    } else if (features && !features.visionGuidance) {
      if (vision.weight !== undefined || desired !== 1) notes.push('当前引擎不支持调参考强度，这组按 100% 参考强度画')
      const { weight: _weight, ...rest } = vision
      vision = rest
    }
  }

  const references = task.request.references
  if (references?.paths.length && features && !features.references) {
    notes.push('当前引擎不支持编辑参考图，服装和姿势参考图未发送')
  }

  const portraitName = task.combo.portrait.name || '人像'
  const outfitPart = task.combo.outfit ? ` × ${task.combo.outfit.name}` : ''
  const title = `出片 · ${portraitName}${outfitPart} · ${task.combo.style.label}`.slice(0, 120)

  return {
    ok: true,
    notes,
    body: {
      projectId: batch.projectId,
      canvasTitle: title,
      modelBinding: { bundleId: choice.bundle.id, ...choice.bundle.components },
      modelName: choice.bundle.name,
      prompt: task.request.prompt,
      negativePrompt: task.request.negative,
      adapters,
      ...(vision.paths.length ? { visionReferences: vision } : {}),
      ...(references?.paths.length && (!features || features.references) ? { references } : {}),
      ...(task.request.sampling ? { sampling: task.request.sampling } : {}),
      width: task.request.width,
      height: task.request.height,
      steps: task.request.steps,
      cfg: task.request.cfg,
      seed: randomSeed(options.random),
      profile: profileFor(task.request.steps),
      mode: 'runner',
    },
  }
}
