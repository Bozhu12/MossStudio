import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  SHOOT_CATALOG_ORIGIN,
  SHOOT_MIRROR_LICENSE,
  SHOOT_MIRROR_SOURCES,
  SHOOT_MIRROR_TOTAL_ASSETS,
  isShootMirrorSourceId,
} from '@shared/shootIndex'
import type { Settings, ShootAssetIndex, ShootMirrorSourceProgress, ShootMirrorStatus } from '@shared/types'
import { renameWithRetry } from '../lib/atomicWrite'
import { codedError, errorCode } from '../lib/codedError'
import { paths } from '../lib/paths'
import { getSettings } from './settings'
import { buildShootCatalogIndex, SHOOT_CATALOG_SOURCES } from './shootCatalog'

/**
 * Local CC0 offline pack (ADR-0021 § CC0 offline pack).
 *
 * Only the two CC0 1.0 sources (anhao portraits 1,499 + Shisei 57) may be
 * mirrored to `<data root>/shoot-mirror/`. The other four sources forbid bulk
 * download, scraping, mirroring and reposting in their terms, so any request to
 * mirror them fails with `E_SHOOT_MIRROR_LICENSE` before a request is made.
 * The offline pack never enters the repository, installer, project export or
 * any share artefact, and there is no export/copy UI for it.
 */

export const SHOOT_MIRROR_CONCURRENCY = 4
export const SHOOT_MIRROR_MIN_REQUEST_INTERVAL_MS = 150
export const SHOOT_MIRROR_DEFAULT_LIMIT_MB = 512
export const SHOOT_MIRROR_TIMEOUT_MS = 60_000
const USER_AGENT = 'MossStudio'
const MANIFEST_FILE = 'manifest.jsonl'
const CATALOG_DIR = 'catalog'
const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp'] as const
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export type ShootMirrorKind = 'thumb' | 'full'

export interface ShootMirrorFileEntry {
  sourceId: string
  assetId: string
  kind: ShootMirrorKind
  /** Path relative to `<data root>/shoot-mirror`, e.g. `anhao-portraits/full/item.webp`. */
  file: string
  url: string
  etag: string | null
  bytes: number
  sha256: string
  fetchedAt: string
  license: string
}

export interface ShootMirrorOptions {
  settings?: Settings
  fetchImpl?: typeof fetch
  now?: () => number
  timeoutMs?: number
  /** Override the byte cap (tests); production uses Settings.shootMirrorLimitMb. */
  limitBytes?: number
  sleep?: (ms: number) => Promise<void>
  /** Test hook; clamped to at most SHOOT_MIRROR_CONCURRENCY and at least 1. */
  concurrency?: number
  /** Test hook; clamped to at least SHOOT_MIRROR_MIN_REQUEST_INTERVAL_MS. */
  minRequestIntervalMs?: number
}

export interface ShootMirrorStartInput {
  sources?: string[]
}

interface MirrorJob {
  sourceId: string
  assetId: string
  kind: ShootMirrorKind
  url: string
  license: string
  ext: string
}

interface RawCatalogs {
  portraits: unknown[]
  shisei: unknown[]
  saved: boolean
}

interface RunCounters {
  total: number
  totalFiles: number
  downloadedFiles: number
  bytes: number
  failed: number
  done: Map<string, Set<ShootMirrorKind>>
  limitReached: boolean
}

interface ActiveRun {
  token: number
  abort: AbortController
  pauseRequested: boolean
  cancelRequested: boolean
  status: ShootMirrorStatus
  promise: Promise<void>
}

let activeRun: ActiveRun | null = null
let runToken = 0
let manifestQueue: Promise<void> = Promise.resolve()
let cachedStatus: { root: string; status: ShootMirrorStatus } | null = null

function mirrorRoot(): string {
  return paths.shootMirror()
}

function manifestPath(root = mirrorRoot()): string {
  return join(root, MANIFEST_FILE)
}

function catalogDir(root = mirrorRoot()): string {
  return join(root, CATALOG_DIR)
}

function manifestKey(sourceId: string, assetId: string, kind: ShootMirrorKind): string {
  return `${sourceId}|${assetId}|${kind}`
}

