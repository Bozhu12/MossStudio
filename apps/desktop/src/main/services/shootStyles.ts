import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { extname, isAbsolute, join, normalize, resolve } from 'node:path'
import { z } from 'zod'
import type { ShootStyleImageReply, ShootStyleManifestImage, ShootStyleSample, ShootStyleSampleList } from '@shared/types'
import { isInside, paths } from '../lib/paths'
import { renameWithRetry, writeFileAtomic } from '../lib/atomicWrite'
import { codedError } from '../lib/codedError'
import { cloverUrl } from './gallery'
import { readImageHeader } from './imageHeaders'
import { MAX_IMAGE_EDGE, MAX_IMPORT_BYTES } from './studioAssets'

/**
 * Local 出片 style sample galleries under `<data root>/shoot/styles/<styleId>/`:
 * `manifest.json` (`{ styleId, updatedAt, images[] }`) plus `images/<imageId>.<ext>`.
 * `images[0]` is the card cover, so 设为封面 moves an entry to the front without
 * adding fields the external sample generator does not write.
 *
 * Reads degrade to an empty gallery when `manifest.json` is missing, unreadable or
 * malformed, and skip entries whose `file` escapes `images/` or is missing on disk.
 * Remote index items (`category === 'style'`) never touch these files; the renderer
 * merges them at run time with attribution (ADR-0021).
 */

export const STYLE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const STYLE_IMAGE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/
const STYLE_PICTURE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp'])

const manifestImageSchema = z
  .object({
    id: z.string().regex(STYLE_IMAGE_ID_PATTERN),
    file: z.string().min(1).max(300),
    source: z.enum(['generated', 'uploaded', 'remote']).default('generated'),
    author: z.string().max(300).optional(),
    license: z.string().max(300).optional(),
    attributionNote: z.string().max(2000).optional(),
    createdAt: z.string().max(40).optional(),
  })
  .passthrough()

const manifestSchema = z
  .object({
    styleId: z.string().optional(),
    updatedAt: z.string().optional(),
    images: z.array(z.unknown()).optional(),
  })
  .passthrough()

type ManifestRecord = ReturnType<typeof manifestImageSchema.parse> & Record<string, unknown>

interface LoadedManifest {
  updatedAt: string
  images: ManifestRecord[]
  extra: Record<string, unknown>
}

const locks = new Map<string, Promise<unknown>>()

function assertStyleId(styleId: string): void {
  if (!STYLE_ID_PATTERN.test(styleId)) throw codedError('E_INPUT', '画风标识无效')
}

function assertImageId(imageId: string): void {
  if (!STYLE_IMAGE_ID_PATTERN.test(imageId)) throw codedError('E_INPUT', '样片标识无效')
}

async function withStyleLock<T>(styleId: string, fn: () => Promise<T>): Promise<T> {
  const previous = locks.get(styleId) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(fn)
  const tail = next.catch(() => undefined)
  locks.set(styleId, tail)
  try {
    return await next
  } finally {
    if (locks.get(styleId) === tail) locks.delete(styleId)
  }
}

function styleDir(styleId: string): string {
  assertStyleId(styleId)
  return join(paths.shootStyles(), styleId)
}

function imagesDir(styleId: string): string {
  return join(styleDir(styleId), 'images')
}

function manifestPath(styleId: string): string {
  return join(styleDir(styleId), 'manifest.json')
}

/** Resolves a manifest `file` inside this style's `images/` folder, or null for escapes/non-pictures. */
export function resolveStyleSamplePath(styleId: string, file: string): string | null {
  if (!STYLE_ID_PATTERN.test(styleId) || typeof file !== 'string' || !file.trim()) return null
  if (isAbsolute(file) || /^[a-zA-Z]:/.test(file) || file.startsWith('/') || file.startsWith('\\')) return null
  const dir = imagesDir(styleId)
  const resolved = resolve(styleDir(styleId), normalize(file))
  if (resolved === resolve(dir) || !isInside(dir, resolved)) return null
  if (!STYLE_PICTURE_EXT.has(extname(file).toLowerCase())) return null
  return resolved
}

async function readManifest(styleId: string): Promise<LoadedManifest> {
  try {
    const raw: unknown = JSON.parse(await readFile(manifestPath(styleId), 'utf8'))
    const parsed = manifestSchema.safeParse(raw)
    if (!parsed.success) return { updatedAt: '', images: [], extra: {} }
    const { images = [], updatedAt = '', ...extra } = parsed.data
    const valid: ManifestRecord[] = []
    for (const item of images) {
      const entry = manifestImageSchema.safeParse(item)
      if (entry.success && resolveStyleSamplePath(styleId, entry.data.file)) valid.push(entry.data)
    }
    return { updatedAt, images: valid, extra }
  } catch {
    return { updatedAt: '', images: [], extra: {} }
  }
}

