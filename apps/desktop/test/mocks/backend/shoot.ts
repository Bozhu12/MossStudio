/**
 * 出片 fixtures and mock handlers: batches persisted like main/services/shoot.ts
 * and a small fake remote asset index answered by main/services/shootAssets.ts.
 */
import { Ipc } from '@shared/channels'
import { startBatch, type ShootAssetRef, type ShootBatch, type ShootBatchSave, type ShootRecipe } from '@shared/shoot'
import { isShootMirrorSourceId } from '@shared/shootIndex'
import type {
  ShootAssetFetchResult,
  ShootAssetIndex,
  ShootAssetIndexResponse,
  ShootMirrorStatus,
  ShootStyleSample,
  ShootStyleSampleList,
} from '@shared/types'

const NOW = '2026-11-01T00:00:00.000Z'

export const SHOOT_FIXTURE_HOSTS = ['assets.shoot.test']

function shootAsset(assetId: string, name: string, patch: Partial<ShootAssetRef> = {}): ShootAssetRef {
  return {
    sourceId: 'anhao-portraits',
    assetId,
    name,
    thumb: `https://assets.shoot.test/portraits/${assetId}-thumb.jpg`,
    full: `https://assets.shoot.test/portraits/${assetId}-full.png`,
    localPath: `/fixture/projects/project-1/assets/${assetId}.png`,
    credit: {
      source: 'anhao 人像库',
      author: 'anhao',
      license: 'CC0 1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      page: `https://ai-pose-gallery.anhao.app/placeholder/portraits/${assetId}`,
    },
    rating: 'sfw',
    tags: ['portrait', 'seed'],
    ...patch,
  }
}

export function shootRecipeFixture(patch: Partial<ShootRecipe> = {}): ShootRecipe {
  return {
    projectId: 'project-1',
    portraits: [shootAsset('anhao-portrait-001', '人像 01')],
    outfits: [],
    poses: [],
    styleIds: ['realistic'],
    copies: 1,
    draft: true,
    size: { width: 1024, height: 1024 },
    extraPrompt: '',
    ...patch,
  }
}

export function shootBatchFixture(patch: Partial<ShootBatch> = {}): ShootBatch {
  const base = startBatch(shootRecipeFixture(), { batchId: 'batch-1', now: new Date(NOW) })
  return { ...base, ...patch }
}

export function shootIndexFixture(patch: Partial<ShootAssetIndex> = {}): ShootAssetIndex {
  const credit = {
    author: 'anhao',
    license: 'CC0-1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: 'https://ai-pose-gallery.anhao.app/placeholder/portraits/001',
    rating: 'sfw' as const,
    tags: ['portrait', 'seed'],
    nsfw: false,
    attribution: false,
    attributionNote: 'CC0 1.0 does not require credit; the app shows the source and author as a courtesy.',
    createdAt: '2026-12-31',
  }
  return {
    version: 1,
    updatedAt: '2026-12-31',
    allowedHosts: [...SHOOT_FIXTURE_HOSTS],
    sources: [
      {
        id: 'anhao-portraits',
        name: 'anhao 人像库',
        author: 'anhao',
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        homepage: 'https://ai-pose-gallery.anhao.app/',
        rating: 'sfw',
        notes: 'CC0 1.0: use one picture at a time as a generation reference; do not bulk download or mirror.',
        bulkDownloadAllowed: false,
      },
      {
        id: 'curated-outfits',
        name: '精选服装',
        author: 'curator',
        license: 'AI-Reference-Only',
        licenseUrl: 'https://ai-costume-gallery.pages.dev/',
        homepage: 'https://ai-costume-gallery.pages.dev/',
        rating: 'sfw',
        notes: 'Hand-picked subset used one picture at a time as a generation reference; no bulk download or mirroring.',
        bulkDownloadAllowed: false,
      },
    ],
    items: [
      {
        id: 'anhao-portrait-001',
        sourceId: 'anhao-portraits',
        name: '人像 01',
        category: 'portrait',
        thumb: 'https://assets.shoot.test/portraits/001-thumb.jpg',
        full: 'https://assets.shoot.test/portraits/001-full.png',
        ...credit,
      },
      {
        id: 'anhao-portrait-002',
        sourceId: 'anhao-portraits',
        name: '人像 02',
        category: 'portrait',
        thumb: 'https://assets.shoot.test/portraits/002-thumb.jpg',
        full: 'https://assets.shoot.test/portraits/002-full.png',
        ...credit,
        sourceUrl: 'https://ai-pose-gallery.anhao.app/placeholder/portraits/002',
      },
      {
        id: 'curated-outfit-001',
        sourceId: 'curated-outfits',
        name: '服装 01',
        category: 'outfit',
        thumb: 'https://assets.shoot.test/outfits/001-thumb.jpg',
        full: 'https://assets.shoot.test/outfits/001-full.jpg',
        ...credit,
        author: 'curator',
        license: 'AI-Reference-Only',
        licenseUrl: 'https://ai-costume-gallery.pages.dev/',
        sourceUrl: 'https://ai-costume-gallery.pages.dev/placeholder/outfits/001',
        tags: ['outfit', 'seed'],
        attributionNote: 'Site terms: credit is optional and not required with the work.',
      },
      {
        id: 'curated-outfit-002',
        sourceId: 'curated-outfits',
        name: '服装 02',
        category: 'outfit',
        thumb: 'https://assets.shoot.test/outfits/002-thumb.jpg',
        full: 'https://assets.shoot.test/outfits/002-full.jpg',
        ...credit,
        author: 'curator',
        license: 'AI-Reference-Only',
        licenseUrl: 'https://ai-costume-gallery.pages.dev/',
        sourceUrl: 'https://ai-costume-gallery.pages.dev/placeholder/outfits/002',
        tags: ['outfit', 'seed'],
        attributionNote: 'Site terms: credit is optional and not required with the work.',
      },
    ],
    ...patch,
  }
}

