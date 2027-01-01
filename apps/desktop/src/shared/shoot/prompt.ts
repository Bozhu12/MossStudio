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
/**
 * Default vision pool holds the portrait only. Outfit and pose pictures stay out:
 * the outfit library pictures are headless mannequins and pose pictures are
 * black-and-white line-art dolls, and the model used to paint them into the
 * result when they entered `vision_references`. A chosen style sample may take
 * the next free slot (see below).
 */
export const SHOOT_DEFAULT_VISION_MAX = 1
export const PORTRAIT_MAX_PIXELS = 100_000
export const REFERENCE_MAX_PIXELS = 50_000
export const DEFAULT_REFERENCE_MAX_EDGE = 1024

/** Extra negative terms that fight broken arms, hands and limbs (用户反馈的手臂/手部崩坏). */
export const SHOOT_ANATOMY_NEGATIVE =
  '手指粘连，融合指，连指手套状手形，多指，缺指，扭曲手腕，多余手臂，多余手指，少手指，多余肢体，断肢，手臂扭曲，肢体断裂，多手多脚，身体比例错误'
/** Extra negative terms that keep mannequins and line-art dolls out of the background. */
export const SHOOT_BACKGROUND_NEGATIVE =
  '线稿，素描，草图，铅笔稿，白底，人偶，线稿人偶，服装人台，无头人台，模特架，假人，多人，重影，背景杂物，缺鞋，缺包，缺腰带，裁切脚部，半身裁切，局部特写，脚部出画，包袋出画，镜头过近，半身像，胸像，近景，人物过大，盘腿，抱膝，腿部交叠，脚部遮挡'
export const SHOOT_BASE_NEGATIVE = '文字，水印，标志，低画质，模糊，五官扭曲'

/** Upper-body garment words in the costume library's names/tags (Chinese and English). */
const UPPER_GARMENT_PATTERN =
  /衫|衬衫|裙|夹克|大衣|毛衣|针织|开衫|吊带|上衣|T恤|卫衣|外套|blouse|shirt|dress|jacket|coat|sweater|cardigan|camisole|tank|top/i
const COLOR_WORD_PATTERN = /(象牙白|奶油色|薄荷绿|藏青色|卡其色|米色|白色|黑色|灰色|蓝色|红色|黄色|绿色|粉色|橙色|紫色|棕色|杏色)/

type OutfitSlot = 'top' | 'outer' | 'bottom' | 'dress' | 'belt' | 'shoes' | 'bag' | 'accessory'

const OUTFIT_SLOT_PATTERNS: Array<[OutfitSlot, RegExp]> = [
  ['belt', /腰带|皮带|belt/i],
  ['shoes', /鞋|靴|凉鞋|单鞋|运动鞋|乐福鞋|loafer|sneaker|boot|pump|sandal/i],
  ['bag', /包|bag|tote|clutch/i],
  ['dress', /连衣裙|dress/i],
  ['outer', /夹克|大衣|外套|jacket|coat/i],
  ['top', /衫|衬衫|上衣|T恤|吊带|卫衣|毛衣|针织|开衫|blouse|shirt|top|camisole|cardigan|sweater/i],
  ['bottom', /裤|裙|shorts?|jeans?|pants?|skirt/i],
  ['accessory', /项链|蝴蝶结|墨镜|眼镜|帽|袜|配饰|颈链|饰品|necklace|ribbon|sunglasses|hat|sock|tights/i],
]

const OUTFIT_SLOT_ORDER: OutfitSlot[] = ['top', 'outer', 'dress', 'bottom', 'belt', 'shoes', 'bag', 'accessory']
const OUTFIT_SLOT_LABEL: Record<OutfitSlot, string> = {
  top: '上装',
  outer: '外套',
  dress: '连衣裙',
  bottom: '下装',
  belt: '腰带',
  shoes: '鞋',
  bag: '包',
  accessory: '配饰',
}
const OUTFIT_SLOT_VISIBILITY: Record<OutfitSlot, string> = {
  top: '完整可见',
  outer: '完整可见',
  dress: '完整可见',
  bottom: '完整可见',
  belt: '系在腰间，清晰可见',
  shoes: '双脚与鞋完整可见，不裁切',
  bag: '完整入镜，不被遮挡或裁出画面',
  accessory: '完整可见',
}

