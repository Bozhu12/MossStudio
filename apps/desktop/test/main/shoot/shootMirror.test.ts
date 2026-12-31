import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SHOOT_CATALOG_FILES, SHOOT_CATALOG_ORIGIN, SHOOT_MIRROR_SOURCES } from '@shared/shootIndex'
import {
  annotateOfflinePack,
  assertMirrorSourceAllowed,
  clearShootMirror,
  findMirroredAssetFile,
  getShootMirrorStatus,
  isMirrorSourceAllowed,
  startShootMirror,
  waitForShootMirrorRun,
} from '@main/services/shootMirror'
import { fetchShootAsset, fetchShootAssetCatalog } from '@main/services/shootAssets'
import { useTempDataRoot } from '@test/helpers/tempDir'
import { settingsFixture } from '../../mocks/backend/fixtures'

const dataRoot = useTempDataRoot()
const settings = settingsFixture({
  networkMode: 'direct',
  shootOfflinePackEnabled: true,
  shootMirrorLimitMb: 512,
})

function png(width: number, height: number, tag = 0): Buffer {
  const header = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0)
  header.writeUInt32BE(13, 8)
  header.write('IHDR', 12, 'ascii')
  header.writeUInt32BE(width, 16)
  header.writeUInt32BE(height, 20)
  return tag ? Buffer.concat([header, Buffer.from([tag])]) : header
}

const PORTRAITS = [
  {
    id: 'portrait-001',
    分区: '正脸参考',
    发长: '短发',
    发型名称: '标准基础款',
    标题: '短发・标准款',
    缩略图: 'thumbs/portrait/portrait-001.webp',
    原图: 'img/portrait/portrait-001.webp',
  },
  {
    id: 'portrait-002',
    分区: '正脸参考',
    发长: '长发',
    发型名称: '长直发',
    标题: '长发・直发',
    缩略图: 'thumbs/portrait/portrait-002.webp',
    原图: 'img/portrait/portrait-002.webp',
  },
]
const SHISEI = [
  {
    id: 'shisei-001',
    source: 'shisei',
    分类: '中国历代',
    服装名称: '商・上衣下裳',
    缩略图: 'thumbs/costumes/shisei/shisei-001.webp',
    原图: 'img/costumes/shisei/shisei-001.webp',
  },
]

const CATALOG_URLS = new Set([
  `${SHOOT_CATALOG_ORIGIN}${SHOOT_CATALOG_FILES.portraits}`,
  `${SHOOT_CATALOG_ORIGIN}${SHOOT_CATALOG_FILES.outfitsShisei}`,
])

interface StubOptions {
  failUrl?: (url: string) => boolean
  bytesFor?: (url: string) => Buffer
  imageDelay?: () => Promise<void>
  record?: { imageStarts: number[]; active: number; maxActive: number }
}

function stubFetch(options: StubOptions = {}) {
  const record = options.record ?? { imageStarts: [] as number[], active: 0, maxActive: 0 }
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (CATALOG_URLS.has(url)) {
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      const body = url.endsWith('portrait-zh.json') ? PORTRAITS : SHISEI
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    expect(url.startsWith(`${SHOOT_CATALOG_ORIGIN}/`)).toBe(true)
    record.imageStarts.push(Date.now())
    record.active += 1
    record.maxActive = Math.max(record.maxActive, record.active)
    try {
      await options.imageDelay?.()
      if (options.failUrl?.(url)) {
        return new Response('boom', { status: 500 })
      }
      const bytes = options.bytesFor?.(url) ?? png(8, 8, 1)
      const name = url.split('/').at(-1) ?? 'image'
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: { 'content-type': 'image/webp', etag: `"etag-${name}"` },
      })
    } finally {
      record.active -= 1
    }
  })
  vi.stubGlobal('fetch', fetchMock)
  return { fetchMock, record }
}

function mirrorDir(): string {
  return join(dataRoot(), 'shoot-mirror')
}

function fastClock(): { now: () => number; sleep: (ms: number) => Promise<void> } {
  let value = 1_700_000_000_000
  return {
    now: () => value,
    sleep: async (ms: number) => {
      value += ms
    },
  }
}

