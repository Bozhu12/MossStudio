import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import {
  SHOOT_CATALOG_FILES,
  SHOOT_CATALOG_ORIGIN,
  SHOOT_INDEX_JSDELIVR_URL,
  SHOOT_INDEX_URL,
  SHOOT_INDEX_URL_ENV,
} from '@shared/shootIndex'
import type { Settings, ShootAssetFetchResult, ShootAssetIndex, ShootAssetIndexResponse } from '@shared/types'
import bundledIndexJson from '../../../resources/shoot-index.json'
import { buildShootCatalogIndex, mergeShootIndices } from './shootCatalog'
import { renameWithRetry } from '../lib/atomicWrite'
import { codedError, errorCode } from '../lib/codedError'
import { paths } from '../lib/paths'
import { cloverUrl } from './gallery'
import { readImageHeader } from './imageHeaders'
import { applyGitMirror, githubMirrorChain } from './network'
import { getSettings } from './settings'
import {
  annotateOfflinePack,
  findMirroredAssetFile,
  isMirrorSourceAllowed,
  mirroredFullAssetKeys,
  readOfflineMirrorCatalog,
} from './shootMirror'
import { MAX_IMPORT_BYTES, importImageBytes } from './studioAssets'

/**
 * Remote 出片 asset index and its read-only runtime cache (ADR-0021).
 *
 * The index is metadata only. Thumbnails are fetched from hosts named in the
 * index's `allowedHosts` into `<data root>/cache/shoot-assets/` (LRU, capped by
 * Settings.shootAssetCacheMb); full pictures are imported once into the
 * project's assets through `importImageBytes` (content-hash dedup). Nothing is
 * bundled, mirrored or pre-fetched in bulk.
 */

export const SHOOT_INDEX_TIMEOUT_MS = 15_000
export const SHOOT_ASSET_TIMEOUT_MS = 30_000
export const SHOOT_INDEX_MAX_AGE_MS = 6 * 60 * 60 * 1000
export const SHOOT_CATALOG_TIMEOUT_MS = 15_000
export const SHOOT_CATALOG_MAX_AGE_MS = 6 * 60 * 60 * 1000
/** Keep an offline fallback answer briefly so each thumbnail fetch does not retry the origin. */
const SHOOT_CATALOG_FALLBACK_TTL_MS = 60_000
const USER_AGENT = 'MossStudio'
const DEFAULT_CACHE_MB = 256

const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const HOST_PATTERN = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

const httpsUrl = z.string().refine(
  (value) => {
    try {
      return new URL(value).protocol === 'https:'
    } catch {
      return false
    }
  },
  { message: 'must be an https URL' },
)

const sourceSchema = z.object({
  id: z.string().regex(ID_PATTERN),
  name: z.string().min(1),
  author: z.string().min(1),
  license: z.string().min(1),
  licenseUrl: httpsUrl,
  homepage: httpsUrl,
  rating: z.enum(['sfw', 'r18']),
  notes: z.string().min(1),
  bulkDownloadAllowed: z.literal(false),
})

const itemSchema = z.object({
  id: z.string().regex(ID_PATTERN),
  sourceId: z.string().regex(ID_PATTERN),
  name: z.string().min(1),
  category: z.enum(['portrait', 'outfit', 'pose', 'style']),
  thumb: httpsUrl,
  full: httpsUrl,
  author: z.string(),
  license: z.string().min(1),
  licenseUrl: httpsUrl,
  sourceUrl: httpsUrl,
  rating: z.enum(['sfw', 'r18']),
  tags: z.array(z.string().min(1)),
  nsfw: z.boolean(),
  attribution: z.boolean(),
  attributionNote: z.string(),
  createdAt: z.string().regex(DATE_PATTERN),
  facets: z.record(z.string(), z.array(z.string().min(1))).optional(),
})

const indexSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string().regex(DATE_PATTERN),
  allowedHosts: z.array(z.string().regex(HOST_PATTERN)).min(1),
  sources: z.array(sourceSchema),
  items: z.array(itemSchema),
})

