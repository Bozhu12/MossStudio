import { z } from 'zod'
import { SHOOT_CATALOG_ALLOWED_HOSTS, SHOOT_CATALOG_ORIGIN } from '@shared/shootIndex'
import type { ShootAssetIndex, ShootAssetIndexItem, ShootAssetIndexSource } from '@shared/types'

/**
 * Pure mapping from the reference site's public metadata JSON (pose-zh.json,
 * portrait-zh.json and the four costume-zh files) to the existing
 * `ShootAssetIndex` shape. Metadata only: every thumb/full URL points at the
 * origin host and is loaded one picture at a time at run time.
 *
 * Field names come from the real files (Chinese keys), not invented ones:
 * - portrait: id, 分区, 发长, 发型名称, 标题, 缩略图, 原图, 精选, 热门
 * - pose:     id, 体系, 姿势编号, 分类, 姿势名称, 角度, 缩略图, 原图
 * - costume:  id, 分类, 服装名称, 标签, 关键词, 缩略图, 原图 (+ source/一级分类/来源/日文名称/敏感 on the other three files)
 */

export const SHOOT_CATALOG_ORIGIN_URL = SHOOT_CATALOG_ORIGIN

const SHARED_NOTES = {
  portraits: 'CC0 1.0 不要求署名；软件仍展示来源与作者，以示对原作者的尊重。',
  poses: '原站条款：免费供个人学习与 AI 生图参考，无需署名；禁止打包转售或付费分发。',
  gia: '原站条款：署名不要求（可选）；禁止批量下载、再分发、镜像与转载，只能逐张作生成参考。',
  giaAnime: '原站说明：仅收录元数据，图片由ギア原站提供；免费作 AI 生图参考，禁止批量下载、再分发或镜像。',
  shisei:
    '图片由仓库 LICENSE-images 以 CC0 1.0 释出（仓库根 LICENSE 为 Apache-2.0，仅适用代码）；不要求署名，站方要求标注来源。逐张引用，不批量下载或镜像。',
  charadb: 'CharaDB 图片条款：免费使用、无需署名；禁止再分发、转载或再售原图（含修改后），不得用于真人或未成年人；仅作生成参考。',
} as const