function assetKey(sourceId: string, assetId: string): string {
  return `${sourceId}|${assetId}`
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function limitMbBytes(settings: Settings): number {
  const mb = Number(settings.shootMirrorLimitMb)
  const value = Number.isFinite(mb) && mb > 0 ? mb : SHOOT_MIRROR_DEFAULT_LIMIT_MB
  return Math.floor(value * 1024 * 1024)
}

function imageExtension(url: string): string {
  try {
    const pathname = new URL(url).pathname
    const match = /\.([a-zA-Z0-9]+)$/.exec(pathname)
    const ext = match?.[1]?.toLowerCase()
    if (ext && (IMAGE_EXTENSIONS as readonly string[]).includes(ext)) return ext
  } catch {
    // fall through to the default
  }
  return 'jpg'
}

/**
 * Dual licence gate: the source id must be in the hard-coded CC0 whitelist
 * (with its licence source documented in shared/shootIndex.ts) AND, when a
 * licence comes from the index/catalog, it must match `CC0-1.0` exactly. No
 * fuzzy matching or substring checks.
 */
export function isMirrorSourceAllowed(sourceId: string, licenseFromIndex?: string | null): boolean {
  if (!isShootMirrorSourceId(sourceId)) return false
  const spec = SHOOT_MIRROR_SOURCES[sourceId]
  if (spec.license !== SHOOT_MIRROR_LICENSE) return false
  if (licenseFromIndex !== undefined && licenseFromIndex !== null && licenseFromIndex !== spec.license) return false
  return true
}

export function assertMirrorSourceAllowed(sourceId: string, licenseFromIndex?: string | null): void {
  if (!isMirrorSourceAllowed(sourceId, licenseFromIndex)) {
    throw codedError('E_SHOOT_MIRROR_LICENSE', '该素材来源的许可不允许离线镜像（仅 CC0 1.0 的 anhao 人像与 Shisei 两个来源可离线）')
  }
}

export function shootMirrorCatalogPath(catalogName: string, root = mirrorRoot()): string {
  return join(catalogDir(root), catalogName)
}

/** Sync lookup of one mirrored file for a CC0 source; returns null for non-CC0 sources or missing files. */
export function findMirroredAssetFile(sourceId: string, assetId: string, kind: ShootMirrorKind, root = mirrorRoot()): string | null {
  if (!isMirrorSourceAllowed(sourceId)) return null
  if (!ID_PATTERN.test(assetId)) return null
  const dir = join(root, sourceId, kind)
  for (const ext of IMAGE_EXTENSIONS) {
    const candidate = join(dir, `${assetId}.${ext}`)
    if (existsSync(candidate)) return candidate
  }
  return null
}

/** Set of `sourceId|assetId` whose full picture is stored in the offline pack. */
export function mirroredFullAssetKeys(root = mirrorRoot()): Set<string> {
  const keys = new Set<string>()
  for (const sourceId of Object.keys(SHOOT_MIRROR_SOURCES)) {
    let names: string[] = []
    try {
      names = readdirSync(join(root, sourceId, 'full'))
    } catch {
      continue
    }
    for (const name of names) {
      if (name.endsWith('.tmp')) continue
      const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
      if (!(IMAGE_EXTENSIONS as readonly string[]).includes(ext)) continue
      const assetId = name.slice(0, name.lastIndexOf('.'))
      if (ID_PATTERN.test(assetId)) keys.add(assetKey(sourceId, assetId))
    }
  }
  return keys
}

/** Parses one manifest line defensively; malformed lines (e.g. a torn last write) are ignored. */
function parseManifestLine(line: string): ShootMirrorFileEntry | null {
  const text = line.trim()
  if (!text) return null
  try {
    const raw = JSON.parse(text) as Partial<ShootMirrorFileEntry>
    if (
      !raw ||
      typeof raw.sourceId !== 'string' ||
      typeof raw.assetId !== 'string' ||
      (raw.kind !== 'thumb' && raw.kind !== 'full') ||
      typeof raw.file !== 'string' ||
      typeof raw.url !== 'string' ||
      typeof raw.bytes !== 'number' ||
      !Number.isFinite(raw.bytes) ||
      typeof raw.sha256 !== 'string' ||
      typeof raw.fetchedAt !== 'string'
    ) {
      return null
    }
    if (!isMirrorSourceAllowed(raw.sourceId)) return null
    return {
      sourceId: raw.sourceId,
      assetId: raw.assetId,
      kind: raw.kind,
      file: raw.file,
      url: raw.url,
      etag: typeof raw.etag === 'string' ? raw.etag : null,
      bytes: raw.bytes,
      sha256: raw.sha256,
      fetchedAt: raw.fetchedAt,
      license: typeof raw.license === 'string' ? raw.license : SHOOT_MIRROR_LICENSE,
    }
  } catch {
    return null
  }
}

async function readManifest(root = mirrorRoot()): Promise<Map<string, ShootMirrorFileEntry>> {
  let text = ''
  try {
    text = await readFile(manifestPath(root), 'utf8')
  } catch {
    return new Map()
  }
  const map = new Map<string, ShootMirrorFileEntry>()
  for (const line of text.split(/\r?\n/)) {
    const entry = parseManifestLine(line)
    if (!entry) continue
    map.set(manifestKey(entry.sourceId, entry.assetId, entry.kind), entry)
  }
  return map
}

function appendManifest(root: string, entry: ShootMirrorFileEntry): Promise<void> {
  const line = `${JSON.stringify(entry)}\n`
  manifestQueue = manifestQueue
    .then(async () => {
      await mkdir(dirname(manifestPath(root)), { recursive: true })
      await appendFile(manifestPath(root), line, 'utf8')
    })
    .catch(() => undefined)
  return manifestQueue
}

function fileMatchesEntry(root: string, entry: ShootMirrorFileEntry): boolean {
  const full = join(root, entry.file)
  try {
    const info = statSync(full)
    return info.isFile() && info.size === entry.bytes
  } catch {
    return false
  }
}

async function readJsonArray(file: string): Promise<unknown[] | null> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as unknown
    return Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

async function writeCatalogFile(root: string, catalogName: string, data: unknown[]): Promise<void> {
  const target = shootMirrorCatalogPath(catalogName, root)
  await mkdir(dirname(target), { recursive: true })
  const temporary = `${target}.${randomUUID()}.tmp`
  await writeFile(temporary, JSON.stringify(data), 'utf8')
  await renameWithRetry(temporary, target)
}

async function readSavedRawCatalogs(root = mirrorRoot()): Promise<RawCatalogs> {
  const portraits = await readJsonArray(shootMirrorCatalogPath(SHOOT_MIRROR_SOURCES['anhao-portraits'].catalogName, root))
  const shisei = await readJsonArray(shootMirrorCatalogPath(SHOOT_MIRROR_SOURCES['shisei-costumes'].catalogName, root))
  return {
    portraits: portraits ?? [],
    shisei: shisei ?? [],
    saved: Boolean(portraits && shisei),
  }
}

async function requestCatalogFile(catalogFile: string, options: { fetchImpl: typeof fetch; timeoutMs: number }): Promise<unknown[]> {
  const url = `${SHOOT_CATALOG_ORIGIN}${catalogFile}`
  const response = await options.fetchImpl(url, {
    headers: { 'user-agent': USER_AGENT },
    signal: AbortSignal.timeout(options.timeoutMs),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`HTTP ${response.status}`)
  }
  const data = (await response.json()) as unknown
  if (!Array.isArray(data)) throw new Error('数据格式无效')
  return data
}

function buildOfflineIndex(raw: RawCatalogs, nowMs: number): ShootAssetIndex {
  const built = buildShootCatalogIndex(
    {
      portraits: raw.portraits,
      poses: [],
      outfits: { gia: [], giaAnime: [], shisei: raw.shisei, charadb: [] },
    },
    { nowMs, baseUrl: SHOOT_CATALOG_ORIGIN },
  )
  // Second half of the licence gate: every source present in the built index must
  // be whitelisted and still declare CC0-1.0 in its source metadata.
  for (const source of built.sources) {
    const hasItems = built.items.some((item) => item.sourceId === source.id)
    if (!hasItems) continue
    assertMirrorSourceAllowed(source.id, source.license)
  }
  for (const item of built.items) {
    if (!isMirrorSourceAllowed(item.sourceId, item.license)) {
      throw codedError('E_SHOOT_MIRROR_LICENSE', '离线包包含非 CC0 来源的条目，已拒绝下载')
    }
  }
  return built
}

/**
 * Reads the saved CC0 catalog JSON files back into an index so an offline
 * drawer can still list all 1,556 CC0 items. Returns null when no CC0 catalog
 * was saved. Only the two whitelisted catalog files are ever read here.
 */
export async function readOfflineMirrorCatalog(options: { nowMs?: number } = {}): Promise<ShootAssetIndex | null> {
  const root = mirrorRoot()
  const raw = await readSavedRawCatalogs(root)
  if (!raw.portraits.length && !raw.shisei.length) return null
  return buildOfflineIndex(raw, options.nowMs ?? Date.now())
}

/** Annotates index items whose full picture is stored in the local offline pack. */
export function annotateOfflinePack(index: ShootAssetIndex, enabled: boolean): ShootAssetIndex {
  if (!enabled) {
    if (!index.items.some((item) => item.offlinePack !== undefined)) return index
    return { ...index, items: index.items.map((item) => ({ ...item, offlinePack: false })) }
  }
  const mirrored = mirroredFullAssetKeys()
  return {
    ...index,
    items: index.items.map((item) => ({
      ...item,
      offlinePack: isMirrorSourceAllowed(item.sourceId) && mirrored.has(assetKey(item.sourceId, item.id)),
    })),
  }
}

function emptySourceProgress(): ShootMirrorSourceProgress[] {
  return Object.entries(SHOOT_MIRROR_SOURCES).map(([id, spec]) => ({
    id,
    name: SHOOT_CATALOG_SOURCES.find((source) => source.id === id)?.name ?? id,
    total: spec.expectedAssets,
    downloaded: 0,
  }))
}

function baseStatus(limitBytes: number): ShootMirrorStatus {
  return {
    state: 'idle',
    total: SHOOT_MIRROR_TOTAL_ASSETS,
    downloaded: 0,
    totalFiles: SHOOT_MIRROR_TOTAL_ASSETS * 2,
    downloadedFiles: 0,
    bytes: 0,
    limitBytes,
    sources: emptySourceProgress(),
    catalogSaved: false,
  }
}

function countSources(done: Map<string, Set<ShootMirrorKind>>, totalsBySource: Record<string, number>): ShootMirrorSourceProgress[] {
  return Object.entries(SHOOT_MIRROR_SOURCES).map(([id, spec]) => {
    const total = totalsBySource[id] ?? spec.expectedAssets
    let downloaded = 0
    for (const [key, kinds] of done) {
      if (!key.startsWith(`${id}|`)) continue
      if (kinds.has('thumb') && kinds.has('full')) downloaded += 1
    }
    return {
      id,
      name: SHOOT_CATALOG_SOURCES.find((source) => source.id === id)?.name ?? id,
      total,
      downloaded,
    }
  })
}

function countDownloadedAssets(done: Map<string, Set<ShootMirrorKind>>): number {
  let count = 0
  for (const kinds of done.values()) {
    if (kinds.has('thumb') && kinds.has('full')) count += 1
  }
  return count
}

async function computeIdleStatus(root: string, settings: Settings): Promise<ShootMirrorStatus> {
  const limitBytes = limitMbBytes(settings)
  const manifest = await readManifest(root)
  const done = new Map<string, Set<ShootMirrorKind>>()
  let bytes = 0
  let downloadedFiles = 0
  for (const entry of manifest.values()) {
    if (!fileMatchesEntry(root, entry)) continue
    downloadedFiles += 1
    bytes += entry.bytes
    const key = assetKey(entry.sourceId, entry.assetId)
    const kinds = done.get(key) ?? new Set<ShootMirrorKind>()
    kinds.add(entry.kind)
    done.set(key, kinds)
  }
  const raw = await readSavedRawCatalogs(root)
  const catalogSaved = raw.saved
  let total = SHOOT_MIRROR_TOTAL_ASSETS
  let totalFiles = SHOOT_MIRROR_TOTAL_ASSETS * 2
  const totalsBySource: Record<string, number> = {}
  if (raw.portraits.length || raw.shisei.length) {
    const index = buildOfflineIndex(raw, Date.now())
    total = index.items.length
    totalFiles = total * 2
    for (const id of Object.keys(SHOOT_MIRROR_SOURCES)) {
      totalsBySource[id] = index.items.filter((item) => item.sourceId === id).length
    }
  }
  const downloaded = countDownloadedAssets(done)
  return {
    state: total > 0 && downloaded >= total ? 'done' : 'idle',
    total,
    downloaded,
    totalFiles,
    downloadedFiles,
    bytes,
    limitBytes,
    sources: countSources(done, totalsBySource),
    catalogSaved,
  }
}

/** Current offline pack state and size; the first call after start reads `manifest.jsonl` and the saved catalogs. */
export async function getShootMirrorStatus(options: { settings?: Settings } = {}): Promise<ShootMirrorStatus> {
  if (activeRun) return { ...activeRun.status, sources: activeRun.status.sources.map((source) => ({ ...source })) }
  const settings = options.settings ?? getSettings()
  const root = mirrorRoot()
  if (cachedStatus && cachedStatus.root === root) {
    return { ...cachedStatus.status, limitBytes: limitMbBytes(settings) }
  }
  const status = await computeIdleStatus(root, settings)
  cachedStatus = { root, status }
  return { ...status, sources: status.sources.map((source) => ({ ...source })) }
}

interface JobContext {
  root: string
  manifest: Map<string, ShootMirrorFileEntry>
  counters: RunCounters
  options: Required<Pick<ShootMirrorOptions, 'fetchImpl' | 'now' | 'timeoutMs' | 'sleep'>> & { limitBytes: number }
  intervalMs: number
  run: ActiveRun
  nextStartAt: number
  /** Serializes request-start reservations so the measured gap is from the actual previous start. */
  gate: Promise<void>
}

async function reserveRequestSlot(context: JobContext): Promise<void> {
  const previous = context.gate
  let release!: () => void
  context.gate = new Promise<void>((resolve) => {
    release = resolve
  })
  try {
    await previous
    let remaining = context.nextStartAt - context.options.now()
    while (remaining > 0) {
      await context.options.sleep(remaining)
      remaining = context.nextStartAt - context.options.now()
    }
    // Leave a small margin so timer jitter between reserving the slot and the actual
    // fetch call never makes the measured request-start gap fall below the interval.
    context.nextStartAt = context.options.now() + context.intervalMs + 5
  } finally {
    release()
  }
}

async function downloadOne(context: JobContext, job: MirrorJob): Promise<void> {
  const { root, counters, options, run } = context
  const dir = join(root, job.sourceId, job.kind)
  const target = join(dir, `${job.assetId}.${job.ext}`)
  const temporary = `${target}.tmp`
  const relative = `${job.sourceId}/${job.kind}/${job.assetId}.${job.ext}`

  if (run.cancelRequested) return
  if (counters.limitReached) return

  await reserveRequestSlot(context)
  if (run.cancelRequested) return

  const signal = AbortSignal.any([run.abort.signal, AbortSignal.timeout(options.timeoutMs)])
  let response: Response
  try {
    response = await options.fetchImpl(job.url, { headers: { 'user-agent': USER_AGENT }, signal })
  } catch (error) {
    if (run.cancelRequested || (error as { name?: string } | null)?.name === 'AbortError') return
    await ensureTmp(fileSafeMkdir(dir), temporary)
    counters.failed += 1
    return
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    await ensureTmp(dir, temporary)
    counters.failed += 1
    return
  }
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await response.arrayBuffer())
  } catch (error) {
    if (run.cancelRequested || (error as { name?: string } | null)?.name === 'AbortError') return
    await ensureTmp(dir, temporary)
    counters.failed += 1
    return
  }
  if (!bytes.byteLength) {
    await ensureTmp(dir, temporary)
    counters.failed += 1
    return
  }
  if (counters.bytes + bytes.byteLength > options.limitBytes) {
    counters.limitReached = true
    counters.failed += 1
    await rm(temporary, { force: true }).catch(() => undefined)
    return
  }
  counters.bytes += bytes.byteLength
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(temporary, bytes)
    await renameWithRetry(temporary, target)
    const entry: ShootMirrorFileEntry = {
      sourceId: job.sourceId,
      assetId: job.assetId,
      kind: job.kind,
      file: relative,
      url: job.url,
      etag: response.headers.get('etag') ?? null,
      bytes: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      fetchedAt: new Date(options.now()).toISOString(),
      license: job.license,
    }
    context.manifest.set(manifestKey(job.sourceId, job.assetId, job.kind), entry)
    await appendManifest(root, entry)
    markDone(counters, job)
  } catch {
    counters.bytes -= bytes.byteLength
    await ensureTmp(dir, temporary)
    counters.failed += 1
  }
}

