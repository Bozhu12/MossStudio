import type { ShootAssetIndex, ShootAssetIndexItem, ShootStyleSample } from '@shared/types'
import { isSfwItem, sourceOfItem, thumbKeyOf } from './assets'

/**
 * View model combining local samples (`manifest.json`, editable in 样片管理) and
 * remote `category: 'style'` index entries (runtime reference only, with credit).
 */

export interface StyleSampleView {
  key: string
  id: string
  source: ShootStyleSample['source']
  author: string
  license: string
  licenseUrl?: string
  sourceUrl?: string
  attributionNote?: string
  /** `clover://` local URL for local samples; undefined for remote until cached thumb resolves. */
  localUrl?: string
  /** Present only for remote index items so lightbox can request its cached thumbnail. */
  remote?: Pick<ShootAssetIndexItem, 'sourceId' | 'id' | 'thumb'>
  /** Original local manifest file path relative to style folder (local samples). */
  file?: string
}

export function mergeStyleSamples(
  local: readonly ShootStyleSample[],
  remoteItems: readonly ShootAssetIndexItem[],
  assetIndex: ShootAssetIndex | null,
): StyleSampleView[] {
  const localViews: StyleSampleView[] = local.map((sample) => ({
    key: `local:${sample.id}`,
    id: sample.id,
    source: sample.source,
    author: sample.author || (sample.source === 'uploaded' ? '本地上传' : '本机生成'),
    license: sample.license || '本机样片',
    ...(sample.attributionNote ? { attributionNote: sample.attributionNote } : {}),
    ...(sample.url ? { localUrl: sample.url } : {}),
    ...(sample.file ? { file: sample.file } : {}),
  }))
  const remoteViews: StyleSampleView[] = remoteItems.map((item) => {
    const source = sourceOfItem(assetIndex, item)
    return {
      key: `remote:${item.sourceId}:${item.id}`,
      id: item.id,
      source: 'remote',
      author: item.author || source?.author || source?.name || item.sourceId,
      license: item.license || source?.license || '按原站许可',
      ...(item.licenseUrl || source?.licenseUrl ? { licenseUrl: item.licenseUrl || source?.licenseUrl } : {}),
      ...(item.sourceUrl || source?.homepage ? { sourceUrl: item.sourceUrl || source?.homepage } : {}),
      ...(item.attributionNote ? { attributionNote: item.attributionNote } : {}),
      remote: { sourceId: item.sourceId, id: item.id, thumb: item.thumb },
    }
  })
  return [...localViews, ...remoteViews]
}

export function remoteStyleItemsForPreset(
  assetIndex: ShootAssetIndex | null,
  styleId: string,
  presetLabel: string,
  canSeeR18: boolean,
): ShootAssetIndexItem[] {
  if (!assetIndex) return []
  return assetIndex.items.filter((item) => {
    if (item.category !== 'style') return false
    if (!canSeeR18 && !isSfwItem(item, sourceOfItem(assetIndex, item))) return false
    if (item.id === styleId) return true
    return item.tags.some((tag) => tag === styleId || tag.toLowerCase() === presetLabel.toLowerCase())
  })
}

export function styleSampleThumbSrc(view: StyleSampleView, thumbUrls: Record<string, string>): string | undefined {
  if (view.localUrl) return view.localUrl
  if (view.remote) return thumbUrls[thumbKeyOf(view.remote.sourceId, view.remote.id)]
  return undefined
}

/** Wraps around `[0, count)`; returns 0 when `count <= 0`. */
export function stepStyleSampleIndex(current: number, delta: number, count: number): number {
  if (count <= 0) return 0
  return (((current + delta) % count) + count) % count
}

/** Re-anchors an index by item key after an edit, falling back to the clamped position. */
export function reanchorStyleSampleIndex(
  items: readonly StyleSampleView[],
  previousKey: string | undefined,
  fallbackIndex: number,
): number {
  if (!items.length) return 0
  if (previousKey) {
    const found = items.findIndex((item) => item.key === previousKey)
    if (found >= 0) return found
  }
  return Math.min(Math.max(0, fallbackIndex), items.length - 1)
}