export interface ShootMockState {
  /** Saved 出片 batches (shoot:list / shoot:save / shoot:delete). */
  shoot: ShootBatch[]
  /** Remote asset index the mock answers (shoot:asset-index). */
  shootIndex: ShootAssetIndex
  /** When true shoot:asset-index marks the returned index as stale (offline fallback). */
  shootIndexStale?: boolean
  /** Offline fallback kind the mock reports while stale (`cache` default, `bundled` = 26-item fallback notice, `offline` = local CC0 pack). */
  shootIndexFallback?: 'cache' | 'bundled' | 'offline'
  /** Asset ids whose kind:'thumb' fetch fails, as a dead address or a rejected host would. */
  shootThumbFailIds?: string[]
  /** Local style sample lists by preset id (shoot:styles-*). */
  shootStyles: Record<string, ShootStyleSample[]>
  /** Local style sample image ids whose file was removed from disk (`shoot:styles-image` reports E_NOT_FOUND). */
  shootStyleMissingFileIds?: string[]
  /** Files returned by the mock image picker when upload omits `paths`. */
  pickedImages: string[]
  /** Local CC0 offline pack state (shoot:mirror-*); omitted = derived from settings as idle. */
  shootMirror?: ShootMirrorStatus
}

function defaultMirrorStatus(state: ShootMockState): ShootMirrorStatus {
  const settings = (state as unknown as { settings?: { shootMirrorLimitMb?: number } }).settings
  const limitMb = settings?.shootMirrorLimitMb ?? 512
  return {
    state: 'idle',
    total: 1556,
    downloaded: 0,
    totalFiles: 3112,
    downloadedFiles: 0,
    bytes: 0,
    limitBytes: limitMb * 1024 * 1024,
    sources: [
      { id: 'anhao-portraits', name: 'anhao 人像库', total: 1499, downloaded: 0 },
      { id: 'shisei-costumes', name: 'Shisei 中国历代', total: 57, downloaded: 0 },
    ],
    catalogSaved: false,
  }
}

type ShootContext = { state: ShootMockState }
type Handler = (payload: unknown, context: ShootContext) => unknown

class ShootMockError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

const p = <T>(payload: unknown): T => (payload ?? {}) as T

const handlers = new Map<string, Handler>()