function fileSafeMkdir(dir: string): string {
  try {
    mkdirSync(dir, { recursive: true })
  } catch {
    // mkdir failures surface when the tmp marker is written
  }
  return dir
}

async function ensureTmp(dir: string, temporary: string): Promise<void> {
  try {
    await mkdir(dir, { recursive: true })
    if (!existsSync(temporary)) await writeFile(temporary, new Uint8Array())
  } catch {
    // best effort: the next retry overwrites any leftover tmp file
  }
}

function markDone(counters: RunCounters, job: MirrorJob): void {
  const key = assetKey(job.sourceId, job.assetId)
  const kinds = counters.done.get(key) ?? new Set<ShootMirrorKind>()
  if (!kinds.has(job.kind)) {
    kinds.add(job.kind)
    counters.downloadedFiles += 1
  }
  counters.done.set(key, kinds)
}

function updateRunStatus(run: ActiveRun, counters: RunCounters, phase: ShootMirrorStatus['state']): void {
  run.status = {
    ...run.status,
    state: phase,
    total: counters.total,
    downloaded: countDownloadedAssets(counters.done),
    totalFiles: counters.totalFiles,
    downloadedFiles: counters.downloadedFiles,
    bytes: counters.bytes,
  }
}

function currentTotalsBySource(items: ShootAssetIndex['items']): Record<string, number> {
  const totals: Record<string, number> = {}
  for (const id of Object.keys(SHOOT_MIRROR_SOURCES)) {
    totals[id] = items.filter((item) => item.sourceId === id).length
  }
  return totals
}