interface ShootIndexCache {
  url: string
  etag: string | null
  fetchedAt: string
  index: ShootAssetIndex
}

export interface ShootAssetOptions {
  settings?: Settings
  /** Override per-request timeout in milliseconds (tests). */
  timeoutMs?: number
  /** Override the index request timeout in milliseconds (tests). */
  indexTimeoutMs?: number
  /** Override the full-catalog metadata request timeout in milliseconds (tests). */
  catalogTimeoutMs?: number
  /** Clock in milliseconds since epoch (tests). */
  now?: () => number
  /** Refresh the index even when the cached copy is still fresh (tests/manual refresh). */
  force?: boolean
  /** Override the cache capacity in bytes (tests); production uses shootAssetCacheMb. */
  cacheLimitBytes?: number
}

export interface ShootAssetFetchInput {
  sourceId: string
  assetId: string
  projectId: string
  kind?: 'thumb' | 'full'
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isTimeout(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name
  return name === 'TimeoutError' || name === 'AbortError'
}

async function requestWithTimeout<T>(
  url: string,
  init: { headers?: Record<string, string>; redirect?: 'follow' },
  timeoutMs: number,
  timeoutMessage: string,
  handle: (response: Response) => Promise<T>,
): Promise<T> {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
    return await handle(response)
  } catch (error) {
    if (isTimeout(error)) throw codedError('E_SHOOT_TIMEOUT', timeoutMessage)
    throw error
  }
}

/**
 * Ordered URLs to try for the index. `MOSSSTUDIO_SHOOT_INDEX_URL` replaces the
 * whole chain; otherwise jsDelivr and GitHub Raw are tried (direct network mode
 * keeps GitHub Raw only), then the GitHub mirrors from `network.ts`.
 */
export function shootIndexCandidates(settings: Settings, env: NodeJS.ProcessEnv = process.env): string[] {
  const override = env[SHOOT_INDEX_URL_ENV]?.trim()
  if (override) return [override]
  if (settings.networkMode === 'direct') return [SHOOT_INDEX_URL]
  const urls = [SHOOT_INDEX_JSDELIVR_URL, SHOOT_INDEX_URL]
  for (const mirror of githubMirrorChain(settings)) urls.push(applyGitMirror(SHOOT_INDEX_URL, mirror))
  return [...new Set(urls)]
}