/** Some costume entries list only bottoms and accessories; derive a colour-matched top hint from their tags. */
function upperGarmentHint(outfitText: string): string | undefined {
  if (!outfitText || UPPER_GARMENT_PATTERN.test(outfitText)) return undefined
  const color = COLOR_WORD_PATTERN.exec(outfitText)?.[1]
  return color ? `上装为${color}上衣` : '配一件与下装配色协调的上衣'
}

function classifyOutfitItem(item: string): OutfitSlot {
  return OUTFIT_SLOT_PATTERNS.find(([, pattern]) => pattern.test(item))?.[0] ?? 'accessory'
}

interface OutfitChecklistItem {
  slot: OutfitSlot
  text: string
}

/**
 * Curated structured outfit notes for entries whose source metadata omits or mis-describes
 * pieces (for example spr-0166 lists only jeans/belt/shoes/bag, and its top is a grey-blue
 * slant-neck long-sleeve top, not a camisole). Keyed by `${sourceId}:${assetId}`.
 */
const CURATED_OUTFITS: Record<string, OutfitChecklistItem[]> = {
  'gia-costumes:spr-0166': [
    { slot: 'top', text: '灰蓝色斜领长袖上衣，棉质针织，贴合上身' },
    { slot: 'bottom', text: '灰色多袋宽腿牛仔裤，牛仔布，裤腰系腰带' },
    { slot: 'belt', text: '黑色皮质腰带，系在裤腰上' },
    { slot: 'shoes', text: '黑色皮质乐福鞋，双脚穿着' },
    { slot: 'bag', text: '黑色皮质单肩包，放在人物身侧地面' },
  ],
}

function curatedOutfitOf(outfit: { sourceId?: string; assetId?: string } | undefined): OutfitChecklistItem[] | undefined {
  if (!outfit?.assetId) return undefined
  return CURATED_OUTFITS[`${outfit.sourceId ?? ''}:${outfit.assetId}`]
}

/** Turns the outfit name into an explicit per-item checklist so required pieces are drawn visibly. */
function outfitChecklist(outfitName: string, outfitTags: string[] | undefined, topHint: string | undefined): OutfitChecklistItem[] {
  const items: OutfitChecklistItem[] = outfitName
    .split(/[・·×/]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((text) => ({ slot: classifyOutfitItem(text), text }))
  if (topHint && !items.some((item) => item.slot === 'top' || item.slot === 'dress' || item.slot === 'outer')) {
    const topText = topHint.replace(/^上装为/, '') || '与下装配色协调的上衣'
    items.unshift({ slot: 'top', text: topText })
  }
  // Tags sometimes name a required piece the title omitted (e.g. a belt or bag).
  const joined = items.map((item) => item.text).join(' ')
  for (const [slot, pattern] of OUTFIT_SLOT_PATTERNS) {
    if (slot === 'accessory' || items.some((item) => item.slot === slot)) continue
    if (slot === 'top' && items.some((item) => item.slot === 'dress' || item.slot === 'outer')) continue
    const tag = outfitTags?.find((value) => pattern.test(value))
    if (tag && !joined.includes(tag)) items.push({ slot, text: tag })
  }
  return items.sort((a, b) => OUTFIT_SLOT_ORDER.indexOf(a.slot) - OUTFIT_SLOT_ORDER.indexOf(b.slot))
}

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
  /** Per-picture pixel budget of the images placed into `visionReferences` (portrait 100000, style sample 50000). */
  visionBudget: ShootVisionBudgetItem[]
  /** Non-blocking engine downgrades, in Chinese for the UI. */
  notes: string[]
  problems: string[]
}