async function fetchCatalogsForSources(
  sourceIds: readonly string[],
  root: string,
  options: { fetchImpl: typeof fetch; timeoutMs: number },
): Promise<RawCatalogs> {
  const saved = await readSavedRawCatalogs(root)
  let portraits: unknown[] = []
  let shisei: unknown[] = []
  let savedFlags = 0

  async function load(sourceId: string, kind: 'portraits' | 'shisei'): Promise<unknown[]> {
    const spec = SHOOT_MIRROR_SOURCES[sourceId as keyof typeof SHOOT_MIRROR_SOURCES]
    const catalogPath = shootMirrorCatalogPath(spec.catalogName, root)
    try {
      const data = await requestCatalogFile(spec.catalogFile, options)
      await writeCatalogFile(root, spec.catalogName, data)
      savedFlags += 1
      return data
    } catch {
      // Resume/offline: reuse previously saved catalog so already-complete files can be skipped.
      const existing = await readJsonArray(catalogPath)
      if (existing) {
        savedFlags += 1
        return existing
      }
      const fallback = kind === 'portraits' ? saved.portraits : saved.shisei
      if (fallback.length) return fallback
      throw codedError('E_SHOOT_MIRROR_CATALOG', '离线包目录加载失败，请检查网络后重试')
    }
  }

  for (const sourceId of sourceIds) {
    if (sourceId === 'anhao-portraits') portraits = await load(sourceId, 'portraits')
    else if (sourceId === 'shisei-costumes') shisei = await load(sourceId, 'shisei')
  }
  return { portraits, shisei, saved: savedFlags >= sourceIds.length }
}