export const SHOOT_CATALOG_SOURCES: ShootAssetIndexSource[] = [
  {
    id: 'anhao-portraits',
    name: 'anhao 人像库',
    author: 'ギア (@giaaibusi)',
    license: 'CC0-1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    homepage: 'https://ai-pose-gallery.anhao.app/portraits',
    rating: 'sfw',
    notes:
      'ai-pose-gallery.anhao.app 的人像颜值库（1,499 张，51 款发型）。站点 /guide 声明人像库遵循 CC0 1.0，原图源自原作者 ギア（@giaaibusi）的公开站点，不要求署名。每张图只在运行时逐张作为生成参考按需加载，禁止批量下载或镜像。',
    bulkDownloadAllowed: false,
  },
  {
    id: 'anhao-poses',
    name: 'anhao 姿势库',
    author: 'ギア (@giaaibusi)',
    license: 'AI-Reference-Only',
    licenseUrl: 'https://ai-pose-gallery.anhao.app/guide',
    homepage: 'https://ai-pose-gallery.anhao.app/poses',
    rating: 'sfw',
    notes:
      'ai-pose-gallery.anhao.app 的动作姿势库（1,439 张，288 组 5 视角 3D 素体白模）。站点 /guide 声明姿势库免费供个人学习与 AI 生图参考，严禁打包转售或付费分发；原图源自原作者 ギア（@giaaibusi）。性感系与双人缠绵分类在应用内标记为 R18，安全模式开启时隐藏。每张图只在运行时逐张引用。',
    bulkDownloadAllowed: false,
  },
  {
    id: 'gia-costumes',
    name: 'ギア 写实服装',
    author: 'あぎ / ギア (@giaaibusi)',
    license: 'AI-Reference-Only',
    licenseUrl: 'https://ai-costume-gallery.pages.dev/',
    homepage: 'https://ai-costume-gallery.pages.dev/',
    rating: 'sfw',
    notes:
      'ai-costume-gallery.pages.dev 的现实服装集（1,407 套，人物不入镜、仅服装）。站方条款：免费作 AI 生图参考，署名不要求（可选）；禁止批量下载（含自动获取）、再分发、镜像与转载。内衣/睡衣与性感穿搭在应用内标记为 R18，安全模式开启时隐藏。每张图只在运行时逐张引用。',
    bulkDownloadAllowed: false,
  },
  {
    id: 'gia-anime-costumes',
    name: 'ギア 动漫服装',
    author: 'ギア (@giaaibusi)',
    license: 'AI-Reference-Only',
    licenseUrl: 'https://ai-costume-anime-gallery.pages.dev/',
    homepage: 'https://ai-costume-anime-gallery.pages.dev/',
    rating: 'sfw',
    notes:
      'ギア 动漫服装库（1,320 套）。原站说明：仅收录元数据，图片由ギア原站提供；免费作 AI 生图参考，禁止批量下载、再分发或镜像。内衣/睡衣与性感穿搭在应用内标记为 R18，安全模式开启时隐藏。每张图只在运行时逐张引用。',
    bulkDownloadAllowed: false,
  },
  {
    id: 'shisei-costumes',
    name: 'Shisei 中国历代',
    author: 'wquguru',
    license: 'CC0-1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    homepage: 'https://github.com/wquguru/shisei',
    rating: 'sfw',
    notes:
      'wquguru 的 AI 生成服装参考（Shisei · 中国历代，57 套多视角），图片由仓库 LICENSE-images 以 CC0 1.0 释出（仓库根 LICENSE 为 Apache-2.0，仅适用代码）；站方要求标注来源。并非专业历史服饰复原。每张图只在运行时逐张引用，不批量下载或镜像。',
    bulkDownloadAllowed: false,
  },
  {
    id: 'charadb-costumes',
    name: 'CharaDB 二次元',
    author: 'たき AI · CharaDB',
    license: 'AI-Reference-Only',
    licenseUrl: 'https://github.com/taki-ttt/charadb/blob/main/LICENSE',
    homepage: 'https://charadb-2fi.pages.dev/',
    rating: 'sfw',
    notes:
      'たき AI · CharaDB 二次元服装（440 套）。图片条款（非 MIT/CC0）：免费使用、无需署名；禁止再分发、转载、再售原图（含修改后）；不得用于真人或未成年人；生成模型条款（NoobAI-XL / Fair AI Public License 1.0-SD）同样适用；仅作生成参考，不得将原图本身纳入作品出售。每张图只在运行时逐张引用，不批量下载或镜像。',
    bulkDownloadAllowed: false,
  },
]

export type OutfitSourceKey = 'gia' | 'gia-anime' | 'shisei' | 'charadb'

interface OutfitSourceConfig {
  sourceId: string
  originLabel: string
  attributionNote: string
  sourcePageBase: string
}

const OUTFIT_SOURCES: Record<OutfitSourceKey, OutfitSourceConfig> = {
  gia: {
    sourceId: 'gia-costumes',
    originLabel: 'ギア 写实',
    attributionNote: SHARED_NOTES.gia,
    sourcePageBase: `${SHOOT_CATALOG_ORIGIN_URL}/costumes`,
  },
  'gia-anime': {
    sourceId: 'gia-anime-costumes',
    originLabel: 'ギア 动漫',
    attributionNote: SHARED_NOTES.giaAnime,
    sourcePageBase: 'https://ai-costume-anime-gallery.pages.dev/',
  },
  shisei: {
    sourceId: 'shisei-costumes',
    originLabel: 'Shisei 中国历代',
    attributionNote: SHARED_NOTES.shisei,
    sourcePageBase: `${SHOOT_CATALOG_ORIGIN_URL}/costumes`,
  },
  charadb: {
    sourceId: 'charadb-costumes',
    originLabel: 'CharaDB 二次元',
    attributionNote: SHARED_NOTES.charadb,
    sourcePageBase: 'https://charadb-2fi.pages.dev/',
  },
}

const R18_POSE_SYSTEMS = new Set(['全身单人・性感系', '双人缠绵'])
const R18_POSE_CATEGORIES = new Set(['性感・大胆系', '挤胸・强调事业线系'])
const R18_OUTFIT_CATEGORIES = new Set(['内衣・睡衣', '性感穿搭'])

