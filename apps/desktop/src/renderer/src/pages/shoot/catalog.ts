import type { ShootAssetIndex, ShootAssetIndexItem, ShootAssetIndexSource } from '@shared/types'
import { isSfwItem, sourceOfItem } from './assets'

/**
 * Pure helpers behind the asset drawer's secondary-category chips, cross-field
 * search and incremental rendering. Facet values come from the real catalog
 * fields mapped by main (`item.facets`), so a dimension only lists values that
 * actually exist in the current axis.
 */

export const CATALOG_PAGE_SIZE = 60

export type CatalogAxis = 'portrait' | 'pose' | 'outfit'

export interface FacetSelection {
  dim: string
  value: string
}

export interface FacetDimension {
  dim: string
  label: string
}

export interface FacetGroup {
  dim: string
  label: string
  values: Array<{ value: string; count: number }>
}

export const FACET_DIMENSIONS: Record<CatalogAxis, FacetDimension[]> = {
  portrait: [
    { dim: 'hairLength', label: '发长' },
    { dim: 'section', label: '分区' },
    { dim: 'hairstyle', label: '发型' },
  ],
  pose: [
    { dim: 'angle', label: '视角' },
    { dim: 'system', label: '体系' },
    { dim: 'poseType', label: '体位' },
  ],
  outfit: [
    { dim: 'category', label: '分类' },
    { dim: 'origin', label: '来源' },
  ],
}

export function facetDimensionsFor(axis: CatalogAxis): FacetDimension[] {
  return FACET_DIMENSIONS[axis]
}

export function itemFacetValues(item: Pick<ShootAssetIndexItem, 'facets'>, dim: string): string[] {
  return item.facets?.[dim] ?? []
}

function searchTokens(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean)
}

/** Cross-field search: name, author, tags, source name/author and every facet value. */
export function matchesCatalogQuery(
  item: Pick<ShootAssetIndexItem, 'name' | 'author' | 'tags' | 'facets'>,
  source: Pick<ShootAssetIndexSource, 'name' | 'author'> | undefined,
  query: string,
): boolean {
  const tokens = searchTokens(query)
  if (!tokens.length) return true
  const haystack = [
    item.name,
    item.author,
    item.tags.join(' '),
    source?.name ?? '',
    source?.author ?? '',
    ...Object.values(item.facets ?? {}).flat(),
  ]
    .join(' ')
    .toLowerCase()
  return tokens.every((token) => haystack.includes(token))
}

export interface CatalogFilterOptions {
  axis: CatalogAxis
  canSeeR18: boolean
  query?: string
  facet?: FacetSelection | null
}

function axisItems(index: ShootAssetIndex, axis: CatalogAxis, canSeeR18: boolean): ShootAssetIndexItem[] {
  return index.items.filter((item) => {
    if (item.category !== axis) return false
    if (canSeeR18) return true
    return isSfwItem(item, sourceOfItem(index, item))
  })
}

function matchesFacet(item: Pick<ShootAssetIndexItem, 'facets'>, facet: FacetSelection | null | undefined): boolean {
  if (!facet) return true
  return itemFacetValues(item, facet.dim).includes(facet.value)
}

/** Items for one axis after safety-mode, query and secondary-facet filtering. */
export function filterCatalogItems(index: ShootAssetIndex, options: CatalogFilterOptions): ShootAssetIndexItem[] {
  const query = options.query?.trim() ?? ''
  return axisItems(index, options.axis, options.canSeeR18).filter((item) => {
    if (!matchesFacet(item, options.facet)) return false
    if (!query) return true
    return matchesCatalogQuery(item, sourceOfItem(index, item), query)
  })
}

/** Count of items matching axis + safety mode + query, ignoring the facet selection. */
export function catalogBaseCount(index: ShootAssetIndex, options: { axis: CatalogAxis; canSeeR18: boolean; query?: string }): number {
  return filterCatalogItems(index, { ...options, facet: null }).length
}

/**
 * Facet chips with counts for the current axis and query. Counts ignore the
 * selected facet so the strip stays switchable; values are ordered by count
 * (desc) then by locale.
 */
export function buildFacetGroups(index: ShootAssetIndex, options: { axis: CatalogAxis; canSeeR18: boolean; query?: string }): FacetGroup[] {
  const base = filterCatalogItems(index, { ...options, facet: null })
  return facetDimensionsFor(options.axis)
    .map(({ dim, label }) => {
      const counts = new Map<string, number>()
      for (const item of base) {
        for (const value of itemFacetValues(item, dim)) {
          counts.set(value, (counts.get(value) ?? 0) + 1)
        }
      }
      const values = [...counts.entries()]
        .map(([value, count]) => ({ value, count }))
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'zh-Hans-CN'))
      return { dim, label, values }
    })
    .filter((group) => group.values.length > 0)
}
