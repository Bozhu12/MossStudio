import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { copyGuideImage, imageDimensions, removeGuideImage, seedGuideImage } from '@main/services/account/guide'
import { useTempDir } from '@test/helpers/tempDir'

const tempDir = useTempDir('moss-guide-')

function png(width: number, height: number, extraBytes = 0): Buffer {
  const bytes = Buffer.alloc(24 + extraBytes)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0)
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  return bytes
}

describe('local guide images', () => {
  it('reads PNG dimensions and metadata', () => {
    const file = join(tempDir(), 'guide.png')
    writeFileSync(file, png(1080, 5189))
    expect(imageDimensions(file)).toEqual({ width: 1080, height: 5189 })
    expect(imageDimensions(join(tempDir(), 'missing.png'))).toBeNull()
  })

  it('copies the seed image into the guide folder once and reports its metadata', () => {
    const guideDir = join(tempDir(), 'account', 'guide')
    const source = join(tempDir(), 'source.png')
    writeFileSync(source, png(1080, 5189, 100))
    expect(seedGuideImage(guideDir, null, 1000)).toBeNull()
    const seeded = seedGuideImage(guideDir, source, 2000)
    expect(seeded).toMatchObject({
      path: join(guideDir, 'mossstudio-onboarding-guide.png'),
      name: 'mossstudio-onboarding-guide.png',
      width: 1080,
      height: 5189,
      size: 124,
      updatedAt: 2000,
    })
    expect(existsSync(seeded!.path)).toBe(true)
    // A second seed with another source keeps the existing file.
    const again = seedGuideImage(guideDir, join(tempDir(), 'other.png'), 3000)
    expect(again?.path).toBe(seeded?.path)
  })

  it('copies a replacement image into the guide folder and validates the source', () => {
    const guideDir = join(tempDir(), 'account', 'guide')
    mkdirSync(guideDir, { recursive: true })
    const source = join(tempDir(), 'chosen.png')
    writeFileSync(source, png(640, 480, 8))
    const copied = copyGuideImage(guideDir, source, 5000)
    expect(dirname(copied.path)).toBe(guideDir)
    expect(basename(copied.path)).toMatch(/^guide-5000-[0-9a-f]{8}\.png$/)
    expect(copied).toMatchObject({ name: 'chosen.png', width: 640, height: 480, size: 32, updatedAt: 5000 })
    expect(existsSync(copied.path)).toBe(true)

    expect(() => copyGuideImage(guideDir, join(tempDir(), 'missing.png'), 6000)).toThrow(/不存在/)
    const text = join(tempDir(), 'notes.txt')
    writeFileSync(text, 'not an image')
    expect(() => copyGuideImage(guideDir, text, 6000)).toThrow(/仅支持/)
  })

  it('removes only files inside the guide folder', () => {
    const guideDir = join(tempDir(), 'account', 'guide')
    mkdirSync(guideDir, { recursive: true })
    const inside = join(guideDir, 'old.png')
    const outside = join(tempDir(), 'outside.png')
    writeFileSync(inside, png(10, 10))
    writeFileSync(outside, png(10, 10))
    removeGuideImage(guideDir, inside)
    removeGuideImage(guideDir, outside)
    expect(existsSync(inside)).toBe(false)
    expect(existsSync(outside)).toBe(true)
  })
})