const portraitRowSchema = z.object({
  id: z.string().min(1),
  分区: z.string().optional(),
  发长: z.string().optional(),
  发型名称: z.string().optional(),
  标题: z.string().optional(),
  缩略图: z.string().min(1),
  原图: z.string().min(1),
  精选: z.boolean().optional(),
  热门: z.boolean().optional(),
})

const poseRowSchema = z.object({
  id: z.string().min(1),
  体系: z.string().optional(),
  姿势编号: z.string().optional(),
  分类: z.string().optional(),
  姿势名称: z.string().optional(),
  角度: z.string().optional(),
  缩略图: z.string().min(1),
  原图: z.string().min(1),
})

const outfitRowSchema = z.object({
  id: z.string().min(1),
  source: z.string().optional(),
  一级分类: z.string().optional(),
  分类: z.string().optional(),
  服装名称: z.string().optional(),
  日文名称: z.string().optional(),
  标签: z.array(z.string()).optional(),
  关键词: z.string().optional(),
  缩略图: z.string().min(1),
  预览图: z.string().optional(),
  原图: z.string().min(1),
  来源: z.string().optional(),
  来源地址: z.string().optional(),
  敏感: z.boolean().optional(),
})

export interface ShootCatalogRaw {
  portraits: unknown[]
  poses: unknown[]
  outfits: {
    gia: unknown[]
    giaAnime: unknown[]
    shisei: unknown[]
    charadb: unknown[]
  }
}

export interface BuildShootCatalogOptions {
  /** Milliseconds since epoch (tests inject a fixed clock). */
  nowMs: number
  /** Origin the relative `缩略图` / `原图` paths resolve against. */
  baseUrl?: string
}

function uniqueStrings(values: Array<string | undefined | null>): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    const text = value?.trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    out.push(text)
  }
  return out
}

function normalizeId(raw: string): string {
  const normalized = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return /^[a-z0-9]/.test(normalized) ? normalized : `item-${normalized || 'entry'}`
}