async function writeManifest(styleId: string, manifest: LoadedManifest): Promise<string> {
  const updatedAt = new Date().toISOString()
  await mkdir(styleDir(styleId), { recursive: true })
  const body = { ...manifest.extra, styleId, updatedAt, images: manifest.images }
  await writeFileAtomic(manifestPath(styleId), JSON.stringify(body, null, 2))
  return updatedAt
}

async function toSample(styleId: string, entry: ManifestRecord): Promise<ShootStyleSample | null> {
  const fullPath = resolveStyleSamplePath(styleId, entry.file)
  if (!fullPath) return null
  try {
    const info = await stat(fullPath)
    if (!info.isFile()) return null
    const relativeFile = entry.file.replace(/\\/g, '/')
    return {
      id: entry.id,
      file: relativeFile,
      source: entry.source,
      author: entry.author ?? '',
      license: entry.license ?? '',
      ...(entry.attributionNote ? { attributionNote: entry.attributionNote } : {}),
      createdAt: entry.createdAt ?? '',
      path: fullPath,
      url: `${cloverUrl(fullPath)}&v=${Math.round(info.mtimeMs)}`,
    }
  } catch {
    return null
  }
}

async function listUnlocked(styleId: string): Promise<ShootStyleSampleList> {
  assertStyleId(styleId)
  const manifest = await readManifest(styleId)
  const samples = await Promise.all(manifest.images.map((entry) => toSample(styleId, entry)))
  return {
    styleId,
    updatedAt: manifest.updatedAt,
    images: samples.filter((sample): sample is ShootStyleSample => sample !== null),
  }
}

export async function listStyleSamples(styleId: string): Promise<ShootStyleSampleList> {
  return listUnlocked(styleId)
}

/** Reads one local sample image's path, `clover://` URL and pixel size from its header. */
export async function getStyleSampleImage(styleId: string, imageId: string): Promise<ShootStyleImageReply> {
  assertStyleId(styleId)
  assertImageId(imageId)
  const manifest = await readManifest(styleId)
  const entry = manifest.images.find((item) => item.id === imageId)
  const fullPath = entry ? resolveStyleSamplePath(styleId, entry.file) : null
  if (!fullPath) throw codedError('E_NOT_FOUND', '样片不存在或已删除')
  try {
    const info = await stat(fullPath)
    if (!info.isFile()) throw new Error('not a file')
    const header = readImageHeader(await readFile(fullPath))
    return {
      path: fullPath,
      url: `${cloverUrl(fullPath)}&v=${Math.round(info.mtimeMs)}`,
      ...(header ? { width: header.width, height: header.height } : {}),
    }
  } catch {
    throw codedError('E_NOT_FOUND', '样片文件已不在本机上')
  }
}

interface PreparedUpload {
  bytes: Buffer
  ext: string
}

/** Validates size and image header up front so a bad batch imports nothing. */
async function prepareUpload(filePath: string): Promise<PreparedUpload> {
  let info
  try {
    info = await stat(filePath)
  } catch {
    throw codedError('E_INPUT_PATH', '找不到这张图片，它可能已被移动或删除')
  }
  if (!info.isFile()) throw codedError('E_INPUT_PATH', '只能导入图片文件')
  if (info.size > MAX_IMPORT_BYTES) throw codedError('E_IMAGE_TOO_LARGE', '图片文件太大了（不超过 80 MB）')
  if (!info.size) throw codedError('E_IMAGE_FORMAT', '图片是空的')
  const bytes = await readFile(filePath)
  if (bytes.byteLength > MAX_IMPORT_BYTES) throw codedError('E_IMAGE_TOO_LARGE', '图片文件太大了（不超过 80 MB）')
  const header = readImageHeader(bytes)
  if (!header) throw codedError('E_IMAGE_FORMAT', '只能导入 PNG、JPEG 或 WebP 图片')
  if (header.width < 1 || header.height < 1) throw codedError('E_IMAGE_FORMAT', '图片尺寸无效')
  if (header.width > MAX_IMAGE_EDGE || header.height > MAX_IMAGE_EDGE) {
    throw codedError('E_IMAGE_TOO_LARGE', `图片太大了（最长边不超过 ${MAX_IMAGE_EDGE} 像素）`)
  }
  const ext = header.format === 'png' ? 'png' : header.format === 'webp' ? 'webp' : 'jpg'
  return { bytes, ext }
}

function nextImageId(used: Set<string>, startFrom: number): { id: string; next: number } {
  let n = startFrom
  for (;;) {
    const id = `img-${String(n).padStart(4, '0')}`
    if (!used.has(id)) return { id, next: n + 1 }
    n += 1
  }
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10)
}

/**
 * Copies validated local picture files into `<style>/images/` and appends them to
 * `manifest.json` (or swaps `replaceImageId` in place at its current position).
 */