export function isAllowedShootAssetUrl(url: string, allowedHosts: readonly string[]): boolean {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false
    return allowedHosts.includes(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

/** Validates the remote index shape plus the cross-field rules JSON Schema cannot state. */
export function parseShootIndex(value: unknown): ShootAssetIndex {
  const parsed = indexSchema.safeParse(value)
  if (!parsed.success) throw codedError('E_SHOOT_INDEX', '素材列表格式无效')
  const index = parsed.data
  const sourceIds = new Set<string>()
  for (const source of index.sources) {
    if (sourceIds.has(source.id)) throw codedError('E_SHOOT_INDEX', '素材列表格式无效')
    sourceIds.add(source.id)
  }
  const itemIds = new Set<string>()
  for (const item of index.items) {
    if (itemIds.has(item.id) || !sourceIds.has(item.sourceId)) throw codedError('E_SHOOT_INDEX', '素材列表格式无效')
    if (item.nsfw !== (item.rating === 'r18')) throw codedError('E_SHOOT_INDEX', '素材列表格式无效')
    itemIds.add(item.id)
  }
  return index
}

function readIndexCache(): ShootIndexCache | null {
  try {
    const raw = JSON.parse(readFileSync(paths.shootIndexCache(), 'utf8')) as Partial<ShootIndexCache>
    if (!raw || typeof raw.fetchedAt !== 'string' || !Number.isFinite(Date.parse(raw.fetchedAt))) return null
    const index = parseShootIndex(raw.index)
    return {
      url: typeof raw.url === 'string' ? raw.url : '',
      etag: typeof raw.etag === 'string' ? raw.etag : null,
      fetchedAt: raw.fetchedAt,
      index,
    }
  } catch {
    return null
  }
}

function writeIndexCache(cache: ShootIndexCache): void {
  const file = paths.shootIndexCache()
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  writeFileSync(temporary, JSON.stringify(cache, null, 2), 'utf8')
  renameSync(temporary, file)
}

interface IndexAttempt {
  notModified: boolean
  index?: ShootAssetIndex
  etag: string | null
}

async function requestIndex(url: string, etag: string | null, timeoutMs: number): Promise<IndexAttempt> {
  const headers: Record<string, string> = { 'user-agent': USER_AGENT }
  if (etag) headers['if-none-match'] = etag
  return requestWithTimeout(url, { headers, redirect: 'follow' }, timeoutMs, '素材列表加载超时，请检查网络后重试', async (response) => {
    if (response.status === 304) {
      await response.body?.cancel()
      return { notModified: true, etag }
    }
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(`HTTP ${response.status}`)
    }
    const index = parseShootIndex(await response.json())
    return { notModified: false, index, etag: response.headers.get('etag') }
  })
}

/**
 * Returns the remote asset index, cached for at most six hours with an ETag.
 * Freshness is bound to the source URL: a cached copy is fresh only while the
 * URL it was actually fetched from is still one of the current candidates
 * (changing `MOSSSTUDIO_SHOOT_INDEX_URL`, the repository URL, network mode or
 * mirror chain therefore forces a refresh). When every candidate fails and a
 * previous valid copy exists, returns that copy with `stale: true` and the last
 * error instead of failing, even if its URL is no longer a candidate.
 */
export async function fetchShootAssetIndex(options: ShootAssetOptions = {}): Promise<ShootAssetIndexResponse> {
  const settings = options.settings ?? getSettings()
  const timeoutMs = options.indexTimeoutMs ?? SHOOT_INDEX_TIMEOUT_MS
  const now = options.now?.() ?? Date.now()
  const cache = readIndexCache()
  const candidates = shootIndexCandidates(settings)
  if (!options.force && cache && candidates.includes(cache.url) && now - Date.parse(cache.fetchedAt) < SHOOT_INDEX_MAX_AGE_MS) {
    return { index: cache.index, stale: false, fetchedAt: cache.fetchedAt }
  }
  let lastError: unknown
  for (const url of candidates) {
    try {
      const attempt = await requestIndex(url, cache?.url === url ? cache.etag : null, timeoutMs)
      if (attempt.notModified) {
        if (!cache) throw codedError('E_SHOOT_INDEX', '素材列表格式无效')
        const fetchedAt = new Date(now).toISOString()
        try {
          writeIndexCache({ ...cache, fetchedAt })
        } catch {
          // caching is best effort
        }
        return { index: cache.index, stale: false, fetchedAt }
      }
      const fetchedAt = new Date(now).toISOString()
      const next: ShootIndexCache = { url, etag: attempt.etag, fetchedAt, index: attempt.index! }
      try {
        writeIndexCache(next)
      } catch {
        // caching is best effort
      }
      return { index: next.index, stale: false, fetchedAt }
    } catch (error) {
      lastError = error
    }
  }
  if (cache) {
    return { index: cache.index, stale: true, fetchedAt: cache.fetchedAt, error: errorText(lastError) }
  }
  if (isTimeout(lastError) || errorCode(lastError) === 'E_SHOOT_TIMEOUT') {
    throw codedError('E_SHOOT_TIMEOUT', '素材列表加载超时，请检查网络后重试')
  }
  throw codedError('E_SHOOT_INDEX', '素材列表加载失败，请检查网络后重试')
}

interface ShootCatalogCache {
  fetchedAt: string
  index: ShootAssetIndex
}

let bundledIndexMemo: ShootAssetIndex | null = null
let catalogMemo: { key: string; expiresAt: number; response: ShootAssetIndexResponse } | null = null

function offlinePackEnabled(settings: Settings): boolean {
  return settings.shootOfflinePackEnabled === true
}

/** Changes whenever offline-pack membership could change, so a cached catalog is re-annotated. */
function catalogMemoKey(settings: Settings): string {
  const cacheFile = paths.shootCatalogCache()
  if (!offlinePackEnabled(settings)) return `${cacheFile}|off:`
  return `${cacheFile}|on:${mirroredFullAssetKeys().size}`
}

function offlineAnnotation(index: ShootAssetIndex, settings: Settings): ShootAssetIndex {
  return annotateOfflinePack(index, offlinePackEnabled(settings))
}

/** The 26-entry curated index shipped with the app, used as the last offline fallback. */
export function bundledShootIndex(): ShootAssetIndex {
  if (!bundledIndexMemo) bundledIndexMemo = parseShootIndex(bundledIndexJson)
  return bundledIndexMemo
}

function readCatalogCache(): ShootCatalogCache | null {
  try {
    const raw = JSON.parse(readFileSync(paths.shootCatalogCache(), 'utf8')) as Partial<ShootCatalogCache>
    if (!raw || typeof raw.fetchedAt !== 'string' || !Number.isFinite(Date.parse(raw.fetchedAt))) return null
    const index = parseShootIndex(raw.index)
    return { fetchedAt: raw.fetchedAt, index }
  } catch {
    return null
  }
}

function writeCatalogCache(cache: ShootCatalogCache): void {
  const file = paths.shootCatalogCache()
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  writeFileSync(temporary, JSON.stringify(cache), 'utf8')
  renameSync(temporary, file)
}

async function requestCatalogArray(path: string, timeoutMs: number): Promise<unknown[]> {
  const file = path.split('/').at(-1) ?? path
  const url = `${SHOOT_CATALOG_ORIGIN}${path}`
  return requestWithTimeout(
    url,
    { headers: { 'user-agent': USER_AGENT }, redirect: 'follow' },
    timeoutMs,
    '素材目录加载超时，请检查网络后重试',
    async (response) => {
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error(`${file}: HTTP ${response.status}`)
      }
      const data = (await response.json()) as unknown
      if (!Array.isArray(data)) throw new Error(`${file}: 数据格式无效`)
      return data
    },
  )
}

