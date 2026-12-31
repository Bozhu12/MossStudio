import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SHOOT_INDEX_URL, SHOOT_INDEX_URL_ENV, SHOOT_INDEX_JSDELIVR_URL } from '@shared/shootIndex'
import type { ShootAssetIndex } from '@shared/types'
import { fetchShootAsset, fetchShootAssetIndex, isAllowedShootAssetUrl, shootIndexCandidates } from '@main/services/shootAssets'
import { useTempDataRoot } from '@test/helpers/tempDir'
import { settingsFixture } from '../../mocks/backend/fixtures'
import { shootIndexFixture } from '../../mocks/backend/shoot'

const dataRoot = useTempDataRoot()
const INDEX_URL = 'https://index.test/index.json'
const ALT_INDEX_URL = 'https://alt-index.test/index.json'
const settings = settingsFixture({ networkMode: 'direct', shootAssetCacheMb: 256 })

function png(width: number, height: number, tag = 0): Buffer {
  const header = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0)
  header.writeUInt32BE(13, 8)
  header.write('IHDR', 12, 'ascii')
  header.writeUInt32BE(width, 16)
  header.writeUInt32BE(height, 20)
  return tag ? Buffer.concat([header, Buffer.from([tag])]) : header
}

function jsonResponse(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

/** fetch stub routing the index URL to `index` and picture URLs to `image(url)`. */
function stub(index: ShootAssetIndex, image: (url: string) => Buffer | Promise<Response>) {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = String(input)
    if (url === INDEX_URL) return jsonResponse(index)
    if (url.startsWith('https://assets.shoot.test/')) {
      const outcome = await image(url)
      return Buffer.isBuffer(outcome)
        ? new Response(new Uint8Array(outcome), { status: 200, headers: { 'content-type': 'image/png' } })
        : outcome
    }
    throw new Error(`unexpected fetch ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

beforeEach(() => {
  vi.stubEnv(SHOOT_INDEX_URL_ENV, INDEX_URL)
})

describe('shoot index URL', () => {
  it('overrides the index URL from the environment', () => {
    expect(shootIndexCandidates(settings)).toEqual([INDEX_URL])
  })

  it('uses GitHub Raw and jsDelivr by default, and Raw only in direct mode', () => {
    vi.stubEnv(SHOOT_INDEX_URL_ENV, '')
    expect(shootIndexCandidates(settingsFixture({ networkMode: 'direct' }))).toEqual([SHOOT_INDEX_URL])
    const auto = shootIndexCandidates(settingsFixture({ networkMode: 'auto' }))
    expect(auto.slice(0, 2)).toEqual([SHOOT_INDEX_JSDELIVR_URL, SHOOT_INDEX_URL])
    expect(auto.some((url) => url.startsWith('https://ghproxy.net/https://raw.githubusercontent.com/'))).toBe(true)
  })
})

describe('shoot index fetching', () => {
  it('fetches, validates and caches the index within its freshness window', async () => {
    const index = shootIndexFixture()
    const fetchMock = stub(index, () => png(8, 8))
    const first = await fetchShootAssetIndex({ settings })
    expect(first).toMatchObject({ stale: false, index })
    const second = await fetchShootAssetIndex({ settings })
    expect(second.stale).toBe(false)
    expect(second.index).toEqual(index)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('falls back to the last cached index with a stale marker when offline', async () => {
    const index = shootIndexFixture()
    stub(index, () => png(8, 8))
    const first = await fetchShootAssetIndex({ settings })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline')
      }),
    )
    const fallback = await fetchShootAssetIndex({ settings, force: true })
    expect(fallback.stale).toBe(true)
    expect(fallback.index).toEqual(index)
    expect(fallback.fetchedAt).toBe(first.fetchedAt)
    expect(fallback.error).toContain('offline')
  })

  it('refetches immediately when the cached url is no longer in the current candidate chain', async () => {
    const firstIndex = shootIndexFixture()
    const secondIndex = shootIndexFixture({ updatedAt: '2027-01-01' })
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url === INDEX_URL) return jsonResponse(firstIndex)
      if (url === ALT_INDEX_URL) return jsonResponse(secondIndex)
      throw new Error(`unexpected fetch ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const now = (): number => 1_000_000
    const first = await fetchShootAssetIndex({ settings, now })
    expect(first.index).toEqual(firstIndex)
    vi.stubEnv(SHOOT_INDEX_URL_ENV, ALT_INDEX_URL)
    const second = await fetchShootAssetIndex({ settings, now })
    expect(second).toMatchObject({ stale: false, index: secondIndex })
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([INDEX_URL, ALT_INDEX_URL])
  })

  it('keeps using the fresh cache while the cached url stays in the candidate chain', async () => {
    const index = shootIndexFixture()
    const fetchMock = stub(index, () => png(8, 8))
    const now = (): number => 1_000_000
    const first = await fetchShootAssetIndex({ settings, now })
    const second = await fetchShootAssetIndex({ settings, now })
    expect(first.stale).toBe(false)
    expect(second).toMatchObject({ stale: false, index })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('falls back to the old cached copy marked stale when the url changed and the refresh fails', async () => {
    const oldIndex = shootIndexFixture()
    stub(oldIndex, () => png(8, 8))
    const now = (): number => 1_000_000
    const first = await fetchShootAssetIndex({ settings, now })
    vi.stubEnv(SHOOT_INDEX_URL_ENV, ALT_INDEX_URL)
    const failed = vi.fn(async (_input: string | URL | Request) => {
      throw new Error('offline')
    })
    vi.stubGlobal('fetch', failed)
    const fallback = await fetchShootAssetIndex({ settings, now })
    expect(fallback).toMatchObject({ stale: true, index: oldIndex, fetchedAt: first.fetchedAt })
    expect(fallback.error).toContain('offline')
    expect(failed).toHaveBeenCalledTimes(1)
    expect(String(failed.mock.calls[0]![0])).toBe(ALT_INDEX_URL)
  })

  it('fails with E_SHOOT_INDEX when offline and nothing is cached', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline')
      }),
    )
    await expect(fetchShootAssetIndex({ settings })).rejects.toMatchObject({ code: 'E_SHOOT_INDEX' })
  })

  it('refetches when the saved index cache is corrupted', async () => {
    const cacheFile = join(dataRoot(), 'cache', 'shoot-index.json')
    mkdirSync(join(dataRoot(), 'cache'), { recursive: true })
    writeFileSync(cacheFile, '{ broken', 'utf8')
    const index = shootIndexFixture()
    const fetchMock = stub(index, () => png(8, 8))
    const result = await fetchShootAssetIndex({ settings })
    expect(result.index).toEqual(index)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(JSON.parse(readFileSync(cacheFile, 'utf8'))).toMatchObject({ index: { version: 1 } })
  })

  it('aborts the index request when it times out', async () => {
    const fetchMock = vi.fn((_: string | URL | Request, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })), { once: true })
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchShootAssetIndex({ settings, indexTimeoutMs: 20 })).rejects.toMatchObject({
      code: 'E_SHOOT_TIMEOUT',
    })
  })
})

