/**
 * Guide image files stored under `<data root>/account/guide/`. The database
 * keeps the path and metadata; images never enter the repository or package.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { basename, extname, join, resolve } from 'node:path'
import { codedError } from '../../lib/codedError'

export interface GuideImageMeta {
  path: string
  name: string
  width: number | null
  height: number | null
  size: number
  updatedAt: number
}

export const GUIDE_IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const SEED_GUIDE_FILE_NAME = 'mossstudio-onboarding-guide.png'
const ALLOWED_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp'])

function pngSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 24) return null
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (!signature.every((value, index) => bytes[index] === value)) return null
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

function jpegSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let offset = 2
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1
      continue
    }
    const marker = bytes[offset + 1]!
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2
      continue
    }
    const length = bytes.readUInt16BE(offset + 2)
    if (length < 2) return null
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isSof) {
      return { width: bytes.readUInt16BE(offset + 7), height: bytes.readUInt16BE(offset + 5) }
    }
    offset += 2 + length
  }
  return null
}

function webpSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 30 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') return null
  const chunk = bytes.toString('ascii', 12, 16)
  if (chunk === 'VP8X' && bytes.length >= 30) {
    const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16))
    const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16))
    return { width, height }
  }
  if (chunk === 'VP8 ' && bytes.length >= 30) {
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff }
  }
  if (chunk === 'VP8L' && bytes.length >= 25) {
    const bits = bytes.readUInt32LE(21)
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
  }
  return null
}

export function imageDimensions(filePath: string): { width: number; height: number } | null {
  try {
    const bytes = readFileSync(filePath)
    const ext = extname(filePath).toLowerCase()
    if (ext === '.png') return pngSize(bytes)
    if (ext === '.jpg' || ext === '.jpeg') return jpegSize(bytes)
    if (ext === '.webp') return webpSize(bytes)
    return pngSize(bytes) ?? jpegSize(bytes) ?? webpSize(bytes)
  } catch {
    return null
  }
}

export function describeGuideImage(filePath: string, displayName: string, updatedAt: number): GuideImageMeta {
  const stats = statSync(filePath)
  const dimensions = imageDimensions(filePath)
  return {
    path: filePath,
    name: displayName,
    width: dimensions?.width ?? null,
    height: dimensions?.height ?? null,
    size: stats.size,
    updatedAt,
  }
}

/** Copy the ready-made onboarding guide into the account guide folder on first seed. */
export function seedGuideImage(guideDir: string, source: string | null | undefined, now: number): GuideImageMeta | null {
  const target = join(guideDir, SEED_GUIDE_FILE_NAME)
  try {
    if (!existsSync(target) && source && existsSync(source) && resolve(source) !== resolve(target)) {
      mkdirSync(guideDir, { recursive: true })
      copyFileSync(source, target)
    }
    if (!existsSync(target)) return null
    return describeGuideImage(target, SEED_GUIDE_FILE_NAME, now)
  } catch {
    return null
  }
}

/** Copy a replacement image chosen in the admin page into the guide folder. */
export function copyGuideImage(guideDir: string, sourcePath: string, now: number): GuideImageMeta {
  if (!existsSync(sourcePath)) throw codedError('E_GUIDE_IMAGE', '选择的图片不存在')
  const stats = statSync(sourcePath)
  if (!stats.isFile()) throw codedError('E_GUIDE_IMAGE', '请选择一张图片文件')
  if (stats.size > GUIDE_IMAGE_MAX_BYTES) throw codedError('E_GUIDE_IMAGE', '引导图不能超过 10 MB')
  const ext = extname(sourcePath).toLowerCase()
  if (!ALLOWED_EXTENSIONS.has(ext)) throw codedError('E_GUIDE_IMAGE', '引导图仅支持 PNG、JPG、WEBP')
  mkdirSync(guideDir, { recursive: true })
  const target = join(guideDir, `guide-${now}-${randomUUID().slice(0, 8)}${ext}`)
  if (resolve(sourcePath) !== resolve(target)) copyFileSync(sourcePath, target)
  return describeGuideImage(target, basename(sourcePath), now)
}

/** Remove a replaced guide image, only when it lives in the guide folder. */
export function removeGuideImage(guideDir: string, imagePath: string | null | undefined): void {
  if (!imagePath) return
  const resolved = resolve(imagePath)
  const root = resolve(guideDir)
  if (resolved !== root && (resolved.startsWith(`${root}\\`) || resolved.startsWith(`${root}/`))) {
    rmSync(resolved, { force: true })
  }
}
