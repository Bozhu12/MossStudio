import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SHOOT_CATALOG_FILES, SHOOT_CATALOG_ORIGIN, SHOOT_INDEX_URL_ENV } from '@shared/shootIndex'
import { bundledShootIndex, fetchShootAsset, fetchShootAssetCatalog, SHOOT_CATALOG_MAX_AGE_MS } from '@main/services/shootAssets'
import { buildShootCatalogIndex, mergeShootIndices, SHOOT_CATALOG_SOURCES } from '@main/services/shootCatalog'
import { useTempDataRoot } from '@test/helpers/tempDir'
import { settingsFixture } from '../../mocks/backend/fixtures'

const dataRoot = useTempDataRoot()
const settings = settingsFixture({ networkMode: 'direct', shootAssetCacheMb: 256 })
const NOW = Date.parse('2026-12-31T04:00:00.000Z')
const INDEX_URL = 'https://index.test/index.json'

/** Real rows copied from the reference site's JSON files (field names and values as published). */
const REAL_PORTRAIT = {
  id: 'f71f980dde3',
  分区: '正脸参考',
  发长: '短发',
  发型名称: '标准基础款',
  标题: '短发・标准款',
  宽: 1122,
  高: 1402,
  字节数: 1895954,
  精选: false,
  热门: true,
  缩略图: 'thumbs/portrait/f71f980dde3.webp',
  原图: 'img/portrait/f71f980dde3.webp',
  检索: 'f71f980dde3 正脸参考 短发 标准基础款',
}

const REAL_POSE_R18 = {
  id: 'full_sexy_P001_front',
  体系: '全身单人・性感系',
  姿势编号: 'P001',
  分类: '站姿',
  姿势名称: 'S形站姿・胯部侧顶',
  角度: '正面',
  缩略图: 'thumbs/full_sexy_P001_front.jpg',
  原图: 'img/full_sexy_P001_front.png',
  检索: 'full_sexy_P001_front 全身单人・性感系站姿S形站姿・胯部侧顶正面',
}

const REAL_POSE_SFW = {
  id: 'full_single_P001_front',
  体系: '全身单人・标准系',
  姿势编号: 'P001',
  分类: '坐姿',
  姿势名称: '后仰坐・单膝立起',
  角度: '正面',
  缩略图: 'thumbs/full_single_P001_front.jpg',
  原图: 'img/full_single_P001_front.png',
  检索: 'full_single_P001_front 全身单人・标准系坐姿后仰坐・单膝立起正面',
}

const REAL_COSTUME_GIA = {
  id: 'SPR-0001',
  分类: '春季穿搭',
  服装名称: '象牙白荷叶边针织衫・牛仔迷你半身裙・大衣・短袜・白色运动鞋',
  标签: ['象牙白', '荷叶边', '针织', '牛仔', '迷你', '半身裙', '大衣', '短袜', '白色', '运动鞋'],
  关键词: 'ivory frill knit denim mini skirt coat socks white sneakers',
  缩略图: 'thumbs/costume/SPR-0001.webp',
  预览图: 'img/costume/SPR-0001.webp',
  原图: 'img/costume/SPR-0001.webp',
  检索: 'SPR-0001 春季穿搭 象牙白荷叶边针织衫・牛仔迷你半身裙・大衣・短袜・白色运动鞋',
}

const REAL_COSTUME_CHARADB = {
  id: 'charadb-O001',
  source: 'charadb',
  一级分类: '二次元',
  分类: '制服与校园风',
  服装名称: '藏青水手服',
  日文名称: 'セーラー服(紺)',
  标签: ['制服与校园风', '水手服', '蓝色', '红色', '百褶', '半身裙'],
  关键词: 'serafuku, sailor collar, blue sailor collar, red neckerchief, pleated skirt, blue skirt',
  缩略图: 'https://charadb-2fi.pages.dev/thumb/O001.webp',
  预览图: 'https://charadb-2fi.pages.dev/img/O001.jpg',
  原图: 'https://charadb-2fi.pages.dev/img/O001.jpg',
  来源: 'たき AI · CharaDB',
  来源地址: 'https://charadb-2fi.pages.dev/',
  敏感: false,
  检索: 'charadb-O001 藏青水手服 制服与校园风',
}