export async function uploadStyleSamples(styleId: string, pathsToImport: string[], replaceImageId?: string): Promise<ShootStyleSampleList> {
  assertStyleId(styleId)
  if (!pathsToImport.length) return listUnlocked(styleId)
  const prepared = await Promise.all(pathsToImport.map((path) => prepareUpload(path)))

  return withStyleLock(styleId, async () => {
    const manifest = await readManifest(styleId)
    const replaceTargetIndex = replaceImageId ? manifest.images.findIndex((entry) => entry.id === replaceImageId) : -1
    if (replaceImageId && replaceTargetIndex < 0) throw codedError('E_NOT_FOUND', '要替换的样片不存在或已删除')
    const dir = imagesDir(styleId)
    await mkdir(dir, { recursive: true })

    const usedIds = new Set(manifest.images.map((entry) => entry.id))
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      const stem = name.replace(/\.[^.]+$/, '')
      if (stem) usedIds.add(stem)
    }
    let nextNum = 1
    for (const id of usedIds) {
      const match = /^img-(\d+)$/.exec(id)
      if (match) nextNum = Math.max(nextNum, Number(match[1]) + 1)
    }

    const written: string[] = []
    const removedLater: string[] = []
    const newEntries: ManifestRecord[] = manifest.images.map((entry) => ({ ...entry }))
    const date = todayIsoDate()

    try {
      for (let i = 0; i < prepared.length; i += 1) {
        const { id, next } = nextImageId(usedIds, nextNum)
        nextNum = next
        usedIds.add(id)
        const relFile = `images/${id}.${prepared[i]!.ext}`
        const fullPath = join(dir, `${id}.${prepared[i]!.ext}`)
        const temporary = `${fullPath}.${randomUUID()}.tmp`
        await writeFile(temporary, prepared[i]!.bytes)
        await renameWithRetry(temporary, fullPath)
        written.push(fullPath)

        const record: ManifestRecord = {
          id,
          file: relFile,
          source: 'uploaded',
          author: '',
          license: '本地上传',
          attributionNote: '',
          createdAt: date,
        }
        if (i === 0 && replaceTargetIndex >= 0) {
          const previousPath = resolveStyleSamplePath(styleId, newEntries[replaceTargetIndex]!.file)
          if (previousPath && previousPath !== fullPath) removedLater.push(previousPath)
          newEntries[replaceTargetIndex] = record
        } else {
          newEntries.push(record)
        }
      }
      manifest.images = newEntries
      await writeManifest(styleId, manifest)
    } catch (error) {
      await Promise.all(written.map((file) => rm(file, { force: true }).catch(() => undefined)))
      throw error
    }

    await Promise.all(removedLater.map((file) => rm(file, { force: true }).catch(() => undefined)))
    return listUnlocked(styleId)
  })
}

export async function deleteStyleSample(styleId: string, imageId: string): Promise<ShootStyleSampleList> {
  assertStyleId(styleId)
  assertImageId(imageId)
  return withStyleLock(styleId, async () => {
    const manifest = await readManifest(styleId)
    const index = manifest.images.findIndex((entry) => entry.id === imageId)
    if (index < 0) throw codedError('E_NOT_FOUND', '样片不存在或已删除')
    const [removed] = manifest.images.splice(index, 1)
    const removedPath = removed ? resolveStyleSamplePath(styleId, removed.file) : null
    await writeManifest(styleId, manifest)
    if (removedPath) await rm(removedPath, { force: true }).catch(() => undefined)
    return listUnlocked(styleId)
  })
}

/** Moves the sample to the front of `images`, which is the cover position. */
export async function setStyleSampleCover(styleId: string, imageId: string): Promise<ShootStyleSampleList> {
  assertStyleId(styleId)
  assertImageId(imageId)
  return withStyleLock(styleId, async () => {
    const manifest = await readManifest(styleId)
    const index = manifest.images.findIndex((entry) => entry.id === imageId)
    if (index < 0) throw codedError('E_NOT_FOUND', '样片不存在或已删除')
    if (index > 0) {
      const [entry] = manifest.images.splice(index, 1)
      manifest.images.unshift(entry!)
      await writeManifest(styleId, manifest)
    }
    return listUnlocked(styleId)
  })
}

export async function moveStyleSample(styleId: string, imageId: string, direction: 'up' | 'down'): Promise<ShootStyleSampleList> {
  assertStyleId(styleId)
  assertImageId(imageId)
  return withStyleLock(styleId, async () => {
    const manifest = await readManifest(styleId)
    const index = manifest.images.findIndex((entry) => entry.id === imageId)
    if (index < 0) throw codedError('E_NOT_FOUND', '样片不存在或已删除')
    const target = direction === 'up' ? index - 1 : index + 1
    if (target >= 0 && target < manifest.images.length) {
      const [entry] = manifest.images.splice(index, 1)
      manifest.images.splice(target, 0, entry!)
      await writeManifest(styleId, manifest)
    }
    return listUnlocked(styleId)
  })
}

export type { ShootStyleManifestImage }
