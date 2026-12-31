import { describe, expect, it } from 'vitest'
import type { ShootAssetIndex, ShootAssetIndexItem } from '@shared/types'
import { buildFacetGroups, catalogBaseCount, filterCatalogItems, CATALOG_PAGE_SIZE } from '@renderer/pages/shoot/catalog'

function item(id: string, patch: Partial<ShootAssetIndexItem>): ShootAssetIndexItem {
  return {
    id,
    sourceId: 'anhao-portraits',
    name: id,
    category: 'portrait',
    thumb: `https://ai-pose-gallery.anhao.app/thumbs/${id}.webp`,
    full: `https://ai-pose-gallery.anhao.app/img/${id}.webp`,
    author: 'ギア (@giaaibusi)',
    license: 'CC0-1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: `https://ai-pose-gallery.anhao.app/#${id}`,
    rating: 'sfw',
    tags: [],
    nsfw: false,
    attribution: false,
    attributionNote: '',
    createdAt: '2026-12-31',
    ...patch,
  }
}

function fixture(): ShootAssetIndex {
  return {
    version: 1,
    updatedAt: '2026-12-31',
    allowedHosts: ['ai-pose-gallery.anhao.app', 'charadb-2fi.pages.dev'],
    sources: [
      {
        id: 'anhao-portraits',
        name: 'anhao 人像库',
        author: 'ギア (@giaaibusi)',
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        homepage: 'https://ai-pose-gallery.anhao.app/portraits',
        rating: 'sfw',
        notes: 'notes',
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
        notes: 'notes',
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
        notes: 'notes',
        bulkDownloadAllowed: false,
      },
    ],
    items: [
      item('p-short-standard', {
        name: '短发・标准款',
        tags: ['人像', '正脸参考', '短发', '标准基础款'],
        facets: { hairLength: ['短发'], section: ['正脸参考'], hairstyle: ['标准基础款'] },
      }),
      item('p-short-air', {
        name: '短发・空气刘海',
        tags: ['人像', '正脸参考', '短发', '空气刘海'],
        facets: { hairLength: ['短发'], section: ['正脸参考'], hairstyle: ['空气刘海'] },
      }),
      item('p-long-wolf', {
        name: '长发・狼尾头',
        tags: ['人像', '造型氛围', '长发', '狼尾头'],
        facets: { hairLength: ['长发'], section: ['造型氛围'], hairstyle: ['狼尾头'] },
      }),
      item('p-r18', {
        name: '成人向人像',
        tags: ['人像', '短发'],
        rating: 'r18',
        nsfw: true,
        facets: { hairLength: ['短发'], section: ['造型氛围'], hairstyle: ['成人向'] },
      }),
      item('pose-stand-front', {
        category: 'pose',
        sourceId: 'anhao-poses',
        name: '站姿・S形站姿・胯部侧顶（正面）',
        tags: ['姿势', '全身单人・标准系', '站姿', '正面', 'P001'],
        facets: { angle: ['正面'], system: ['全身单人・标准系'], poseType: ['站姿'] },
      }),
      item('pose-stand-side', {
        category: 'pose',
        sourceId: 'anhao-poses',
        name: '站姿・S形站姿・胯部侧顶（侧面）',
        tags: ['姿势', '全身单人・标准系', '站姿', '侧面', 'P001'],
        facets: { angle: ['侧面'], system: ['全身单人・标准系'], poseType: ['站姿'] },
      }),
      item('pose-sit-r18', {
        category: 'pose',
        sourceId: 'anhao-poses',
        name: '双人缠绵・亲密（正面）',
        tags: ['姿势', '双人缠绵', '正面'],
        rating: 'r18',
        nsfw: true,
        facets: { angle: ['正面'], system: ['双人缠绵'], poseType: ['亲密'] },
      }),
      item('outfit-sailor', {
        category: 'outfit',
        sourceId: 'charadb-costumes',
        name: '藏青水手服',
        author: 'たき AI · CharaDB',
        license: 'AI-Reference-Only',
        tags: ['服装', '制服与校园风', 'CharaDB 二次元', '水手服', 'serafuku, sailor collar, pleated skirt'],
        facets: { category: ['制服与校园风'], origin: ['CharaDB 二次元'] },
      }),
      item('outfit-spring', {
        category: 'outfit',
        sourceId: 'charadb-costumes',
        name: '象牙白针织衫',
        author: 'たき AI · CharaDB',
        license: 'AI-Reference-Only',
        tags: ['服装', '春季穿搭', 'CharaDB 二次元', '针织', 'ivory knit'],
        facets: { category: ['春季穿搭'], origin: ['CharaDB 二次元'] },
      }),
    ],
  }
}