const CAMERA_PATTERNS: Array<[RegExp, string]> = [
  [/平视/, '平视镜头角度'],
  [/俯视|鸟瞰/, '平视偏俯角度，远景全身构图，头顶到双脚完整入镜'],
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
  // The outfit picture itself (a headless mannequin) is never sent as an image reference any more;
  // name + tags carry the colours, materials, category words and English keywords, with curated
  // structured items when the source metadata is incomplete.
  const curatedItems = curatedOutfitOf(combo.outfit)
  const outfitDesc = curatedItems
    ? curatedItems.map((item) => item.text.split('，')[0]).join('、')
    : combo.outfit
      ? joinText([combo.outfit.name, combo.outfit.tags?.join('、')])
      : ''
  const topHint = combo.outfit && !curatedItems ? upperGarmentHint(outfitDesc) : undefined
  const outfitLine = outfitDesc
    ? `服装：${outfitDesc}${topHint ? `，${topHint}` : ''}，整套服装搭配完整统一，必须完整画出以上每件单品（上装、下装、腰带、鞋袜、包袋与配饰），鞋袜、包袋与配饰协调齐全`
    : '服装：整套服装穿搭协调完整，鞋袜、包袋与配饰搭配得体'
  const checklist = curatedItems ?? (combo.outfit ? outfitChecklist(combo.outfit.name, combo.outfit.tags, topHint) : [])
  const outfitChecklines =
    checklist.length > 1
      ? [
          '服装单品清单（每件都必须完整、清晰、可见，不得省略、遮挡或裁出画面）：',
          ...checklist.map((item) => `- ${OUTFIT_SLOT_LABEL[item.slot]}：${item.text}（${OUTFIT_SLOT_VISIBILITY[item.slot]}）`),
        ]
      : []

  // Pose line: action plus camera angle. Pose pictures are line-art dolls and are never sent as
  // vision references; without an installed pose control adapter the pose is a text description only.
  const poseDescription = combo.pose?.description.trim() ?? ''
  const poseText = poseDescription || combo.pose?.asset?.name?.trim() || ''
  const poseAction = poseText || '自然站姿，肢体舒展，神态放松'
  const poseLine = `姿势：${poseAction}，${cameraFor(poseText)}；双腿分开摆放，双脚都完整可见，不盘腿、不抱膝遮挡腰部与腰带；双手自然放在膝盖或身体两侧，不贴靠鞋子或脸部，手掌与手指完整可见、手指自然分开`

  // Style line: prompt preset plus, when chosen, a hint that the sample picture carries the look.
  const styleLine = `风格：${joinText([
    combo.style.prompt || '自然干净画面质感',
    options.extraPrompt,
    styleReferencePath ? '画风、色彩与笔触参考所选风格样片' : undefined,
  ])}`
  const framingLine =
    '画面：单人入画，远景全身构图，人物完整入画，头顶、鞋底和随身包袋四周留出空间不裁切，双脚与鞋完整可见，背景干净简洁，不出现人台、模特架、线稿人偶或草稿笔触'
  const requirementsLine =
    '出片要求：单人全身入镜，头顶到鞋底与包袋完整不裁切；服装五件单品（上装、下装、腰带、鞋、包）全部清晰可见；双手与身体、鞋、衣物保持距离，不交叠遮挡'
  const prompt = [requirementsLine, personLine, outfitLine, ...outfitChecklines, poseLine, styleLine, framingLine, '无文字水印'].join('\n')
  const negative = joinText([SHOOT_ANATOMY_NEGATIVE, SHOOT_BACKGROUND_NEGATIVE, combo.style.negative, SHOOT_BASE_NEGATIVE])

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

  // Reference slots: only the portrait picture (plus a chosen style sample) enters the vision pool.
  // Outfit pictures (headless mannequins) and pose pictures (line-art dolls) are never injected,
  // because the model paints those references into the result; the prompt text describes them.
  if (outfitPath) notes.push('服装图（含人台）不再作为图像参考送入，服装按文字描述还原')
  if (posePath) notes.push('姿势图不再作为图像参考送入；姿势控制暂不支持（本机未安装姿势控制适配器），姿势按文字描述近似')
  let visionBudget: ShootVisionBudgetItem[] = []
  if (portraitPath) visionBudget.push({ role: 'portrait', path: portraitPath, maxPixels: PORTRAIT_MAX_PIXELS })
  visionBudget = visionBudget.slice(0, SHOOT_DEFAULT_VISION_MAX)
  // The selected style sample takes the next free vision slot without adding outfit/pose pictures.
  if (styleReferencePath && visionBudget.length < SHOOT_MAX_REFERENCES && !visionBudget.some((item) => item.path === styleReferencePath)) {
    visionBudget.push({ role: 'style', path: styleReferencePath, maxPixels: REFERENCE_MAX_PIXELS })
  }
  if (editAdapter?.id && (outfitPath || posePath)) {
    notes.push('编辑适配器已启用，但服装/姿势图不送入编辑参考图，仍按文字描述还原')
  }

  let visionPaths = visionBudget.map((item) => item.path)
  if (visionPaths.length && features && !features.visionReferences) {
    notes.push('当前引擎还不支持人物参考图，这组只用了文字描述')
    visionPaths = []
    visionBudget = []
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
    visionBudget,
    notes,
    problems,
  }
}
