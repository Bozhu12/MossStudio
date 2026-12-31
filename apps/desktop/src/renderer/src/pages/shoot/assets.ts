import { type ShootAssetRef, type ShootCredit, type ShootPose } from '@shared/shoot'
import type { ShootAssetIndex, ShootAssetIndexItem, ShootAssetIndexResponse, ShootAssetIndexSource } from '@shared/types'
import { cloverUrl } from '../../lib/clover'

/**
 * Types and helpers for main's remote 出片 asset index and fetch replies.
 * `shared/types.ts` matches tools/shoot-index/schema.json (`allowedHosts`,
 * `sources[]` and flat `items[]`), and `shoot:asset-index` wraps it in
 * `ShootAssetIndexResponse` (`{ index, stale, fetchedAt, error? }`).
 */

export type ShootCatalogSource = ShootAssetIndexSource
export type ShootCatalogItem = ShootAssetIndexItem

export interface NormalizedIndexReply {
  index: ShootAssetIndex
  stale: boolean
  /** When main last fetched this copy (ISO); a stale copy keeps the time of its last success. */
  fetchedAt?: string
  /** Main's last refresh error; present only on a stale copy. */
  error?: string
  /** Offline fallback kind from main: cached full catalog, bundled 26-item index or the local CC0 offline pack. */
  fallback?: 'cache' | 'bundled' | 'offline'
}

/** Unwraps ShootAssetIndexResponse (or accepts a bare ShootAssetIndex for tests). */
export function normalizeIndexReply(reply: unknown): NormalizedIndexReply {
  const wrapped = reply as Partial<ShootAssetIndexResponse> | null | undefined
  const index = wrapped && typeof wrapped === 'object' && wrapped.index ? wrapped.index : (reply as ShootAssetIndex)
  if (!index || !Array.isArray(index.sources) || !Array.isArray(index.items)) {
    throw new Error('素材索引格式无法识别')
  }
  return {
    index: {
      version: index.version,
      updatedAt: index.updatedAt,
      allowedHosts: index.allowedHosts ?? [],
      sources: index.sources,
      items: index.items,
    },
    stale: Boolean(wrapped && 'stale' in wrapped ? wrapped.stale : false),
    ...(typeof wrapped?.fetchedAt === 'string' ? { fetchedAt: wrapped.fetchedAt } : {}),
    ...(wrapped?.error ? { error: wrapped.error } : {}),
    ...(wrapped?.fallback === 'cache' || wrapped?.fallback === 'bundled' || wrapped?.fallback === 'offline'
      ? { fallback: wrapped.fallback }
      : {}),
  }
}

export function sourceOfItem(index: ShootAssetIndex | null, item: ShootAssetIndexItem): ShootAssetIndexSource | undefined {
  return index?.sources.find((source) => source.id === item.sourceId)
}

/** Source label + licence short name for badges, e.g. 「anhao 人像库 · CC0 1.0」. */
export function creditLabel(credit: Pick<ShootCredit, 'source' | 'license'>): string {
  return `${credit.source} · ${credit.license}`
}

/** Converts a catalog entry into a recipe asset with its attribution attached. */
export function assetRefFromItem(item: ShootAssetIndexItem, source?: ShootAssetIndexSource): ShootAssetRef {
  const credit: ShootCredit = {
    source: source?.name || item.sourceId || '素材库',
    author: item.author || source?.author || '',
    license: item.license || source?.license || '按原站许可',
    licenseUrl: item.licenseUrl || source?.licenseUrl || '',
    ...(item.sourceUrl || source?.homepage ? { page: item.sourceUrl || source?.homepage } : {}),
  }
  return {
    sourceId: item.sourceId,
    assetId: item.id,
    name: item.name,
    ...(item.thumb ? { thumb: item.thumb } : {}),
    ...(item.full ? { full: item.full } : {}),
    credit,
    rating: item.rating,
    tags: item.tags,
  }
}

export function assetKeyOf(asset: ShootAssetRef): string {
  if (asset.assetId) return `id:${asset.assetId}`
  if (asset.localPath) return `path:${asset.localPath}`
  return `name:${asset.sourceId}:${asset.name}`
}

export function poseKeyOf(pose: ShootPose): string {
  return `${pose.asset ? assetKeyOf(pose.asset) : ''}|${pose.description.trim()}`
}

/** Key for a cached thumbnail in `shootStore`, scoped by source so ids never collide. */
export function thumbKeyOf(sourceId: string, assetId: string): string {
  return `${sourceId}/${assetId}`
}

/**
 * Local picture shown on a selected strip card: project asset via `clover://` or a
 * thumbnail main already put into cache. Never an origin URL, so the renderer
 * never bypasses `allowedHosts` or pulls uncached origin pictures into <img>.
 */
export function assetThumbSrc(asset: { localPath?: string }, cachedThumbUrl?: string): string | undefined {
  if (asset.localPath) return cloverUrl(asset.localPath)
  return cachedThumbUrl
}

/** Only local/privileged URLs returned by main's cache are allowed in `<img src>` for catalog items. */
export function localImageUrl(reply: unknown): string | null {
  if (!reply || typeof reply !== 'object') return null
  const r = reply as { url?: unknown; path?: unknown }
  if (typeof r.url === 'string' && /^(?:clover:\/\/|file:\/\/|data:image\/)/i.test(r.url)) return r.url
  if (typeof r.path === 'string' && r.path.trim()) return cloverUrl(r.path)
  return null
}

/** Whether an item or source may be seen while 安全模式 is on. */
export function isSfwItem(item: Pick<ShootAssetIndexItem, 'rating' | 'nsfw'>, source?: Pick<ShootAssetIndexSource, 'rating'>): boolean {
  return item.rating !== 'r18' && !item.nsfw && source?.rating !== 'r18'
}

/** Local picture path from `ShootAssetFetchResult` (`kind: 'full'`) or a bare path string. */
export function localPathFromFetchReply(reply: unknown): string | null {
  if (typeof reply === 'string' && reply.trim()) return reply
  if (reply && typeof reply === 'object') {
    const r = reply as Record<string, unknown>
    if (typeof r.path === 'string' && r.path.trim()) return r.path
  }
  return null
}
