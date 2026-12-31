/**
 * 出片 fixtures and mock handlers: batches persisted like main/services/shoot.ts
 * and a small fake remote asset index answered by main/services/shootAssets.ts.
 */
import { Ipc } from '@shared/channels'
import { startBatch, type ShootAssetRef, type ShootBatch, type ShootBatchSave, type ShootRecipe } from '@shared/shoot'
import type { ShootAssetFetchResult, ShootAssetIndex, ShootAssetIndexResponse } from '@shared/types'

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
  const path = `/fixture/data/cache/shoot-assets/thumbs/${item.sourceId}/${item.id}.jpg`
  return { kind, path, url: `clover://local?path=${encodeURIComponent(path)}`, width: 512, height: 512, cached: true }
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