const REAL_COSTUME_GIA_ANIME = {
  id: 'gia-anime-SPR-0001',
  分类: '春季穿搭',
  服装名称: '象牙白荷叶边针织衫・牛仔迷你半身裙',
  标签: ['象牙白', '针织'],
  关键词: 'ivory knit denim skirt',
  缩略图: 'https://ai-costume-anime-gallery.pages.dev/thumbs/SPR-0001.webp',
  预览图: 'https://ai-costume-anime-gallery.pages.dev/img/SPR-0001.webp',
  原图: 'https://ai-costume-anime-gallery.pages.dev/png/SPR-0001.png',
  检索: 'SPR-0001 春季穿搭',
  source: 'gia-anime',
  一级分类: '二次元',
  来源: 'ギア · 动漫服装',
  来源地址: 'https://ai-costume-anime-gallery.pages.dev/',
}

const REAL_COSTUME_SHISEI = {
  id: 'shisei-C001',
  source: 'shisei',
  一级分类: '现实',
  分类: '中国历代',
  服装名称: '商 · 上衣下裳·蔽膝（黄褐）',
  标签: ['商', '男装'],
  关键词: 'Shang-dynasty Chinese yichang ensemble',
  缩略图: 'thumbs/costumes/shisei/costume_C001_front.webp',
  预览图: 'img/costumes/shisei/costume_C001_front.webp',
  原图: 'img/costumes/shisei/costume_C001_front.webp',
  来源: 'Shisei · wquguru',
  来源地址: 'https://github.com/wquguru/shisei',
  检索: 'shisei C001 中国历代 商 · 上衣下裳·蔽膝（黄褐）',
}

function rawCatalog() {
  return {
    portraits: [REAL_PORTRAIT],
    poses: [REAL_POSE_SFW, REAL_POSE_R18],
    outfits: {
      gia: [REAL_COSTUME_GIA],
      giaAnime: [REAL_COSTUME_GIA_ANIME],
      shisei: [REAL_COSTUME_SHISEI],
      charadb: [REAL_COSTUME_CHARADB],
    },
  }
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

function png(width: number, height: number): Buffer {
  const header = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0)
  header.writeUInt32BE(13, 8)
  header.write('IHDR', 12, 'ascii')
  header.writeUInt32BE(width, 16)
  header.writeUInt32BE(height, 20)
  return header
}