/**
 * Returns the full runtime catalog mapped from the reference site's public
 * metadata JSON files. A successful copy is cached for six hours in
 * `<data root>/cache/shoot-catalog.json`; when the origin cannot be reached,
 * the last cached copy (if any) and the bundled 26-entry index are served with
 * `stale: true`, the reason and `fallback: 'cache' | 'bundled'`.
 */
export async function fetchShootAssetCatalog(options: ShootAssetOptions = {}): Promise<ShootAssetIndexResponse> {
  const settings = options.settings ?? getSettings()
  const timeoutMs = options.catalogTimeoutMs ?? options.indexTimeoutMs ?? options.timeoutMs ?? SHOOT_CATALOG_TIMEOUT_MS
  const now = options.now?.() ?? Date.now()
  const memoKey = catalogMemoKey(settings)
  if (!options.force && catalogMemo && catalogMemo.key === memoKey && catalogMemo.expiresAt > now) {
    return catalogMemo.response
  }
  if (!options.force) {
    const cache = readCatalogCache()
    if (cache && now - Date.parse(cache.fetchedAt) < SHOOT_CATALOG_MAX_AGE_MS) {
      const response: ShootAssetIndexResponse = {
        index: offlineAnnotation(mergeShootIndices(bundledShootIndex(), cache.index), settings),
        stale: false,
        fetchedAt: cache.fetchedAt,
      }
      catalogMemo = {
        key: memoKey,
        expiresAt: now + Math.max(1, SHOOT_CATALOG_MAX_AGE_MS - (now - Date.parse(cache.fetchedAt))),
        response,
      }
      return response
    }
  }
  try {
    const [portraits, poses, outfitsGia, outfitsGiaAnime, outfitsShisei, outfitsChara] = await Promise.all([
      requestCatalogArray(SHOOT_CATALOG_FILES.portraits, timeoutMs),
      requestCatalogArray(SHOOT_CATALOG_FILES.poses, timeoutMs),
      requestCatalogArray(SHOOT_CATALOG_FILES.outfitsGia, timeoutMs),
      requestCatalogArray(SHOOT_CATALOG_FILES.outfitsGiaAnime, timeoutMs),
      requestCatalogArray(SHOOT_CATALOG_FILES.outfitsShisei, timeoutMs),
      requestCatalogArray(SHOOT_CATALOG_FILES.outfitsChara, timeoutMs),
    ])
    const built = buildShootCatalogIndex(
      {
        portraits,
        poses,
        outfits: { gia: outfitsGia, giaAnime: outfitsGiaAnime, shisei: outfitsShisei, charadb: outfitsChara },
      },
      { nowMs: now, baseUrl: SHOOT_CATALOG_ORIGIN },
    )
    const index = parseShootIndex(built)
    const fetchedAt = new Date(now).toISOString()
    try {
      writeCatalogCache({ fetchedAt, index })
    } catch {
      // caching is best effort
    }
    const response: ShootAssetIndexResponse = {
      index: offlineAnnotation(mergeShootIndices(bundledShootIndex(), index), settings),
      stale: false,
      fetchedAt,
    }
    catalogMemo = {
      key: catalogMemoKey(settings),
      expiresAt: now + SHOOT_CATALOG_MAX_AGE_MS,
      response,
    }
    return response
  } catch (error) {
    const reason =
      isTimeout(error) || errorCode(error) === 'E_SHOOT_TIMEOUT'
        ? '素材目录加载超时，请检查网络后重试'
        : `素材目录加载失败（${errorText(error)}）`
    const offline = offlinePackEnabled(settings) ? await readOfflineMirrorCatalog({ nowMs: now }).catch(() => null) : null
    const cache = readCatalogCache()
    if (cache) {
      const merged = mergeShootIndices(bundledShootIndex(), cache.index)
      const index = offline ? mergeShootIndices(merged, offline) : merged
      const response: ShootAssetIndexResponse = {
        index: offlineAnnotation(index, settings),
        stale: true,
        fetchedAt: cache.fetchedAt,
        error: reason,
        fallback: 'cache',
      }
      catalogMemo = { key: catalogMemoKey(settings), expiresAt: now + SHOOT_CATALOG_FALLBACK_TTL_MS, response }
      return response
    }
    let curated: ShootAssetIndex | null = null
    try {
      const reply = await fetchShootAssetIndex({ ...options, settings, now: () => now })
      curated = reply.index
    } catch {
      curated = null
    }
    const base = curated ? mergeShootIndices(curated, bundledShootIndex()) : bundledShootIndex()
    const index = offline ? mergeShootIndices(offline, base) : base
    const response: ShootAssetIndexResponse = {
      index: offlineAnnotation(index, settings),
      stale: true,
      fetchedAt: new Date(now).toISOString(),
      error: reason,
      fallback: offline ? 'offline' : 'bundled',
    }
    catalogMemo = { key: catalogMemoKey(settings), expiresAt: now + SHOOT_CATALOG_FALLBACK_TTL_MS, response }
    return response
  }
}