function buildMirrorJobs(items: ShootAssetIndex['items']): MirrorJob[] {
  const jobs: MirrorJob[] = []
  for (const item of items) {
    for (const kind of ['thumb', 'full'] as const) {
      const url = kind === 'thumb' ? item.thumb : item.full
      jobs.push({
        sourceId: item.sourceId,
        assetId: item.id,
        kind,
        url,
        license: item.license,
        ext: imageExtension(url),
      })
    }
  }
  return jobs
}

function skipAlreadyDone(root: string, manifest: Map<string, ShootMirrorFileEntry>, jobs: MirrorJob[]): MirrorJob[] {
  const pending: MirrorJob[] = []
  for (const job of jobs) {
    const entry = manifest.get(manifestKey(job.sourceId, job.assetId, job.kind))
    if (entry && fileMatchesEntry(root, entry)) continue
    pending.push(job)
  }
  return pending
}

function seedDoneFromManifest(root: string, manifest: Map<string, ShootMirrorFileEntry>, counters: RunCounters): void {
  for (const entry of manifest.values()) {
    if (!fileMatchesEntry(root, entry)) continue
    const key = assetKey(entry.sourceId, entry.assetId)
    const kinds = counters.done.get(key) ?? new Set<ShootMirrorKind>()
    if (!kinds.has(entry.kind)) {
      kinds.add(entry.kind)
      counters.downloadedFiles += 1
    }
    counters.done.set(key, kinds)
  }
}