describe('shoot asset fetching', () => {
  it('rejects picture URLs whose host is not in allowedHosts', async () => {
    const index = shootIndexFixture({ allowedHosts: ['allowed.shoot.test'] })
    const fetchMock = stub(index, () => png(8, 8))
    expect(isAllowedShootAssetUrl('https://assets.shoot.test/a.png', index.allowedHosts)).toBe(false)
    expect(isAllowedShootAssetUrl('http://allowed.shoot.test/a.png', index.allowedHosts)).toBe(false)
    await expect(
      fetchShootAsset({ sourceId: 'anhao-portraits', assetId: 'anhao-portrait-001', projectId: 'project-1' }, { settings }),
    ).rejects.toMatchObject({ code: 'E_SHOOT_HOST' })
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('assets.shoot.test'))).toBe(false)
  })

  it('caches thumbnails and refetches when a cached file is corrupted', async () => {
    const index = shootIndexFixture()
    const bytes = png(8, 8, 1)
    const fetchMock = stub(index, () => bytes)
    const input = { sourceId: 'anhao-portraits', assetId: 'anhao-portrait-001', projectId: 'project-1', kind: 'thumb' as const }
    const first = await fetchShootAsset(input, { settings })
    expect(first).toMatchObject({ kind: 'thumb', cached: false, width: 8, height: 8 })
    expect(existsSync(first.path)).toBe(true)
    expect(first.url).toBe(`clover://local?path=${encodeURIComponent(first.path)}`)

    const hit = await fetchShootAsset(input, { settings })
    expect(hit).toMatchObject({ kind: 'thumb', cached: true, path: first.path })
    const imageCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).includes('assets.shoot.test')).length
    expect(imageCalls()).toBe(1)

    writeFileSync(first.path, 'not an image', 'utf8')
    const recovered = await fetchShootAsset(input, { settings })
    expect(recovered.cached).toBe(false)
    expect(imageCalls()).toBe(2)
    expect(readFileSync(recovered.path)).toEqual(bytes)
  })

  it('evicts the least recently used thumbnails to stay under the cache limit', async () => {
    const index = shootIndexFixture()
    const bytes = png(8, 8, 2)
    stub(index, () => bytes)
    let now = 1_000
    const options = () => ({ settings, cacheLimitBytes: 50, now: () => now })
    const input = (assetId: string) => ({
      sourceId: assetId.startsWith('curated') ? 'curated-outfits' : 'anhao-portraits',
      assetId,
      projectId: 'project-1',
      kind: 'thumb' as const,
    })

    const first = await fetchShootAsset(input('anhao-portrait-001'), options())
    now = 2_000
    const second = await fetchShootAsset(input('anhao-portrait-002'), options())
    // Touch the first one so the second becomes the least recently used.
    now = 3_000
    const touched = await fetchShootAsset(input('anhao-portrait-001'), options())
    expect(touched.cached).toBe(true)
    now = 4_000
    const third = await fetchShootAsset(input('curated-outfit-001'), options())

    expect(existsSync(first.path)).toBe(true)
    expect(existsSync(second.path)).toBe(false)
    expect(existsSync(third.path)).toBe(true)
    const cacheRoot = join(dataRoot(), 'cache', 'shoot-assets')
    const files = readdirSync(join(cacheRoot, 'thumbs', 'anhao-portraits'))
    expect(files).toEqual(['anhao-portrait-001.png'])
  })

  it('imports the full picture into project assets and dedupes the same bytes', async () => {
    const index = shootIndexFixture()
    const bytes = png(16, 16, 3)
    stub(index, () => bytes)
    const input = { sourceId: 'anhao-portraits', assetId: 'anhao-portrait-001', projectId: 'project-1', kind: 'full' as const }
    const first = await fetchShootAsset(input, { settings })
    const second = await fetchShootAsset(input, { settings })
    expect(first).toMatchObject({ kind: 'full', cached: false, width: 16, height: 16 })
    expect(second.path).toBe(first.path)
    expect(first.path.startsWith(join(dataRoot(), 'projects', 'project-1', 'assets'))).toBe(true)
    expect(readdirSync(join(dataRoot(), 'projects', 'project-1', 'assets'))).toEqual([first.path.split(/[\\/]/).at(-1)])
    expect(readFileSync(first.path)).toEqual(bytes)
  })

  it('refuses an unknown asset and aborts a timed-out picture download', async () => {
    const index = shootIndexFixture()
    const fetchMock = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url === INDEX_URL) return Promise.resolve(jsonResponse(index))
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })), { once: true })
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    await expect(
      fetchShootAsset({ sourceId: 'anhao-portraits', assetId: 'missing', projectId: 'project-1' }, { settings }),
    ).rejects.toMatchObject({ code: 'E_NOT_FOUND' })
    await expect(
      fetchShootAsset(
        { sourceId: 'anhao-portraits', assetId: 'anhao-portrait-001', projectId: 'project-1', kind: 'thumb' },
        { settings, timeoutMs: 20 },
      ),
    ).rejects.toMatchObject({ code: 'E_SHOOT_TIMEOUT' })
  })
})