/**
 * Index used to resolve one picture fetch. It never blocks on the origin
 * metadata request: the drawer already loaded the catalog (memo/cache), and a
 * cold lookup falls back to the curated/bundled index just like offline mode.
 */
async function shootAssetLookupIndex(options: ShootAssetOptions, now: number): Promise<ShootAssetIndex> {
  const settings = options.settings ?? getSettings()
  const memoKey = catalogMemoKey(settings)
  if (catalogMemo && catalogMemo.key === memoKey && catalogMemo.expiresAt > now) return catalogMemo.response.index
  const cache = readCatalogCache()
  if (cache) return mergeShootIndices(bundledShootIndex(), cache.index)
  if (offlinePackEnabled(settings)) {
    const offline = await readOfflineMirrorCatalog({ nowMs: now }).catch(() => null)
    if (offline) return mergeShootIndices(offline, bundledShootIndex())
  }
  try {
    const reply = await fetchShootAssetIndex({ ...options, settings, now: () => now })
    return mergeShootIndices(reply.index, bundledShootIndex())
  } catch {
    return bundledShootIndex()
  }
}

function cacheLimitBytes(settings: Settings): number {
  const mb = Number(settings.shootAssetCacheMb)
  const value = Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_CACHE_MB
  return Math.floor(value * 1024 * 1024)
}

