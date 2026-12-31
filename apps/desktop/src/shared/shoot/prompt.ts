import type { EngineFeatures } from '../types'
import type { ShootCombo } from './model'

/**
 * Compiles one portrait x outfit x pose x style combination into the engine's
 * prompt, negative, LoRA list and reference slots. Pure; mirrors the lessons
 * measured for 漫画 in docs/records/2026-11-13-manga-consistency.md:
 * - Portraits enter through `vision_references` (text encoder vision tower).
 * - `references` belongs to an edit adapter and does nothing without one.
 * - Lowering `vision_references.weight` below 1 needs `features.visionGuidance`.
 */

export const SHOOT_MAX_REFERENCES = 4
/** Default vision pool holds portrait + outfit + pose reference (3), leaving the 4th slot for an extra picture. */
export const SHOOT_DEFAULT_VISION_MAX = 3
export const PORTRAIT_MAX_PIXELS = 100_000
export const REFERENCE_MAX_PIXELS = 50_000
export const DEFAULT_REFERENCE_MAX_EDGE = 1024

export type ShootFeatures = Pick<EngineFeatures, 'visionReferences' | 'visionGuidance' | 'references' | 'lora'>

export interface CompileShootOptions {
  /** Engine capabilities; null/undefined means not read yet, so nothing is dropped. */
  features?: ShootFeatures | null
  /** An installed edit adapter selected for this batch (drives the `references` pool). */
  editAdapter?: { id: string; strength?: number } | null
  /** Portrait reference strength (recipe `portraitStrength`, 0.5–1.5; default 1). */
  portraitStrength?: number
  extraPrompt?: string
  referenceMaxEdge?: number
}

export interface ShootVisionBudgetItem {
  role: 'portrait' | 'outfit' | 'pose' | 'style'
  path: string
  maxPixels: number
}

export interface CompiledShootPrompt {
  prompt: string
  negative: string
  adapters: Array<{ id: string; strength: number }>
  visionReferences: { paths: string[]; maxPixels: number; weight?: number }
  references?: { paths: string[]; maxEdge: number }
  /** Per-picture pixel budget of the images placed into `visionReferences` (portrait 100000, outfit/pose 50000). */
  visionBudget: ShootVisionBudgetItem[]
  /** Non-blocking engine downgrades, in Chinese for the UI. */
  notes: string[]
  problems: string[]
}

const CAMERA_PATTERNS: Array<[RegExp, string]> = [
  [/平视/, '平视镜头角度'],
  [/俯视|鸟瞰/, '俯视镜头角度，从上往下拍'],
  [/仰视/, '仰视镜头角度，从下往上拍'],
  [/侧面|侧身/, '侧面镜头角度'],
  [/背面|背影|背后/, '背面镜头角度，人物背影'],
  [/特写/, '特写镜头角度，面部与细节突出'],
  [/半身|中景/, '中景镜头角度，半身构图'],
  [/远景/, '远景镜头角度，环境交代充分'],
]

function cameraFor(description: string): string {
  return CAMERA_PATTERNS.find(([pattern]) => pattern.test(description))?.[1] ?? '平视镜头角度，全身入镜构图完整'
}

function localOf(asset: { localPath?: string } | undefined): string | undefined {
  const value = asset?.localPath?.trim()
  return value || undefined
}

function joinText(parts: Array<string | undefined>, separator = '，'): string {
  return parts
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(separator)
}