beforeEach(() => {
  rmSync(mirrorDir(), { recursive: true, force: true })
})

describe('CC0 offline pack licence gate', () => {
  it('only whitelists the two CC0 1.0 sources and rejects any other download request', async () => {
    expect(SHOOT_MIRROR_SOURCES['shisei-costumes'].licenseSource).toContain('LICENSE-images')
    expect(isMirrorSourceAllowed('anhao-portraits')).toBe(true)
    expect(isMirrorSourceAllowed('shisei-costumes')).toBe(true)
    expect(isMirrorSourceAllowed('anhao-portraits', 'CC0-1.0')).toBe(true)
    // Wrong or missing index licence fails even for a whitelisted source id.
    expect(isMirrorSourceAllowed('anhao-portraits', 'AI-Reference-Only')).toBe(false)
    // Hard-coded whitelist rejects the four non-CC0 sources.
    for (const sourceId of ['anhao-poses', 'gia-costumes', 'gia-anime-costumes', 'charadb-costumes']) {
      expect(isMirrorSourceAllowed(sourceId)).toBe(false)
      expect(isMirrorSourceAllowed(sourceId, 'CC0-1.0')).toBe(false)
      expect(() => assertMirrorSourceAllowed(sourceId)).toThrow()
    }

    const { fetchMock } = stubFetch()
    await expect(startShootMirror({ sources: ['gia-costumes'] }, { settings, fetchImpl: fetch })).rejects.toMatchObject({
      code: 'E_SHOOT_MIRROR_LICENSE',
    })
    await expect(startShootMirror({ sources: ['anhao-portraits', 'anhao-poses'] }, { settings, fetchImpl: fetch })).rejects.toMatchObject({
      code: 'E_SHOOT_MIRROR_LICENSE',
    })
    expect(fetchMock).not.toHaveBeenCalled()
    // Nothing of a rejected request was written.
    expect(existsSync(mirrorDir())).toBe(false)
  })

  it('refuses to read a mirrored file for a non-CC0 source even if a file exists on disk', () => {
    const target = join(mirrorDir(), 'gia-costumes', 'full', 'gia-001.webp')
    mkdirSync(join(mirrorDir(), 'gia-costumes', 'full'), { recursive: true })
    writeFileSync(target, png(8, 8))
    expect(findMirroredAssetFile('gia-costumes', 'gia-001', 'full')).toBeNull()
    expect(findMirroredAssetFile('anhao-portraits', 'portrait-001', 'full')).toBeNull()
  })
})