interface CacheEntry {
  path: string
  size: number
  mtimeMs: number
}

async function collectCacheFiles(root: string): Promise<CacheEntry[]> {
  const out: CacheEntry[] = []
  const walk = async (dir: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.endsWith('.tmp')) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
        continue
      }
      if (!entry.isFile()) continue
      try {
        const info = await stat(full)
        out.push({ path: full, size: info.size, mtimeMs: info.mtimeMs })
      } catch {
        // file went away while scanning
      }
    }
  }
  await walk(root)
  return out
}

/** Drops least recently used files under `root` until the total fits `limitBytes`, never dropping `keep`. */
export async function enforceShootCacheLimit(root: string, limitBytes: number, keep: string): Promise<string[]> {
  const files = await collectCacheFiles(root)
  let total = files.reduce((sum, file) => sum + file.size, 0)
  if (total <= limitBytes) return []
  files.sort((a, b) => a.mtimeMs - b.mtimeMs || a.path.localeCompare(b.path))
  const kept = resolve(keep)
  const removed: string[] = []
  for (const file of files) {
    if (total <= limitBytes) break
    if (resolve(file.path) === kept) continue
    await rm(file.path, { force: true }).catch(() => undefined)
    total -= file.size
    removed.push(file.path)
  }
  return removed
}

async function findCachedThumb(dir: string, assetId: string): Promise<string | null> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return null
  }
  for (const ext of ['png', 'jpg', 'jpeg', 'webp']) {
    const name = `${assetId}.${ext}`
    if (names.includes(name)) return join(dir, name)
  }
  return null
}

async function downloadImage(url: string, timeoutMs: number): Promise<Uint8Array> {
  return requestWithTimeout(
    url,
    { headers: { 'user-agent': USER_AGENT }, redirect: 'follow' },
    timeoutMs,
    '素材下载超时，请检查网络',
    async (response) => {
      if (!response.ok) {
        await response.body?.cancel()
        throw codedError('E_SHOOT_FETCH', `素材下载失败（HTTP ${response.status}）`)
      }
      const declared = Number(response.headers.get('content-length') ?? '')
      if (Number.isFinite(declared) && declared > MAX_IMPORT_BYTES) {
        await response.body?.cancel()
        throw codedError('E_IMAGE_TOO_LARGE', '图片文件太大了（不超过 80 MB）')
      }
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (!bytes.byteLength) throw codedError('E_IMAGE_FORMAT', '图片是空的')
      if (bytes.byteLength > MAX_IMPORT_BYTES) throw codedError('E_IMAGE_TOO_LARGE', '图片文件太大了（不超过 80 MB）')
      return bytes
    },
  )
}

async function fetchThumb(
  sourceId: string,
  assetId: string,
  url: string,
  settings: Settings,
  options: ShootAssetOptions,
  now: number,
): Promise<ShootAssetFetchResult> {
  const limitBytes = options.cacheLimitBytes ?? cacheLimitBytes(settings)
  const cacheRoot = paths.shootAssetCache()
  const dir = join(cacheRoot, 'thumbs', sourceId)
  const cached = await findCachedThumb(dir, assetId)
  if (cached) {
    const bytes = await readFile(cached).catch(() => null)
    const header = bytes ? readImageHeader(bytes) : null
    if (bytes && header && header.width > 0 && header.height > 0) {
      await utimes(cached, new Date(now), new Date(now)).catch(() => undefined)
      await enforceShootCacheLimit(cacheRoot, limitBytes, cached).catch(() => [])
      return { kind: 'thumb', path: cached, url: cloverUrl(cached), width: header.width, height: header.height, cached: true }
    }
    // Corrupted cache file: remove it and fetch a fresh copy below.
    await rm(cached, { force: true }).catch(() => undefined)
  }
  const timeoutMs = options.timeoutMs ?? SHOOT_ASSET_TIMEOUT_MS
  const bytes = await downloadImage(url, timeoutMs)
  const header = readImageHeader(bytes)
  if (!header || header.width < 1 || header.height < 1) throw codedError('E_IMAGE_FORMAT', '素材图片格式无效')
  if (bytes.byteLength > limitBytes) throw codedError('E_IMAGE_TOO_LARGE', '素材缩略图超过缓存容量上限')
  const ext = header.format === 'png' ? 'png' : header.format === 'webp' ? 'webp' : 'jpg'
  const target = join(dir, `${assetId}.${ext}`)
  await mkdir(dir, { recursive: true })
  const temporary = `${target}.${randomUUID()}.tmp`
  await writeFile(temporary, bytes)
  await renameWithRetry(temporary, target)
  await utimes(target, new Date(now), new Date(now)).catch(() => undefined)
  await enforceShootCacheLimit(cacheRoot, limitBytes, target)
  return { kind: 'thumb', path: target, url: cloverUrl(target), width: header.width, height: header.height, cached: false }
}