function resolveUrl(baseUrl: string, path: string): string {
  const value = path.trim()
  if (/^https:\/\//i.test(value)) return value
  if (/^http:\/\//i.test(value)) return value.replace(/^http:\/\//i, 'https://')
  return new URL(value.replace(/^\/+/, ''), `${baseUrl.replace(/\/+$/, '')}/`).toString()
}

function isoDate(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10)
}

function parseRows<T>(rows: unknown[], schema: z.ZodType<T>, label: string): T[] {
  const out: T[] = []
  for (const row of rows) {
    const parsed = schema.safeParse(row)
    if (parsed.success) out.push(parsed.data)
  }
  if (rows.length > 0 && out.length === 0) throw new Error(`${label}: 数据格式无效`)
  return out
}

function facetRecord(entries: Record<string, string | undefined>): Record<string, string[]> {
  const facets: Record<string, string[]> = {}
  for (const [dim, value] of Object.entries(entries)) {
    const text = value?.trim()
    if (text) facets[dim] = [text]
  }
  return facets
}

function makeIdAllocator(): (rawId: string) => string {
  const used = new Set<string>()
  return (rawId) => {
    const base = normalizeId(rawId)
    let candidate = base
    let suffix = 2
    while (used.has(candidate)) {
      candidate = `${base}-${suffix}`
      suffix += 1
    }
    used.add(candidate)
    return candidate
  }
}

function sourceById(id: string): ShootAssetIndexSource {
  const source = SHOOT_CATALOG_SOURCES.find((entry) => entry.id === id)
  if (!source) throw new Error(`unknown shoot catalog source ${id}`)
  return source
}

function mapPortraitRows(
  rows: unknown[],
  options: { nowMs: number; baseUrl: string; allocateId: (rawId: string) => string },
): ShootAssetIndexItem[] {
  const source = sourceById('anhao-portraits')
  const createdAt = isoDate(options.nowMs)
  return parseRows(rows, portraitRowSchema, 'portrait-zh.json').map((row) => {
    const hairLength = row.发长?.trim()
    const section = row.分区?.trim()
    const hairstyle = row.发型名称?.trim()
    const title = row.标题?.trim() || uniqueStrings([hairLength, hairstyle]).join('・') || row.id
    const facets = facetRecord({ hairLength, section, hairstyle })
    const tags = uniqueStrings(['人像', section, hairLength, hairstyle, row.精选 ? '精选' : undefined, row.热门 ? '热门' : undefined])
    return {
      id: options.allocateId(row.id),
      sourceId: source.id,
      name: title,
      category: 'portrait',
      thumb: resolveUrl(options.baseUrl, row.缩略图),
      full: resolveUrl(options.baseUrl, row.原图),
      author: source.author,
      license: source.license,
      licenseUrl: source.licenseUrl,
      sourceUrl: `${options.baseUrl.replace(/\/+$/, '')}/portraits#${row.id}`,
      rating: 'sfw',
      tags: tags.length ? tags : ['人像'],
      nsfw: false,
      attribution: false,
      attributionNote: SHARED_NOTES.portraits,
      createdAt,
      facets,
    }
  })
}

function mapPoseRows(
  rows: unknown[],
  options: { nowMs: number; baseUrl: string; allocateId: (rawId: string) => string },
): ShootAssetIndexItem[] {
  const source = sourceById('anhao-poses')
  const createdAt = isoDate(options.nowMs)
  return parseRows(rows, poseRowSchema, 'pose-zh.json').map((row) => {
    const system = row.体系?.trim()
    const poseType = row.分类?.trim()
    const poseName = row.姿势名称?.trim()
    const angle = row.角度?.trim()
    const number = row.姿势编号?.trim()
    const baseName = poseName ? (poseType && !poseName.startsWith(poseType) ? `${poseType}・${poseName}` : poseName) : poseType || row.id
    const name = angle ? `${baseName}（${angle}）` : baseName
    const nsfw = Boolean((system && R18_POSE_SYSTEMS.has(system)) || (poseType && R18_POSE_CATEGORIES.has(poseType)))
    const facets = facetRecord({ angle, system, poseType })
    const tags = uniqueStrings(['姿势', system, poseType, angle, number])
    return {
      id: options.allocateId(row.id),
      sourceId: source.id,
      name,
      category: 'pose',
      thumb: resolveUrl(options.baseUrl, row.缩略图),
      full: resolveUrl(options.baseUrl, row.原图),
      author: source.author,
      license: source.license,
      licenseUrl: source.licenseUrl,
      sourceUrl: `${options.baseUrl.replace(/\/+$/, '')}/poses#${row.id}`,
      rating: nsfw ? 'r18' : 'sfw',
      tags: tags.length ? tags : ['姿势'],
      nsfw,
      attribution: false,
      attributionNote: SHARED_NOTES.poses,
      createdAt,
      facets,
    }
  })
}

function outfitKeyFor(row: z.infer<typeof outfitRowSchema>, fallback: OutfitSourceKey): OutfitSourceKey {
  const declared = row.source?.trim() as OutfitSourceKey | undefined
  return declared && declared in OUTFIT_SOURCES ? declared : fallback
}

function mapOutfitRows(
  rows: unknown[],
  fallbackKey: OutfitSourceKey,
  options: { nowMs: number; baseUrl: string; allocateId: (rawId: string) => string },
): ShootAssetIndexItem[] {
  const createdAt = isoDate(options.nowMs)
  return parseRows(rows, outfitRowSchema, 'costume-zh.json').map((row) => {
    const key = outfitKeyFor(row, fallbackKey)
    const config = OUTFIT_SOURCES[key]
    const source = sourceById(config.sourceId)
    const category = row.分类?.trim()
    const name = row.服装名称?.trim() || row.日文名称?.trim() || row.id
    const nsfw = Boolean(row.敏感) || Boolean(category && R18_OUTFIT_CATEGORIES.has(category))
    const facets = facetRecord({ category, origin: config.originLabel })
    const tags = uniqueStrings([
      '服装',
      category,
      config.originLabel,
      row.一级分类,
      row.来源,
      ...(row.标签 ?? []),
      row.关键词,
      row.日文名称,
    ])
    const anchorBase = config.sourcePageBase.replace(/\/+$/, '')
    return {
      id: options.allocateId(row.id),
      sourceId: source.id,
      name,
      category: 'outfit',
      thumb: resolveUrl(options.baseUrl, row.缩略图),
      full: resolveUrl(options.baseUrl, row.原图),
      author: source.author,
      license: source.license,
      licenseUrl: source.licenseUrl,
      sourceUrl: config.sourcePageBase.endsWith('/') ? `${anchorBase}/#${row.id}` : `${anchorBase}#${row.id}`,
      rating: nsfw ? 'r18' : 'sfw',
      tags: tags.length ? tags : ['服装'],
      nsfw,
      attribution: false,
      attributionNote: config.attributionNote,
      createdAt,
      facets,
    }
  })
}

/** Maps all six raw metadata files into one schema-valid `ShootAssetIndex`. */
export function buildShootCatalogIndex(raw: ShootCatalogRaw, options: BuildShootCatalogOptions): ShootAssetIndex {
  const baseUrl = options.baseUrl ?? SHOOT_CATALOG_ORIGIN_URL
  const allocateId = makeIdAllocator()
  const mapOptions = { nowMs: options.nowMs, baseUrl, allocateId }
  const items: ShootAssetIndexItem[] = [
    ...mapPortraitRows(raw.portraits, mapOptions),
    ...mapPoseRows(raw.poses, mapOptions),
    ...mapOutfitRows(raw.outfits.gia, 'gia', mapOptions),
    ...mapOutfitRows(raw.outfits.giaAnime, 'gia-anime', mapOptions),
    ...mapOutfitRows(raw.outfits.shisei, 'shisei', mapOptions),
    ...mapOutfitRows(raw.outfits.charadb, 'charadb', mapOptions),
  ]
  return {
    version: 1,
    updatedAt: isoDate(options.nowMs),
    allowedHosts: [...SHOOT_CATALOG_ALLOWED_HOSTS],
    sources: SHOOT_CATALOG_SOURCES.map((source) => ({ ...source })),
    items,
  }
}

function dedupeKey(item: ShootAssetIndexItem): string {
  const raw = item.full || item.thumb || item.id
  let base = raw
  try {
    const pathname = new URL(raw).pathname
    base = pathname.split('/').filter(Boolean).at(-1) ?? raw
  } catch {
    base = raw.split(/[\\/]/).at(-1) ?? raw
  }
  const withoutExt = base.replace(/\.[a-z0-9]+$/i, '').toLowerCase()
  // Include sourceId: ギア写实 and ギア动漫 reuse the same file names (SPR-0001.webp) for different pictures.
  return `${item.sourceId}|${item.category}|${withoutExt || item.id}`
}

/**
 * Merges two indexes, keeping `primary` entries first. Items that point at the
 * same picture (same category and full-image file name) are folded into the
 * primary entry, borrowing facets/tags from the secondary one when missing.
 * Sources are merged by id (primary wins) and allowed hosts are unioned.
 */
export function mergeShootIndices(primary: ShootAssetIndex, secondary: ShootAssetIndex): ShootAssetIndex {
  const items: ShootAssetIndexItem[] = []
  const byKey = new Map<string, number>()
  for (const item of primary.items) {
    const clone: ShootAssetIndexItem = { ...item, tags: [...item.tags], ...(item.facets ? { facets: { ...item.facets } } : {}) }
    const key = dedupeKey(clone)
    if (!byKey.has(key)) {
      byKey.set(key, items.length)
      items.push(clone)
    }
  }
  for (const item of secondary.items) {
    const key = dedupeKey(item)
    const existingIndex = byKey.get(key)
    if (existingIndex === undefined) {
      byKey.set(key, items.length)
      items.push({ ...item, tags: [...item.tags], ...(item.facets ? { facets: { ...item.facets } } : {}) })
      continue
    }
    const existing = items[existingIndex]!
    if (!existing.facets && item.facets) existing.facets = { ...item.facets }
    existing.tags = uniqueStrings([...existing.tags, ...item.tags])
  }
  const sources: ShootAssetIndexSource[] = []
  const sourceIds = new Set<string>()
  for (const source of [...primary.sources, ...secondary.sources]) {
    if (sourceIds.has(source.id)) continue
    sourceIds.add(source.id)
    sources.push({ ...source })
  }
  const allowedHosts = [...new Set([...primary.allowedHosts, ...secondary.allowedHosts])]
  return {
    version: 1,
    updatedAt: primary.updatedAt,
    allowedHosts,
    sources,
    items,
  }
}