async function runMirror(run: ActiveRun, sourceIds: readonly string[], options: ShootMirrorOptions): Promise<void> {
  const settings = options.settings ?? getSettings()
  const root = mirrorRoot()
  const fetchImpl = options.fetchImpl ?? fetch
  const now = options.now ?? (() => Date.now())
  const sleep = options.sleep ?? defaultSleep
  const timeoutMs = options.timeoutMs ?? SHOOT_MIRROR_TIMEOUT_MS
  const limitBytes = options.limitBytes ?? limitMbBytes(settings)
  const concurrency = Math.max(1, Math.min(SHOOT_MIRROR_CONCURRENCY, options.concurrency ?? SHOOT_MIRROR_CONCURRENCY))
  const intervalMs = Math.max(SHOOT_MIRROR_MIN_REQUEST_INTERVAL_MS, options.minRequestIntervalMs ?? SHOOT_MIRROR_MIN_REQUEST_INTERVAL_MS)

  try {
    const raw = await fetchCatalogsForSources(sourceIds, root, { fetchImpl, timeoutMs })
    if (run.cancelRequested) return
    const index = buildOfflineIndex(raw, now())
    const items = index.items.filter((item) => sourceIds.includes(item.sourceId))
    const manifest = await readManifest(root)
    const counters: RunCounters = {
      total: items.length,
      totalFiles: items.length * 2,
      downloadedFiles: 0,
      bytes: 0,
      failed: 0,
      done: new Map(),
      limitReached: false,
    }
    seedDoneFromManifest(root, manifest, counters)
    const requestedKeys = new Set(items.map((item) => assetKey(item.sourceId, item.id)))
    for (const key of [...counters.done.keys()]) {
      if (!requestedKeys.has(key)) counters.done.delete(key)
    }
    counters.downloadedFiles = 0
    for (const kinds of counters.done.values()) counters.downloadedFiles += kinds.size
    counters.bytes = 0
    for (const entry of manifest.values()) {
      if (!requestedKeys.has(assetKey(entry.sourceId, entry.assetId))) continue
      if (fileMatchesEntry(root, entry)) counters.bytes += entry.bytes
    }

    const totals = currentTotalsBySource(items)
    run.status = {
      ...run.status,
      state: 'running',
      total: counters.total,
      downloaded: countDownloadedAssets(counters.done),
      totalFiles: counters.totalFiles,
      downloadedFiles: counters.downloadedFiles,
      bytes: counters.bytes,
      limitBytes,
      sources: countSources(counters.done, totals),
      catalogSaved: raw.saved,
      updatedAt: new Date(now()).toISOString(),
    }

    const jobs = skipAlreadyDone(root, manifest, buildMirrorJobs(items))
    let nextIndex = 0
    const context: JobContext = {
      root,
      manifest,
      counters,
      options: { fetchImpl, now, timeoutMs, sleep, limitBytes },
      intervalMs,
      run,
      nextStartAt: 0,
      gate: Promise.resolve(),
    }

    const worker = async (): Promise<void> => {
      while (true) {
        if (run.cancelRequested || run.pauseRequested || counters.limitReached) return
        const job = jobs[nextIndex]
        if (!job) return
        nextIndex += 1
        await downloadOne(context, job)
        updateRunStatus(run, counters, run.pauseRequested ? 'paused' : 'running')
        run.status.sources = countSources(counters.done, totals)
        if (run.cancelRequested) return
      }
    }
    await Promise.all(Array.from({ length: concurrency }, () => worker()))

    if (run.cancelRequested) return
    if (run.pauseRequested) {
      updateRunStatus(run, counters, 'paused')
      run.status.sources = countSources(counters.done, totals)
      return
    }
    if (counters.limitReached) {
      updateRunStatus(run, counters, 'error')
      run.status.sources = countSources(counters.done, totals)
      run.status.error = `离线包已达到体积上限（${Math.floor(limitBytes / (1024 * 1024))} MB），可在设置里调大上限后继续`
      return
    }
    if (run.abort.signal.aborted) return
    updateRunStatus(run, counters, counters.failed > 0 ? 'error' : 'done')
    run.status.sources = countSources(counters.done, totals)
    if (counters.failed > 0) run.status.error = `有 ${counters.failed} 个文件下载失败，再次下载会从断点继续`
    run.status.updatedAt = new Date(now()).toISOString()
  } catch (error) {
    if (run.cancelRequested) return
    if (errorCode(error) === 'E_SHOOT_MIRROR_LICENSE') {
      run.status = { ...run.status, state: 'error', error: errorText(error) }
      return
    }
    run.status = {
      ...run.status,
      state: 'error',
      error: errorText(error) || '离线包下载失败，请检查网络后重试',
    }
  }
}