async function fetchFull(projectId: string, url: string, options: ShootAssetOptions): Promise<ShootAssetFetchResult> {
  const timeoutMs = options.timeoutMs ?? SHOOT_ASSET_TIMEOUT_MS
  const bytes = await downloadImage(url, timeoutMs)
  const imported = await importImageBytes(projectId, bytes)
  return {
    kind: 'full',
    path: imported.path,
    url: cloverUrl(imported.path),
    width: imported.width,
    height: imported.height,
    cached: false,
  }
}

/**
 * Fetches one asset by source and asset id. `kind: 'thumb'` (default) serves
 * or fills the LRU thumbnail cache; `kind: 'full'` downloads the original and
 * imports it into the project's assets (same bytes import to the same file).
 */
export async function fetchShootAsset(input: ShootAssetFetchInput, options: ShootAssetOptions = {}): Promise<ShootAssetFetchResult> {
  const kind = input.kind ?? 'thumb'
  if (!ID_PATTERN.test(input.sourceId) || !ID_PATTERN.test(input.assetId)) throw codedError('E_INPUT', '素材标识无效')
  const settings = options.settings ?? getSettings()
  const now = options.now?.() ?? Date.now()
  const index = await shootAssetLookupIndex({ ...options, settings }, now)
  const item = index.items.find((entry) => entry.sourceId === input.sourceId && entry.id === input.assetId)
  if (!item) throw codedError('E_NOT_FOUND', '素材不存在或已下架')
  if (offlinePackEnabled(settings)) {
    const source = index.sources.find((entry) => entry.id === item.sourceId)
    // Dual licence check before touching the mirror: hard-coded CC0 whitelist + index licence field.
    if (isMirrorSourceAllowed(item.sourceId, item.license) && isMirrorSourceAllowed(item.sourceId, source?.license)) {
      const local = findMirroredAssetFile(input.sourceId, input.assetId, kind)
      if (local) {
        if (kind === 'thumb') {
          const bytes = await readFile(local).catch(() => null)
          const header = bytes ? readImageHeader(bytes) : null
          if (bytes && header && header.width > 0 && header.height > 0) {
            return {
              kind: 'thumb',
              path: local,
              url: cloverUrl(local),
              width: header.width,
              height: header.height,
              cached: true,
              offline: true,
            }
          }
        } else {
          const bytes = await readFile(local)
          const imported = await importImageBytes(input.projectId, bytes)
          return {
            kind: 'full',
            path: imported.path,
            url: cloverUrl(imported.path),
            width: imported.width,
            height: imported.height,
            cached: false,
            offline: true,
          }
        }
      }
    }
  }
  const url = kind === 'thumb' ? item.thumb : item.full
  if (!isAllowedShootAssetUrl(url, index.allowedHosts)) {
    throw codedError('E_SHOOT_HOST', '该素材的图片地址不在允许的域名内')
  }
  if (kind === 'thumb') return fetchThumb(input.sourceId, input.assetId, url, settings, options, now)
  return fetchFull(input.projectId, url, options)
}