export function compileShootPrompt(combo: ShootCombo, options: CompileShootOptions = {}): CompiledShootPrompt {
  const { features, editAdapter } = options
  const notes: string[] = []
  const problems: string[] = []

  const portraitPath = localOf(combo.portrait)
  const outfitPath = localOf(combo.outfit)
  const posePath = localOf(combo.pose?.asset)
  // A style sample belongs to one preset; ignore it when the combo carries another style.
  const styleReference = combo.styleReference?.styleId === combo.style.id ? combo.styleReference : undefined
  const styleReferencePath = styleReference?.path?.trim() || undefined

  // Person line: keep the same face; text-only portraits (随机捏人) carry their appearance in name/tags.
  const portraitTags = combo.portrait.tags?.filter(Boolean).join('、')
  const personLook = portraitPath ? portraitTags : joinText([combo.portrait.name, portraitTags])
  const personLine = joinText([
    `人物：${personLook || (portraitPath ? '参考人像中的同一人物' : '一位外形自然的人物')}，与人物参考保持脸型、五官、发型、肤色一致`,
  ])

  // Outfit line: full outfit plus accessories, whether or not a separate outfit picture was picked.
  const outfitDesc = combo.outfit ? joinText([combo.outfit.name, combo.outfit.tags?.join('、')]) : ''
  const outfitLine = outfitDesc
    ? `服装：${outfitDesc}，整套服装搭配完整统一，鞋袜、包袋与配饰协调齐全`
    : '服装：整套服装穿搭协调完整，鞋袜、包袋与配饰搭配得体'

  // Pose line: action plus camera angle (pose reference picture is a soft guide in phase 1).
  const poseDescription = combo.pose?.description.trim() ?? ''
  const poseAction = poseDescription || (posePath ? '参考姿势图中的动作与身体朝向' : '自然站姿，肢体舒展，神态放松')
  const poseLine = `姿势：${poseAction}，${cameraFor(poseDescription)}`

  // Style line: prompt preset plus, when chosen, a hint that the sample picture carries the look.
  const styleLine = `风格：${joinText([
    combo.style.prompt || '自然干净画面质感',
    options.extraPrompt,
    styleReferencePath ? '画风、色彩与笔触参考所选风格样片' : undefined,
  ])}`
  const prompt = [personLine, outfitLine, poseLine, styleLine, '无文字水印'].join('\n')
  const negative = joinText([combo.style.negative, '文字，水印，标志，低画质，模糊，五官扭曲，多余手指'])

  // Adapters: optional edit adapter + optional style LoRA, deduped by id.
  const adapters: Array<{ id: string; strength: number }> = []
  const seenAdapter = new Set<string>()
  for (const adapter of [
    ...(editAdapter?.id ? [{ id: editAdapter.id, strength: editAdapter.strength ?? 1 }] : []),
    ...(combo.style.lora ? [combo.style.lora] : []),
  ]) {
    if (seenAdapter.has(adapter.id) || adapters.length >= 16) continue
    seenAdapter.add(adapter.id)
    adapters.push({ id: adapter.id, strength: adapter.strength })
  }
  let activeAdapters = adapters
  if (adapters.length && features && !features.lora) {
    notes.push('当前引擎不支持 LoRA，这组没有用画风或编辑适配器的 LoRA')
    activeAdapters = []
  }

  // Reference slots per design 3.6. Note `vision_references.max_pixels` is one value per request in the
  // engine protocol, so a shared vision pool uses the portrait's 100000 to protect face detail; the
  // per-image budgets (portrait 100000, outfit/pose 50000) are also returned in `visionBudget`.
  let visionBudget: ShootVisionBudgetItem[] = []
  let referencePaths: string[] = []
  if (editAdapter?.id) {
    if (portraitPath) visionBudget.push({ role: 'portrait', path: portraitPath, maxPixels: PORTRAIT_MAX_PIXELS })
    referencePaths = [outfitPath, posePath].filter((path): path is string => Boolean(path)).slice(0, SHOOT_MAX_REFERENCES)
  } else {
    visionBudget = [
      ...(portraitPath ? [{ role: 'portrait' as const, path: portraitPath, maxPixels: PORTRAIT_MAX_PIXELS }] : []),
      ...(outfitPath ? [{ role: 'outfit' as const, path: outfitPath, maxPixels: REFERENCE_MAX_PIXELS }] : []),
      ...(posePath ? [{ role: 'pose' as const, path: posePath, maxPixels: REFERENCE_MAX_PIXELS }] : []),
    ].slice(0, SHOOT_DEFAULT_VISION_MAX)
  }
  // The selected style sample takes the free 4th vision slot without changing portrait/outfit/pose slots.
  if (styleReferencePath && visionBudget.length < SHOOT_MAX_REFERENCES && !visionBudget.some((item) => item.path === styleReferencePath)) {
    visionBudget.push({ role: 'style', path: styleReferencePath, maxPixels: REFERENCE_MAX_PIXELS })
  }

  let visionPaths = visionBudget.map((item) => item.path)
  if (visionPaths.length && features && !features.visionReferences) {
    notes.push('当前引擎还不支持人物参考图，这组只用了文字描述')
    visionPaths = []
    visionBudget = []
  }

  let references: CompiledShootPrompt['references']
  if (referencePaths.length) {
    if (features && !features.references) notes.push('当前引擎不支持编辑参考图，服装和姿势参考图未发送')
    else references = { paths: referencePaths, maxEdge: options.referenceMaxEdge ?? DEFAULT_REFERENCE_MAX_EDGE }
  }

  const requestedWeight = Math.min(1.5, Math.max(0.5, options.portraitStrength ?? 1))
  let weight: number | undefined = requestedWeight < 1 ? requestedWeight : undefined
  if (visionPaths.length && weight !== undefined && weight < 1 && features && !features.visionGuidance) {
    notes.push('当前引擎不支持调低参考强度，这组按 100% 参考强度画')
    weight = undefined
  }

  return {
    prompt,
    negative,
    adapters: activeAdapters,
    visionReferences: {
      paths: visionPaths,
      maxPixels: visionBudget.some((item) => item.role === 'portrait') ? PORTRAIT_MAX_PIXELS : REFERENCE_MAX_PIXELS,
      ...(weight !== undefined && visionPaths.length ? { weight } : {}),
    },
    ...(references ? { references } : {}),
    visionBudget,
    notes,
    problems,
  }
}