describe('catalog secondary categories (facets)', () => {
  it('counts facet values from real catalog fields for each axis', () => {
    const index = fixture()
    const portrait = buildFacetGroups(index, { axis: 'portrait', canSeeR18: false })
    expect(portrait.find((group) => group.dim === 'hairLength')?.values).toEqual([
      { value: '短发', count: 2 },
      { value: '长发', count: 1 },
    ])
    expect(portrait.find((group) => group.dim === 'section')?.values).toEqual([
      { value: '正脸参考', count: 2 },
      { value: '造型氛围', count: 1 },
    ])
    expect(portrait.find((group) => group.dim === 'hairstyle')?.values.map((entry) => entry.value)).toEqual(
      expect.arrayContaining(['标准基础款', '空气刘海', '狼尾头']),
    )

    const pose = buildFacetGroups(index, { axis: 'pose', canSeeR18: false })
    expect(pose.find((group) => group.dim === 'angle')?.values).toHaveLength(2)
    expect(pose.find((group) => group.dim === 'angle')?.values).toEqual(
      expect.arrayContaining([
        { value: '正面', count: 1 },
        { value: '侧面', count: 1 },
      ]),
    )
    expect(pose.find((group) => group.dim === 'poseType')?.values).toEqual([{ value: '站姿', count: 2 }])

    const outfit = buildFacetGroups(index, { axis: 'outfit', canSeeR18: false })
    expect(outfit.find((group) => group.dim === 'category')?.values).toEqual([
      { value: '春季穿搭', count: 1 },
      { value: '制服与校园风', count: 1 },
    ])
    expect(outfit.find((group) => group.dim === 'origin')?.values).toEqual([{ value: 'CharaDB 二次元', count: 2 }])
  })

  it('hides r18-only facet values while safety mode is on and shows them after it is off', () => {
    const index = fixture()
    const sfw = buildFacetGroups(index, { axis: 'pose', canSeeR18: false })
    expect(sfw.find((group) => group.dim === 'system')?.values.map((entry) => entry.value)).toEqual(['全身单人・标准系'])
    expect(catalogBaseCount(index, { axis: 'pose', canSeeR18: false })).toBe(2)

    const full = buildFacetGroups(index, { axis: 'pose', canSeeR18: true })
    expect(full.find((group) => group.dim === 'system')?.values).toEqual(
      expect.arrayContaining([
        { value: '全身单人・标准系', count: 2 },
        { value: '双人缠绵', count: 1 },
      ]),
    )
    expect(catalogBaseCount(index, { axis: 'pose', canSeeR18: true })).toBe(3)
  })

  it('filters items by a selected facet value', () => {
    const index = fixture()
    const filtered = filterCatalogItems(index, {
      axis: 'portrait',
      canSeeR18: false,
      facet: { dim: 'hairLength', value: '短发' },
    })
    expect(filtered.map((entry) => entry.id)).toEqual(['p-short-standard', 'p-short-air'])
  })
})

describe('catalog cross-field search combined with secondary categories', () => {
  it('matches name, tags, hairstyle facet, pose description and outfit source/season in Chinese and English', () => {
    const index = fixture()
    const portrait = (query: string) => filterCatalogItems(index, { axis: 'portrait', canSeeR18: false, query }).map((entry) => entry.id)
    expect(portrait('空气刘海')).toEqual(['p-short-air'])
    expect(portrait('标准基础款')).toEqual(['p-short-standard'])
    expect(portrait('狼尾')).toEqual(['p-long-wolf'])
    expect(portrait('造型氛围')).toEqual(['p-long-wolf'])

    const pose = (query: string) => filterCatalogItems(index, { axis: 'pose', canSeeR18: false, query }).map((entry) => entry.id)
    expect(pose('S形站姿')).toEqual(['pose-stand-front', 'pose-stand-side'])
    expect(pose('侧面')).toEqual(['pose-stand-side'])
    expect(pose('正面')).toEqual(['pose-stand-front'])

    const outfit = (query: string) => filterCatalogItems(index, { axis: 'outfit', canSeeR18: false, query }).map((entry) => entry.id)
    expect(outfit('sailor')).toEqual(['outfit-sailor'])
    expect(outfit('制服与校园风')).toEqual(['outfit-sailor'])
    expect(outfit('春季')).toEqual(['outfit-spring'])
    expect(outfit('CharaDB')).toEqual(['outfit-sailor', 'outfit-spring'])
    expect(outfit('ivory knit')).toEqual(['outfit-spring'])
    expect(outfit('sailor 春季')).toEqual([])
  })

  it('stacks a query with the selected secondary category', () => {
    const index = fixture()
    const both = filterCatalogItems(index, {
      axis: 'portrait',
      canSeeR18: false,
      query: '短发',
      facet: { dim: 'section', value: '正脸参考' },
    })
    expect(both.map((entry) => entry.id)).toEqual(['p-short-standard', 'p-short-air'])

    const narrowed = filterCatalogItems(index, {
      axis: 'portrait',
      canSeeR18: false,
      query: '空气刘海',
      facet: { dim: 'hairLength', value: '短发' },
    })
    expect(narrowed.map((entry) => entry.id)).toEqual(['p-short-air'])

    const empty = filterCatalogItems(index, {
      axis: 'portrait',
      canSeeR18: false,
      query: '空气刘海',
      facet: { dim: 'hairLength', value: '长发' },
    })
    expect(empty).toEqual([])
    // Facet chip counts follow the query while ignoring the selected facet itself.
    const groups = buildFacetGroups(index, { axis: 'portrait', canSeeR18: false, query: '空气刘海' })
    expect(groups.find((group) => group.dim === 'hairLength')?.values).toEqual([{ value: '短发', count: 1 }])
  })

  it('exposes the incremental page size constant', () => {
    expect(CATALOG_PAGE_SIZE).toBeGreaterThan(0)
    expect(Number.isInteger(CATALOG_PAGE_SIZE)).toBe(true)
  })
})