/**
 * Starts (or resumes) the CC0 offline pack download. Requesting any source
 * outside the CC0 whitelist is rejected immediately with
 * `E_SHOOT_MIRROR_LICENSE` before any catalog or picture request is made.
 */
export async function startShootMirror(input: ShootMirrorStartInput = {}, options: ShootMirrorOptions = {}): Promise<ShootMirrorStatus> {
  const requested = input.sources?.length ? [...new Set(input.sources)] : Object.keys(SHOOT_MIRROR_SOURCES)
  for (const sourceId of requested) assertMirrorSourceAllowed(sourceId)

  const settings = options.settings ?? getSettings()
  if (activeRun) {
    if (activeRun.status.state === 'running') return getShootMirrorStatus({ settings })
    // A paused run stops its workers before startShootMirror is callable again;
    // wait for it so two runs never write the same files.
    activeRun.cancelRequested = true
    activeRun.abort.abort()
    await activeRun.promise.catch(() => undefined)
    activeRun = null
  }

  const token = ++runToken
  const run: ActiveRun = {
    token,
    abort: new AbortController(),
    pauseRequested: false,
    cancelRequested: false,
    status: {
      ...baseStatus(options.limitBytes ?? limitMbBytes(settings)),
      state: 'running',
      updatedAt: new Date((options.now ?? Date.now)()).toISOString(),
    },
    promise: Promise.resolve(),
  }
  activeRun = run
  cachedStatus = null
  run.promise = runMirror(run, requested, { ...options, settings }).finally(() => {
    if (activeRun && activeRun.token === token) {
      if (run.cancelRequested) {
        activeRun = null
        cachedStatus = null
      } else {
        const finalStatus = { ...run.status }
        activeRun = null
        cachedStatus = { root: mirrorRoot(), status: finalStatus }
      }
    }
  })
  // Let the run reach its first await/setup step, then answer with the running snapshot.
  await nextFrame()
  return { ...run.status, sources: run.status.sources.map((source) => ({ ...source })) }
}

/** Resolves when the current run (if any) has finished; used by tests and verification scripts. */
export async function waitForShootMirrorRun(): Promise<void> {
  while (activeRun) {
    const run = activeRun
    await run.promise.catch(() => undefined)
    if (activeRun === run) break
  }
}

export async function pauseShootMirror(): Promise<ShootMirrorStatus> {
  if (activeRun && activeRun.status.state === 'running') {
    activeRun.pauseRequested = true
    activeRun.status = { ...activeRun.status, state: 'paused' }
  }
  return getShootMirrorStatus()
}

export async function cancelShootMirror(): Promise<ShootMirrorStatus> {
  const run = activeRun
  if (run) {
    run.cancelRequested = true
    run.abort.abort()
    activeRun = null
    cachedStatus = null
    await run.promise.catch(() => undefined)
  }
  return getShootMirrorStatus()
}

export async function clearShootMirror(): Promise<ShootMirrorStatus> {
  await cancelShootMirror()
  await rm(mirrorRoot(), { recursive: true, force: true }).catch(() => undefined)
  cachedStatus = null
  return getShootMirrorStatus()
}