describe('CC0 offline pack download', () => {
  it('stores thumbnails, originals, manifest.jsonl and only the two CC0 catalog JSON files', async () => {
    const imageBody = png(8, 8, 7)
    const { fetchMock } = stubFetch({ bytesFor: () => imageBody })
    const fast = fastClock()
    await startShootMirror({}, { settings, fetchImpl: fetch as typeof fetch, now: fast.now, sleep: fast.sleep })
    await waitForShootMirrorRun()

    const status = await getShootMirrorStatus({ settings })
    expect(status.state).toBe('done')
    expect(status.downloaded).toBe(3)
    expect(status.downloadedFiles).toBe(6)
    expect(status.totalFiles).toBe(6)
    expect(status.catalogSaved).toBe(true)
    expect(status.bytes).toBe(imageBody.byteLength * 6)
    expect(status.sources.find((source) => source.id === 'anhao-portraits')?.downloaded).toBe(2)
    expect(status.sources.find((source) => source.id === 'shisei-costumes')?.downloaded).toBe(1)

    const root = mirrorDir()
    const fullPath = join(root, 'anhao-portraits', 'full', 'portrait-001.webp')
    const thumbPath = join(root, 'anhao-portraits', 'thumb', 'portrait-001.webp')
    const shiseiPath = join(root, 'shisei-costumes', 'full', 'shisei-001.webp')
    for (const path of [fullPath, thumbPath, shiseiPath]) expect(existsSync(path)).toBe(true)
    expect(readFileSync(fullPath)).toEqual(imageBody)

    const manifestLines = readFileSync(join(root, 'manifest.jsonl'), 'utf8').trim().split(/\r?\n/)
    expect(manifestLines).toHaveLength(6)
    const entries = manifestLines.map((line) => JSON.parse(line) as Record<string, unknown>)
    for (const entry of entries) {
      expect(entry).toMatchObject({
        sourceId: expect.stringMatching(/^(anhao-portraits|shisei-costumes)$/),
        license: 'CC0-1.0',
        bytes: imageBody.byteLength,
        sha256: createHash('sha256').update(imageBody).digest('hex'),
      })
      expect(typeof entry.url).toBe('string')
      expect(String(entry.etag)).toMatch(/^"etag-/)
      expect(typeof entry.fetchedAt).toBe('string')
      expect(Number.isNaN(Date.parse(String(entry.fetchedAt)))).toBe(false)
      expect(existsSync(join(root, String(entry.file)))).toBe(true)
    }
    const fetchedFull = entries.find((entry) => entry.assetId === 'portrait-001' && entry.kind === 'full')
    expect(fetchedFull?.url).toBe(`${SHOOT_CATALOG_ORIGIN}/img/portrait/portrait-001.webp`)

    // Only the two CC0 catalog files are saved in the offline pack.
    const catalogFiles = readdirSync(join(root, 'catalog')).sort()
    expect(catalogFiles).toEqual(['costume-shisei-zh.json', 'portrait-zh.json'])
    // Metadata requests + 3 assets x (thumb + full) image requests.
    expect(fetchMock.mock.calls.filter(([input]) => !CATALOG_URLS.has(String(input)))).toHaveLength(6)
  })

  it('resumes by skipping files whose manifest size matches and refetches only missing or mismatched ones', async () => {
    stubFetch()
    const fast = fastClock()
    await startShootMirror({}, { settings, fetchImpl: fetch as typeof fetch, now: fast.now, sleep: fast.sleep })
    await waitForShootMirrorRun()
    expect((await getShootMirrorStatus({ settings })).downloaded).toBe(3)

    // Resume with no network at all: saved CC0 catalogs are reused and every valid file is skipped.
    const offlineFetch = vi.fn(async (input: string | URL | Request) => {
      throw new Error(`offline ${String(input)}`)
    })
    vi.stubGlobal('fetch', offlineFetch)
    await startShootMirror({}, { settings, fetchImpl: fetch as typeof fetch })
    await waitForShootMirrorRun()
    expect(offlineFetch.mock.calls.some(([input]) => String(input).includes('/data/'))).toBe(true)
    const afterOffline = await getShootMirrorStatus({ settings })
    expect(afterOffline.state).toBe('done')
    expect(afterOffline.downloaded).toBe(3)
    expect(afterOffline.downloadedFiles).toBe(6)
    expect(offlineFetch.mock.calls.filter(([input]) => !CATALOG_URLS.has(String(input)))).toHaveLength(0)

    // Delete one full file and corrupt another: the next run refetches exactly those two.
    const root = mirrorDir()
    const missing = join(root, 'anhao-portraits', 'full', 'portrait-002.webp')
    rmSync(missing, { force: true })
    const corrupted = join(root, 'shisei-costumes', 'thumb', 'shisei-001.webp')
    writeFileSync(corrupted, png(8, 8, 99).subarray(0, 3))

    const { fetchMock } = stubFetch()
    await startShootMirror({}, { settings, fetchImpl: fetch as typeof fetch, now: fast.now, sleep: fast.sleep })
    await waitForShootMirrorRun()
    const imageUrls = fetchMock.mock.calls.map(([input]) => String(input)).filter((url) => !CATALOG_URLS.has(url))
    expect(imageUrls).toHaveLength(2)
    expect(
      imageUrls.some((url) => url.endsWith('/img/portrait/portrait-002.webp')) &&
        imageUrls.some((url) => url.endsWith('/thumbs/costumes/shisei/shisei-001.webp')),
    ).toBe(true)
    const final = await getShootMirrorStatus({ settings })
    expect(final.state).toBe('done')
    expect(final.downloaded).toBe(3)
    expect(final.downloadedFiles).toBe(6)
  })

  it('leaves a .tmp marker after a failed file, keeps the rest, and succeeds on retry', async () => {
    const failing = stubFetch({ failUrl: (url) => url.endsWith('/img/portrait/portrait-001.webp') })
    await startShootMirror({}, { settings, fetchImpl: fetch as typeof fetch, concurrency: 1 })
    await waitForShootMirrorRun()
    expect(failing.fetchMock).toHaveBeenCalled()
    const afterFail = await getShootMirrorStatus({ settings })
    expect(afterFail.state).toBe('error')
    expect(afterFail.error).toContain('下载失败')
    expect(afterFail.downloaded).toBe(2)
    const target = join(mirrorDir(), 'anhao-portraits', 'full', 'portrait-001.webp')
    expect(existsSync(target)).toBe(false)
    expect(existsSync(`${target}.tmp`)).toBe(true)
    const manifestLines = readFileSync(join(mirrorDir(), 'manifest.jsonl'), 'utf8').trim().split(/\r?\n/)
    expect(manifestLines).toHaveLength(5)
    const entries = manifestLines.map((line) => JSON.parse(line) as { assetId: string; kind: string })
    expect(entries.some((entry) => entry.assetId === 'portrait-001' && entry.kind === 'full')).toBe(false)

    stubFetch()
    await startShootMirror({}, { settings, fetchImpl: fetch as typeof fetch })
    await waitForShootMirrorRun()
    expect(existsSync(target)).toBe(true)
    expect(existsSync(`${target}.tmp`)).toBe(false)
    const final = await getShootMirrorStatus({ settings })
    expect(final.state).toBe('done')
    expect(final.downloaded).toBe(3)
    expect(final.downloadedFiles).toBe(6)
  })

  it('stops before exceeding the configured size limit', async () => {
    stubFetch()
    const limitBytes = 40
    await startShootMirror({}, { settings, fetchImpl: fetch as typeof fetch, limitBytes })
    await waitForShootMirrorRun()
    const status = await getShootMirrorStatus({ settings })
    expect(status.state).toBe('error')
    expect(status.error).toContain('体积上限')
    expect(status.bytes).toBeLessThanOrEqual(limitBytes)
    expect(status.downloadedFiles).toBe(1)
    expect(status.downloaded).toBe(0)
  })

  it('bounds concurrency to 4 and keeps at least 150 ms between picture request starts', async () => {
    const record = { imageStarts: [] as number[], active: 0, maxActive: 0 }
    const { fetchMock } = stubFetch({
      record,
      imageDelay: () => new Promise<void>((resolve) => setTimeout(resolve, 500)),
    })
    await startShootMirror({}, { settings, fetchImpl: fetch as typeof fetch })
    await waitForShootMirrorRun()
    expect(record.imageStarts).toHaveLength(6)
    expect(record.maxActive).toBeLessThanOrEqual(4)
    expect(record.maxActive).toBeGreaterThan(1)
    for (let index = 1; index < record.imageStarts.length; index += 1) {
      expect(record.imageStarts[index]! - record.imageStarts[index - 1]!).toBeGreaterThanOrEqual(150)
    }
    expect(fetchMock).toHaveBeenCalled()
  }, 15_000)

  it('clears the whole offline pack folder and resets the status', async () => {
    stubFetch()
    const fast = fastClock()
    await startShootMirror({}, { settings, fetchImpl: fetch as typeof fetch, now: fast.now, sleep: fast.sleep })
    await waitForShootMirrorRun()
    expect(existsSync(mirrorDir())).toBe(true)
    const cleared = await clearShootMirror()
    expect(existsSync(mirrorDir())).toBe(false)
    expect(cleared.state).toBe('idle')
    expect(cleared.downloaded).toBe(0)
    expect(cleared.bytes).toBe(0)
  })
})

describe('reading the CC0 offline pack offline', () => {
  it('lists the CC0 offline catalog, annotates offline items and imports from the mirror without network', async () => {
    const imageBytes = png(12, 10, 5)
    stubFetch({ bytesFor: () => imageBytes })
    const fast = fastClock()
    await startShootMirror({}, { settings, fetchImpl: fetch as typeof fetch, now: fast.now, sleep: fast.sleep })
    await waitForShootMirrorRun()

    // Offline: every network request fails.
    const offlineFetch = vi.fn(async (input: string | URL | Request) => {
      throw new Error(`offline ${String(input)}`)
    })
    vi.stubGlobal('fetch', offlineFetch)

    const reply = await fetchShootAssetCatalog({ settings, force: true, now: () => 1_700_000_500_000 })
    expect(reply.stale).toBe(true)
    expect(reply.fallback).toBe('offline')
    const mirroredIds = ['portrait-001', 'portrait-002', 'shisei-001']
    for (const id of mirroredIds) {
      const item = reply.index.items.find((entry) => entry.id === id)
      expect(item).toBeDefined()
      expect(item?.offlinePack).toBe(true)
    }
    // Bundled curated entries without a mirrored file stay 需联网, as does every non-CC0 source.
    const notMirrored = reply.index.items.filter((item) => !mirroredIds.includes(item.id))
    expect(notMirrored.length).toBeGreaterThan(0)
    for (const item of notMirrored) expect(item.offlinePack).toBe(false)

    const thumb = await fetchShootAsset(
      { sourceId: 'anhao-portraits', assetId: 'portrait-001', projectId: 'verify-project', kind: 'thumb' },
      { settings },
    )
    expect(thumb).toMatchObject({ kind: 'thumb', cached: true, offline: true, width: 12, height: 10 })
    expect(thumb.path.startsWith(join(mirrorDir(), 'anhao-portraits', 'thumb'))).toBe(true)
    expect(thumb.url).toBe(`clover://local?path=${encodeURIComponent(thumb.path)}`)

    const full = await fetchShootAsset(
      { sourceId: 'shisei-costumes', assetId: 'shisei-001', projectId: 'verify-project', kind: 'full' },
      { settings },
    )
    expect(full).toMatchObject({ kind: 'full', offline: true, width: 12, height: 10 })
    expect(full.path.startsWith(join(dataRoot(), 'projects', 'verify-project', 'assets'))).toBe(true)
    expect(readFileSync(full.path)).toEqual(imageBytes)
    expect(offlineFetch.mock.calls.every(([input]) => !String(input).includes('/img/') && !String(input).includes('/thumbs/'))).toBe(true)
  })

  it('marks items as not offline when the offline pack setting is off', () => {
    const index = {
      version: 1,
      updatedAt: '2026-12-31',
      allowedHosts: ['ai-pose-gallery.anhao.app'],
      sources: [
        {
          id: 'anhao-portraits',
          name: 'anhao 人像库',
          author: 'anhao',
          license: 'CC0-1.0',
          licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          homepage: 'https://ai-pose-gallery.anhao.app/',
          rating: 'sfw' as const,
          notes: 'CC0',
          bulkDownloadAllowed: false as const,
        },
      ],
      items: [
        {
          id: 'portrait-001',
          sourceId: 'anhao-portraits',
          name: '人像 01',
          category: 'portrait' as const,
          thumb: 'https://ai-pose-gallery.anhao.app/thumbs/portrait/portrait-001.webp',
          full: 'https://ai-pose-gallery.anhao.app/img/portrait/portrait-001.webp',
          author: 'anhao',
          license: 'CC0-1.0',
          licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          sourceUrl: 'https://ai-pose-gallery.anhao.app/portraits#portrait-001',
          rating: 'sfw' as const,
          tags: ['人像'],
          nsfw: false,
          attribution: false,
          attributionNote: 'CC0',
          createdAt: '2026-12-31',
          offlinePack: true,
        },
      ],
    }
    const annotated = annotateOfflinePack(index, false)
    expect(annotated.items[0]?.offlinePack).toBe(false)
  })
})
