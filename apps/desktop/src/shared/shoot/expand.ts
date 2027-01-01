import type { ShootAssetRef, ShootCombo, ShootCredit, ShootPose, ShootRecipe, ShootStylePreset, ShootTask } from './model'
import { MAX_BATCH_TASKS, newShootId } from './model'
import { compileShootPrompt, type CompileShootOptions, type ShootFeatures } from './prompt'
import { SHOOT_STYLE_PRESETS, stylePresetById } from './presets'

export { MAX_BATCH_TASKS }

/**
 * Expands a recipe into queued `ShootTask` snapshots. Order is portrait first:
 * portrait -> outfit -> pose -> style -> copies, so the first portrait's whole
 * matrix finishes before the next portrait starts and the user can pick early.
 * Empty outfit/pose axes collapse to one empty slot; portrait and style must each
 * have at least one. Pure; no randomness inside a task's frozen `request`.
 */

/** Above this combination count the combo bar warns about wait time (design 2.4 / 9 #4). */
export const SOFT_BATCH_TASKS = 24

/**
 * Standard (default) sampling matches Studio's 标准 preset (24 steps, CFG 3); draft is an explicit
 * user toggle and matches Studio's 快速 preset (8 steps, CFG 1). Draft output is a rough sketch
 * with washed-out background, so the default recipe never turns it on. 24 steps stays inside the
 * measured 20–28 sweet spot (CFG >= 5 over-saturates and worsens limbs on INT8 models).
 */
export const DRAFT_PARAMS = { steps: 8, cfg: 1 } as const
export const FULL_PARAMS = { steps: 24, cfg: 3 } as const

export interface ExpandRecipeOptions {
  batchId?: string
  presets?: readonly ShootStylePreset[]
  features?: ShootFeatures | null
  editAdapter?: CompileShootOptions['editAdapter']
  referenceMaxEdge?: number
}

export interface ExpandRecipeResult {
  tasks: ShootTask[]
  /** Blocking reasons in Chinese; when non-empty 开始出片 stays disabled. */
  problems: string[]
  /** Non-blocking notices (for example the >24 combinations time reminder). */
  warnings: string[]
}

function assetKey(asset: ShootAssetRef): string {
  if (asset.assetId) return `id:${asset.assetId}`
  if (asset.localPath) return `path:${asset.localPath}`
  return `name:${asset.sourceId}:${asset.name}`
}

function poseKey(pose: ShootPose | undefined): string {
  if (!pose) return ''
  return `${pose.asset ? assetKey(pose.asset) : ''}|${pose.description.trim()}`
}

function uniqueBy<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const item of items) {
    const key = keyOf(item)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

function taskCredits(combo: ShootCombo): ShootCredit[] {
  const credits = [combo.portrait.credit, combo.outfit?.credit, combo.pose?.asset?.credit].filter((credit): credit is ShootCredit =>
    Boolean(credit),
  )
  return uniqueBy(credits, (credit) => `${credit.source}|${credit.author}|${credit.license}|${credit.page ?? ''}`)
}

export function expandRecipe(recipe: ShootRecipe, options: ExpandRecipeOptions = {}): ExpandRecipeResult {
  const problems: string[] = []
  const warnings: string[] = []

  const portraits = uniqueBy(recipe.portraits, assetKey)
  const outfits = uniqueBy(recipe.outfits, assetKey)
  const poses = uniqueBy(recipe.poses, poseKey).filter((pose) => pose.asset || pose.description.trim())
  const presets = options.presets ?? SHOOT_STYLE_PRESETS
  const styles: ShootStylePreset[] = []
  for (const styleId of uniqueBy(
    recipe.styleIds.filter((id) => id.trim()),
    (id) => id,
  )) {
    const preset = stylePresetById(styleId, presets)
    if (preset && !styles.some((style) => style.id === preset.id)) styles.push(preset)
  }

  if (!portraits.length) problems.push('请至少选择 1 张人像')
  if (!recipe.styleIds.filter((id) => id.trim()).length) problems.push('请至少选择 1 个风格')
  else if (!styles.length) problems.push('所选风格预设不存在，请重新选择风格')
  if (problems.length) return { tasks: [], problems, warnings }

  const batchId = options.batchId ?? newShootId('batch')
  const outfitSlots: Array<ShootAssetRef | undefined> = outfits.length ? outfits : [undefined]
  const poseSlots: Array<ShootPose | undefined> = poses.length ? poses : [undefined]
  const samplingParams = recipe.draft ? DRAFT_PARAMS : FULL_PARAMS

  const tasks: ShootTask[] = []
  let total = 0
  for (const portrait of portraits) {
    for (const outfit of outfitSlots) {
      for (const pose of poseSlots) {
        for (const style of styles) {
          for (let copy = 0; copy < recipe.copies; copy += 1) {
            const combo: ShootCombo = {
              portrait: { ...portrait },
              ...(outfit ? { outfit: { ...outfit } } : {}),
              ...(pose ? { pose: { ...pose } } : {}),
              style: { ...style },
              ...(recipe.styleReference?.styleId === style.id ? { styleReference: { ...recipe.styleReference } } : {}),
            }
            total += 1
            if (tasks.length >= MAX_BATCH_TASKS) continue
            const compiled = compileShootPrompt(combo, {
              features: options.features,
              editAdapter: options.editAdapter,
              portraitStrength: recipe.portraitStrength,
              extraPrompt: recipe.extraPrompt,
              referenceMaxEdge: options.referenceMaxEdge,
            })
            const index = tasks.length
            tasks.push({
              id: `${batchId}-${index}`,
              index,
              combo,
              request: {
                prompt: compiled.prompt,
                negative: compiled.negative,
                visionReferences: compiled.visionReferences,
                ...(compiled.references ? { references: compiled.references } : {}),
                adapters: compiled.adapters,
                width: recipe.size.width,
                height: recipe.size.height,
                steps: samplingParams.steps,
                cfg: samplingParams.cfg,
              },
              credits: taskCredits(combo),
              state: 'queued',
              attempts: 0,
            })
          }
        }
      }
    }
  }

  if (total > MAX_BATCH_TASKS) problems.push(`一次最多 ${MAX_BATCH_TASKS} 张，请减少一维`)
  if (total > SOFT_BATCH_TASKS) warnings.push(`共 ${total} 张组合，超过 ${SOFT_BATCH_TASKS} 张预计耗时较长，建议开启草稿模式或分批出片`)
  return { tasks, problems, warnings }
}