function stubCatalog(raw: ReturnType<typeof rawCatalog>, imageBytes: Buffer | null = null) {
  const byPath = new Map<string, unknown[]>([
    [`${SHOOT_CATALOG_ORIGIN}${SHOOT_CATALOG_FILES.portraits}`, raw.portraits],
    [`${SHOOT_CATALOG_ORIGIN}${SHOOT_CATALOG_FILES.poses}`, raw.poses],
    [`${SHOOT_CATALOG_ORIGIN}${SHOOT_CATALOG_FILES.outfitsGia}`, raw.outfits.gia],
    [`${SHOOT_CATALOG_ORIGIN}${SHOOT_CATALOG_FILES.outfitsGiaAnime}`, raw.outfits.giaAnime],
    [`${SHOOT_CATALOG_ORIGIN}${SHOOT_CATALOG_FILES.outfitsShisei}`, raw.outfits.shisei],
    [`${SHOOT_CATALOG_ORIGIN}${SHOOT_CATALOG_FILES.outfitsChara}`, raw.outfits.charadb],
  ])
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = String(input)
    const rows = byPath.get(url)
    if (rows) return jsonResponse(rows)
    if (imageBytes && url.startsWith(SHOOT_CATALOG_ORIGIN)) {
      return new Response(new Uint8Array(imageBytes), { status: 200, headers: { 'content-type': 'image/png' } })
    }
    throw new Error(`unexpected fetch ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

beforeEach(() => {
  vi.stubEnv(SHOOT_INDEX_URL_ENV, INDEX_URL)
})

describe('shoot catalog mapping from real source fields', () => {
  it('maps a real portrait row with hair length, section and hairstyle facets', () => {
    const index = buildShootCatalogIndex(
      { ...rawCatalog(), poses: [], outfits: { gia: [], giaAnime: [], shisei: [], charadb: [] } },
      { nowMs: NOW },
    )
    const item = index.items.find((entry) => entry.id === 'f71f980dde3')!
    expect(item).toMatchObject({
      sourceId: 'anhao-portraits',
      name: '短发・标准款',
      category: 'portrait',
      thumb: 'https://ai-pose-gallery.anhao.app/thumbs/portrait/f71f980dde3.webp',
      full: 'https://ai-pose-gallery.anhao.app/img/portrait/f71f980dde3.webp',
      author: 'ギア (@giaaibusi)',
      license: 'CC0-1.0',
      rating: 'sfw',
      nsfw: false,
      facets: { hairLength: ['短发'], section: ['正脸参考'], hairstyle: ['标准基础款'] },
    })
    expect(item.tags).toEqual(expect.arrayContaining(['人像', '正脸参考', '短发', '标准基础款', '热门']))
    expect(item.sourceUrl).toBe('https://ai-pose-gallery.anhao.app/portraits#f71f980dde3')
  })

  it('maps pose rows with normalized ids, angle/system/type facets and R18 safety rating', () => {
    const index = buildShootCatalogIndex(
      { ...rawCatalog(), portraits: [], outfits: { gia: [], giaAnime: [], shisei: [], charadb: [] } },
      { nowMs: NOW },
    )
    const sfw = index.items.find((entry) => entry.sourceId === 'anhao-poses' && entry.id === 'full-single-p001-front')!
    expect(sfw).toMatchObject({
      name: '坐姿・后仰坐・单膝立起（正面）',
      thumb: 'https://ai-pose-gallery.anhao.app/thumbs/full_single_P001_front.jpg',
      full: 'https://ai-pose-gallery.anhao.app/img/full_single_P001_front.png',
      rating: 'sfw',
      nsfw: false,
      facets: { angle: ['正面'], system: ['全身单人・标准系'], poseType: ['坐姿'] },
    })
    expect(sfw.sourceUrl).toBe('https://ai-pose-gallery.anhao.app/poses#full_single_P001_front')

    const r18 = index.items.find((entry) => entry.id === 'full-sexy-p001-front')!
    expect(r18).toMatchObject({
      name: '站姿・S形站姿・胯部侧顶（正面）',
      rating: 'r18',
      nsfw: true,
      facets: { angle: ['正面'], system: ['全身单人・性感系'], poseType: ['站姿'] },
    })
    expect(r18.tags).toEqual(expect.arrayContaining(['姿势', '全身单人・性感系', '站姿', '正面', 'P001']))
  })

  it('splits outfits into four sources by the real source field and labels author/license per source', () => {
    const index = buildShootCatalogIndex({ portraits: [], poses: [], outfits: rawCatalog().outfits }, { nowMs: NOW })
    const gia = index.items.find((entry) => entry.id === 'spr-0001')!
    expect(gia).toMatchObject({
      sourceId: 'gia-costumes',
      name: '象牙白荷叶边针织衫・牛仔迷你半身裙・大衣・短袜・白色运动鞋',
      author: 'あぎ / ギア (@giaaibusi)',
      license: 'AI-Reference-Only',
      thumb: 'https://ai-pose-gallery.anhao.app/thumbs/costume/SPR-0001.webp',
      full: 'https://ai-pose-gallery.anhao.app/img/costume/SPR-0001.webp',
      facets: { category: ['春季穿搭'], origin: ['ギア 写实'] },
      rating: 'sfw',
    })
    expect(gia.tags).toEqual(
      expect.arrayContaining(['服装', '春季穿搭', 'ギア 写实', 'ivory frill knit denim mini skirt coat socks white sneakers']),
    )

    const charadb = index.items.find((entry) => entry.id === 'charadb-o001')!
    expect(charadb).toMatchObject({
      sourceId: 'charadb-costumes',
      author: 'たき AI · CharaDB',
      license: 'AI-Reference-Only',
      licenseUrl: 'https://github.com/taki-ttt/charadb/blob/main/LICENSE',
      thumb: 'https://charadb-2fi.pages.dev/thumb/O001.webp',
      full: 'https://charadb-2fi.pages.dev/img/O001.jpg',
      facets: { category: ['制服与校园风'], origin: ['CharaDB 二次元'] },
    })
    expect(charadb.tags).toEqual(
      expect.arrayContaining(['serafuku, sailor collar, blue sailor collar, red neckerchief, pleated skirt, blue skirt', 'セーラー服(紺)']),
    )

    const anime = index.items.find((entry) => entry.id === 'gia-anime-spr-0001')!
    expect(anime).toMatchObject({
      sourceId: 'gia-anime-costumes',
      author: 'ギア (@giaaibusi)',
      thumb: 'https://ai-costume-anime-gallery.pages.dev/thumbs/SPR-0001.webp',
      facets: { category: ['春季穿搭'], origin: ['ギア 动漫'] },
    })

    const shisei = index.items.find((entry) => entry.id === 'shisei-c001')!
    expect(shisei).toMatchObject({
      sourceId: 'shisei-costumes',
      author: 'wquguru',
      license: 'CC0-1.0',
      thumb: 'https://ai-pose-gallery.anhao.app/thumbs/costumes/shisei/costume_C001_front.webp',
      facets: { category: ['中国历代'], origin: ['Shisei 中国历代'] },
    })

    expect(index.sources.map((source) => source.id)).toEqual([
      'anhao-portraits',
      'anhao-poses',
      'gia-costumes',
      'gia-anime-costumes',
      'shisei-costumes',
      'charadb-costumes',
    ])
    expect(index.allowedHosts).toEqual([
      'ai-pose-gallery.anhao.app',
      'ai-costume-gallery.pages.dev',
      'ai-costume-anime-gallery.pages.dev',
      'charadb-2fi.pages.dev',
    ])
    expect(index.updatedAt).toBe('2026-12-31')
  })

  it('marks underwear/lingerie and sensual outfits as R18', () => {
    const index = buildShootCatalogIndex(
      {
        portraits: [],
        poses: [],
        outfits: {
          gia: [{ ...REAL_COSTUME_GIA, id: 'WIN-0001', 分类: '内衣・睡衣' }],
          giaAnime: [],
          shisei: [],
          charadb: [{ ...REAL_COSTUME_CHARADB, id: 'charadb-X001', 分类: '运动', 敏感: true }],
        },
      },
      { nowMs: NOW },
    )
    expect(index.items.find((entry) => entry.id === 'win-0001')).toMatchObject({ rating: 'r18', nsfw: true })
    expect(index.items.find((entry) => entry.id === 'charadb-x001')).toMatchObject({ rating: 'r18', nsfw: true })
  })
})

describe('shoot full catalog fetching, caching and offline fallback', () => {
  it('fetches all six origin files, caches under the data root and merges the bundled 26 entries', async () => {
    const fetchMock = stubCatalog(rawCatalog())
    const response = await fetchShootAssetCatalog({ settings, now: () => NOW })
    expect(response.stale).toBe(false)
    expect(response.fallback).toBeUndefined()
    expect(response.index.sources).toHaveLength(SHOOT_CATALOG_SOURCES.length)
    // 3 of the 7 runtime sample pictures duplicate bundled curated entries; dedupe folds them into the bundled ids.
    expect(response.index.items).toHaveLength(26 + 4)
    const cacheFile = join(dataRoot(), 'cache', 'shoot-catalog.json')
    expect(existsSync(cacheFile)).toBe(true)
    const cached = JSON.parse(readFileSync(cacheFile, 'utf8')) as { fetchedAt: string; index: { items: unknown[] } }
    expect(cached.fetchedAt).toBe('2026-12-31T04:00:00.000Z')
    expect(cached.index.items).toHaveLength(7)

    const callsAfterFirst = fetchMock.mock.calls.length
    const second = await fetchShootAssetCatalog({ settings, now: () => NOW + 1000 })
    expect(second.stale).toBe(false)
    expect(second.index.items).toHaveLength(26 + 4)
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst)

    await fetchShootAssetCatalog({ settings, force: true, now: () => NOW + 2000 })
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst + 6)
  })

  it('falls back to the cached full catalog plus bundled entries when the origin fails', async () => {
    stubCatalog(rawCatalog())
    await fetchShootAssetCatalog({ settings, now: () => NOW })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline')
      }),
    )
    const fallback = await fetchShootAssetCatalog({ settings, force: true, now: () => NOW + SHOOT_CATALOG_MAX_AGE_MS + 1000 })
    expect(fallback.stale).toBe(true)
    expect(fallback.fallback).toBe('cache')
    expect(fallback.fetchedAt).toBe('2026-12-31T04:00:00.000Z')
    expect(fallback.error).toContain('offline')
    expect(fallback.index.items).toHaveLength(26 + 4)
    expect(fallback.index.items.some((item) => item.id === 'full-sexy-p001-front')).toBe(true)
  })

  it('falls back to the bundled 26 entries with a clear marker when neither origin nor cache exists', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline')
      }),
    )
    const fallback = await fetchShootAssetCatalog({ settings, now: () => NOW })
    expect(fallback.stale).toBe(true)
    expect(fallback.fallback).toBe('bundled')
    expect(fallback.error).toContain('offline')
    expect(fallback.index.items).toHaveLength(26)
    expect(fallback.index.sources.map((source) => source.id)).toEqual(SHOOT_CATALOG_SOURCES.map((source) => source.id))
    expect(fallback.index.items.every((item) => Boolean(item.facets))).toBe(true)
  })

  it('resolves a runtime catalog item thumb through the allowed-host cache', async () => {
    const raw = rawCatalog()
    raw.portraits = [
      {
        ...REAL_PORTRAIT,
        id: 'abc123def45',
        标题: '测试运行时人像',
        缩略图: 'thumbs/portrait/abc123def45.webp',
        原图: 'img/portrait/abc123def45.webp',
      },
    ]
    stubCatalog(raw, png(8, 8))
    await fetchShootAssetCatalog({ settings, now: () => NOW })
    const result = await fetchShootAsset(
      { sourceId: 'anhao-portraits', assetId: 'abc123def45', projectId: 'project-1', kind: 'thumb' },
      { settings, now: () => NOW },
    )
    expect(result).toMatchObject({ kind: 'thumb', cached: false, width: 8, height: 8 })
    expect(result.url.startsWith('clover://local')).toBe(true)
  })

  it('marks suggestive upper-body poses as R18 as well', () => {
    const index = buildShootCatalogIndex(
      {
        portraits: [],
        poses: [{ ...REAL_POSE_SFW, id: 'upper_bold_P001_front', 体系: '上半身单人', 分类: '性感・大胆系', 姿势名称: '大胆系' }],
        outfits: { gia: [], giaAnime: [], shisei: [], charadb: [] },
      },
      { nowMs: NOW },
    )
    expect(index.items[0]).toMatchObject({ id: 'upper-bold-p001-front', rating: 'r18', nsfw: true })
  })

  it('keeps bundled and runtime entries deduplicated by picture when merging', () => {
    const runtime = buildShootCatalogIndex(rawCatalog(), { nowMs: NOW })
    const merged = mergeShootIndices(bundledShootIndex(), runtime)
    const portrait = merged.items.filter((item) => item.full.endsWith('f71f980dde3.webp'))
    expect(portrait).toHaveLength(1)
    expect(portrait[0]!.id).toBe('anhao-portrait-short-standard')
    expect(portrait[0]!.facets).toEqual({ hairLength: ['短发'], section: ['正脸参考'], hairstyle: ['标准基础款'] })
    // ギア写实 and ギア动漫 reuse SPR-0001.webp: different sources must stay separate entries.
    const spr = merged.items.filter((item) => item.category === 'outfit' && /\/SPR-0001\.(webp|png)$/.test(item.full))
    expect(spr.map((item) => item.sourceId).sort()).toEqual(['gia-anime-costumes', 'gia-costumes'])
  })
})