handlers.set(Ipc.shootList, (_, { state }) => state.shoot)
handlers.set(Ipc.shootSave, (payload, { state }) => {
  const input = p<ShootBatchSave>(payload)
  const existing = input.id ? state.shoot.find((batch) => batch.id === input.id) : undefined
  if (input.id && !existing) throw new ShootMockError('E_NOT_FOUND', '这个出片批次已经删除了')
  const id = existing?.id ?? `batch-${state.shoot.length + 1}`
  const batch: ShootBatch = {
    ...input,
    schemaVersion: 1,
    id,
    createdAt: existing?.createdAt ?? NOW,
    updatedAt: NOW,
  }
  state.shoot = [batch, ...state.shoot.filter((item) => item.id !== id)]
  return batch
})
handlers.set(Ipc.shootDelete, (payload, { state }) => {
  const { id } = p<{ id: string }>(payload)
  state.shoot = state.shoot.filter((batch) => batch.id !== id)
  return true
})
handlers.set(Ipc.shootAssetIndex, (_, { state }): ShootAssetIndexResponse => {
  const stale = state.shootIndexStale === true
  return {
    index: state.shootIndex,
    stale,
    fetchedAt: NOW,
    ...(stale ? { error: '素材列表可能过期' } : {}),
    ...(stale && state.shootIndexFallback ? { fallback: state.shootIndexFallback } : {}),
  }
})
handlers.set(Ipc.shootAssetFetch, (payload, { state }): ShootAssetFetchResult => {
  const input = p<{ sourceId: string; assetId: string; projectId: string; kind?: 'thumb' | 'full' }>(payload)
  const kind = input.kind ?? 'thumb'
  const item = state.shootIndex.items.find((entry) => entry.sourceId === input.sourceId && entry.id === input.assetId)
  if (!item) throw new ShootMockError('E_NOT_FOUND', '素材不存在或已下架')
  if (kind === 'full') {
    const path = `/fixture/projects/${input.projectId}/assets/${item.id}.png`
    return { kind, path, url: `clover://local?path=${encodeURIComponent(path)}`, width: 1024, height: 1024, cached: false }
  }
  if (state.shootThumbFailIds?.includes(item.id)) throw new ShootMockError('E_SHOOT_FETCH', '素材下载失败（HTTP 404）')
  const path = `/fixture/data/cache/shoot-assets/thumbs/${item.sourceId}/${item.id}.jpg`
  return { kind, path, url: `clover://local?path=${encodeURIComponent(path)}`, width: 512, height: 512, cached: true }
})

handlers.set(Ipc.shootMirrorStatus, (_, { state }) => state.shootMirror ?? defaultMirrorStatus(state))

handlers.set(Ipc.shootMirrorStart, (payload, { state }) => {
  const input = p<{ sources?: string[] }>(payload)
  for (const sourceId of input.sources ?? []) {
    if (!isShootMirrorSourceId(sourceId)) {
      throw new ShootMockError('E_SHOOT_MIRROR_LICENSE', '该素材来源的许可不允许离线镜像（仅 CC0 1.0 的两个来源可离线）')
    }
  }
  const base = state.shootMirror ?? defaultMirrorStatus(state)
  const settings = (state as unknown as { settings?: { shootMirrorLimitMb?: number } }).settings
  state.shootMirror = {
    ...base,
    state: 'running',
    limitBytes: (settings?.shootMirrorLimitMb ?? Math.round(base.limitBytes / (1024 * 1024))) * 1024 * 1024,
  }
  return state.shootMirror
})

handlers.set(Ipc.shootMirrorPause, (_, { state }) => {
  const status = state.shootMirror ?? defaultMirrorStatus(state)
  if (status.state === 'running') state.shootMirror = { ...status, state: 'paused' }
  return state.shootMirror
})

handlers.set(Ipc.shootMirrorCancel, (_, { state }) => {
  const status = state.shootMirror ?? defaultMirrorStatus(state)
  state.shootMirror = { ...status, state: 'idle' }
  return state.shootMirror
})

handlers.set(Ipc.shootMirrorClear, (_, { state }) => {
  state.shootMirror = defaultMirrorStatus(state)
  return state.shootMirror
})

function styleSampleList(styleId: string, state: ShootMockState): ShootStyleSampleList {
  const images = (state.shootStyles[styleId] ?? []).filter((item) => item.source !== 'remote')
  return { styleId, updatedAt: NOW, images }
}

function makeMockSample(styleId: string, n: number, filePath?: string): ShootStyleSample {
  const id = `img-${String(n).padStart(4, '0')}`
  const path = filePath ?? `/fixture/data/shoot/styles/${styleId}/images/${id}-800x1000.png`
  return {
    id,
    file: `images/${id}.png`,
    source: 'uploaded',
    author: '',
    license: '本地上传',
    createdAt: '2026-12-31',
    path,
    url: `clover://local?path=${encodeURIComponent(path)}`,
  }
}

function nextMockSampleNum(images: ShootStyleSample[]): number {
  let max = 0
  for (const item of images) {
    const match = /^img-(\d+)$/.exec(item.id)
    if (match) max = Math.max(max, Number(match[1]))
  }
  return max + 1
}

handlers.set(Ipc.shootStylesList, (payload, { state }) => styleSampleList(p<{ styleId: string }>(payload).styleId, state))

handlers.set(Ipc.shootStylesImage, (payload, { state }) => {
  const { styleId, imageId } = p<{ styleId: string; imageId: string }>(payload)
  const sample = (state.shootStyles[styleId] ?? []).find((item) => item.id === imageId)
  if (!sample || !sample.path || !sample.url) throw new ShootMockError('E_NOT_FOUND', '样片不存在或已删除')
  if (state.shootStyleMissingFileIds?.includes(imageId)) throw new ShootMockError('E_NOT_FOUND', '样片文件已不在本机上')
  return { path: sample.path, url: sample.url, width: 800, height: 1000 }
})

handlers.set(Ipc.shootStylesUpload, (payload, { state }): ShootStyleSampleList => {
  const input = p<{ styleId: string; paths?: string[]; replaceImageId?: string }>(payload)
  const paths = input.paths?.length ? input.paths : state.pickedImages
  const images = [...(state.shootStyles[input.styleId] ?? [])]
  if (!paths.length) return styleSampleList(input.styleId, state)
  let next = nextMockSampleNum(images)
  paths.forEach((sourcePath, index) => {
    const base =
      sourcePath
        .split(/[\\/]/)
        .at(-1)
        ?.replace(/\.[^.]+$/, '') ?? 'sample'
    const sample = makeMockSample(input.styleId, next, `/fixture/data/shoot/styles/${input.styleId}/images/${base}-${next}-800x1000.png`)
    next += 1
    if (input.replaceImageId && index === 0) {
      const at = images.findIndex((item) => item.id === input.replaceImageId)
      if (at >= 0) {
        sample.id = images[at]!.id
        images[at] = sample
        return
      }
    }
    images.push(sample)
  })
  state.shootStyles = { ...state.shootStyles, [input.styleId]: images }
  return styleSampleList(input.styleId, state)
})

handlers.set(Ipc.shootStylesDelete, (payload, { state }): ShootStyleSampleList => {
  const { styleId, imageId } = p<{ styleId: string; imageId: string }>(payload)
  const images = state.shootStyles[styleId] ?? []
  if (!images.some((item) => item.id === imageId)) throw new ShootMockError('E_NOT_FOUND', '样片不存在或已删除')
  state.shootStyles = { ...state.shootStyles, [styleId]: images.filter((item) => item.id !== imageId) }
  return styleSampleList(styleId, state)
})

handlers.set(Ipc.shootStylesCover, (payload, { state }): ShootStyleSampleList => {
  const { styleId, imageId } = p<{ styleId: string; imageId: string }>(payload)
  const images = [...(state.shootStyles[styleId] ?? [])]
  const at = images.findIndex((item) => item.id === imageId)
  if (at < 0) throw new ShootMockError('E_NOT_FOUND', '样片不存在或已删除')
  const [picked] = images.splice(at, 1)
  images.unshift(picked!)
  state.shootStyles = { ...state.shootStyles, [styleId]: images }
  return styleSampleList(styleId, state)
})

handlers.set(Ipc.shootStylesReorder, (payload, { state }): ShootStyleSampleList => {
  const { styleId, imageId, direction } = p<{ styleId: string; imageId: string; direction: 'up' | 'down' }>(payload)
  const images = [...(state.shootStyles[styleId] ?? [])]
  const at = images.findIndex((item) => item.id === imageId)
  if (at < 0) throw new ShootMockError('E_NOT_FOUND', '样片不存在或已删除')
  const target = direction === 'up' ? at - 1 : at + 1
  if (target >= 0 && target < images.length) {
    const [picked] = images.splice(at, 1)
    images.splice(target, 0, picked!)
    state.shootStyles = { ...state.shootStyles, [styleId]: images }
  }
  return styleSampleList(styleId, state)
})

export function addShootHandlers(
  register: (channel: string, handler: (payload: unknown, context: ShootContext) => unknown) => void,
  toIpcError: (code: string, message: string) => Error,
): void {
  for (const [channel, handler] of handlers) {
    register(channel, async (payload, context) => {
      try {
        return await handler(payload, context)
      } catch (error) {
        if (error instanceof ShootMockError) throw toIpcError(error.code, error.message)
        throw error
      }
    })
  }
}
