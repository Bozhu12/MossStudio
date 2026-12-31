import { existsSync, mkdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dialog, ipcMain, protocol } from '@test/mocks/electron'
import { Ipc } from '@shared/channels'
import type { ShootStyleImageReply, ShootStyleSampleList } from '@shared/types'
import { paths } from '@main/lib/paths'
import { registerGalleryProtocol } from '@main/services/gallery'
import { registerIpc } from '@main/ipc'
import { useTempDataRoot } from '@test/helpers/tempDir'

registerIpc()
const dataRoot = useTempDataRoot()

const fakeEvent = { sender: { isDestroyed: () => false, send: () => undefined } }

function invoke<T>(
  channel: string,
  payload?: unknown,
): Promise<{ ok: true; data: T } | { ok: false; error: { code: string; message: string } }> {
  const handler = ipcMain.handlers.get(channel)
  expect(handler, channel).toBeDefined()
  return handler!(fakeEvent, payload) as ReturnType<typeof invoke<T>>
}

function png(width: number, height: number, tag = 0): Buffer {
  const header = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0)
  header.writeUInt32BE(13, 8)
  header.write('IHDR', 12, 'ascii')
  header.writeUInt32BE(width, 16)
  header.writeUInt32BE(height, 20)
  return tag ? Buffer.concat([header, Buffer.from([tag])]) : header
}

function styleDir(styleId: string): string {
  return join(paths.shootStyles(), styleId)
}

function writeManifest(styleId: string, images: unknown[], extra: Record<string, unknown> = {}): void {
  const dir = styleDir(styleId)
  mkdirSync(join(dir, 'images'), { recursive: true })
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ styleId, updatedAt: '2026-12-31T01:00:00.000Z', images, ...extra }, null, 2))
}

function seedGenerated(styleId = 'realistic', count = 3): void {
  mkdirSync(join(styleDir(styleId), 'images'), { recursive: true })
  const images = []
  for (let i = 1; i <= count; i += 1) {
    const id = `img-${String(i).padStart(4, '0')}`
    writeFileSync(join(styleDir(styleId), 'images', `${id}.png`), png(64 + i, 96, i))
    images.push({
      id,
      file: `images/${id}.png`,
      source: 'generated',
      author: `engine-${i}`,
      license: 'CC0-1.0',
      attributionNote: 'local generation',
      createdAt: '2026-12-31',
    })
  }
  mkdirSync(join(styleDir(styleId), 'images'), { recursive: true })
  writeManifest(styleId, images, { generatorVersion: 1 })
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('shoot style gallery storage and manifest', () => {
  it('reads an external generator manifest in images order with local paths and clover:// URLs', async () => {
    seedGenerated('realistic', 3)
    // A fourth manifest row whose file was removed from disk and a traversal row are skipped.
    const manifestPath = join(styleDir('realistic'), 'manifest.json')
    const raw = JSON.parse(readFileSync(manifestPath, 'utf8'))
    raw.images.push({ id: 'img-0004', file: 'images/img-0004.png', source: 'generated' })
    raw.images.push({ id: 'img-9999', file: '../../escape.png', source: 'uploaded' })
    writeFileSync(join(dataRoot(), 'escape.png'), png(32, 32))
    writeFileSync(manifestPath, JSON.stringify(raw))

    const result = await invoke<ShootStyleSampleList>(Ipc.shootStylesList, { styleId: 'realistic' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.images.map((image) => image.id)).toEqual(['img-0001', 'img-0002', 'img-0003'])
    expect(result.data.images[0]).toMatchObject({
      source: 'generated',
      author: 'engine-1',
      license: 'CC0-1.0',
      file: 'images/img-0001.png',
    })
    expect(result.data.images[0]!.path).toBe(join(styleDir('realistic'), 'images', 'img-0001.png'))
    expect(result.data.images[0]!.url).toContain('clover://local?path=')
  })

  it('returns image header size from shoot:styles-image and E_NOT_FOUND for unknown samples', async () => {
    seedGenerated('anime', 2)
    const found = await invoke<ShootStyleImageReply>(Ipc.shootStylesImage, { styleId: 'anime', imageId: 'img-0002' })
    expect(found).toMatchObject({ ok: true, data: { width: 66, height: 96 } })
    if (found.ok) expect(found.data.url.startsWith('clover://')).toBe(true)

    const missing = await invoke(Ipc.shootStylesImage, { styleId: 'anime', imageId: 'img-9999' })
    expect(missing).toMatchObject({ ok: false, error: { code: 'E_NOT_FOUND' } })
  })

  it('reports a readable E_NOT_FOUND instead of crashing when a manifest sample file disappeared from disk', async () => {
    seedGenerated('shinkai', 1)
    rmSync(join(styleDir('shinkai'), 'images', 'img-0001.png'))
    const missing = await invoke(Ipc.shootStylesImage, { styleId: 'shinkai', imageId: 'img-0001' })
    expect(missing).toMatchObject({ ok: false, error: { code: 'E_NOT_FOUND', message: '样片文件已不在本机上' } })
  })

  it('serves style samples over clover:// while refusing paths outside the style root', async () => {
    seedGenerated('retro-film', 1)
    let handler: ((request: { url: string }) => Promise<Response>) | undefined
    vi.spyOn(protocol, 'handle').mockImplementation(((_scheme: string, fn: typeof handler) => {
      handler = fn
    }) as never)
    registerGalleryProtocol()
    expect(handler).toBeDefined()

    const samplePath = join(styleDir('retro-film'), 'images', 'img-0001.png')
    const allowed = await handler!({ url: `clover://local?path=${encodeURIComponent(samplePath)}` })
    expect(allowed.status).toBe(200)
    expect(allowed.headers.get('content-type')).toBe('image/png')

    const outside = join(dataRoot(), 'outside.png')
    writeFileSync(outside, png(10, 10))
    const denied = await handler!({ url: `clover://local?path=${encodeURIComponent(outside)}` })
    expect(denied.status).toBe(403)
  })

  it('degrades missing or corrupted manifests to an empty list and recovers on upload', async () => {
    const missing = await invoke<ShootStyleSampleList>(Ipc.shootStylesList, { styleId: '3d-toy' })
    expect(missing).toMatchObject({ ok: true, data: { styleId: '3d-toy', images: [] } })

    mkdirSync(styleDir('3d-toy'), { recursive: true })
    writeFileSync(join(styleDir('3d-toy'), 'manifest.json'), '{ broken json', 'utf8')
    const broken = await invoke<ShootStyleSampleList>(Ipc.shootStylesList, { styleId: '3d-toy' })
    expect(broken).toMatchObject({ ok: true, data: { images: [] } })

    const goodPath = join(dataRoot(), 'pick.png')
    writeFileSync(goodPath, png(20, 30))
    const uploaded = await invoke<ShootStyleSampleList>(Ipc.shootStylesUpload, { styleId: '3d-toy', paths: [goodPath] })
    expect(uploaded.ok).toBe(true)
    if (uploaded.ok) {
      expect(uploaded.data.images).toHaveLength(1)
      expect(uploaded.data.images[0]).toMatchObject({ id: 'img-0001', source: 'uploaded', file: 'images/img-0001.png' })
    }
    const persisted = JSON.parse(readFileSync(join(styleDir('3d-toy'), 'manifest.json'), 'utf8'))
    expect(persisted.images).toHaveLength(1)
  })
})

describe('shoot style sample editing IPC', () => {
  it('uploads validated files, continues numbering, and rejects bad or oversized images without partial writes', async () => {
    seedGenerated('magazine', 1)
    const first = join(dataRoot(), 'a.png')
    const second = join(dataRoot(), 'b.jpg')
    // Minimal JPEG SOI + SOF0 frame header for readImageHeader.
    const jpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x30, 0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff,
      0xd9,
    ])
    writeFileSync(first, png(40, 50))
    writeFileSync(second, jpeg)

    const uploaded = await invoke<ShootStyleSampleList>(Ipc.shootStylesUpload, { styleId: 'magazine', paths: [first, second] })
    expect(uploaded.ok).toBe(true)
    if (uploaded.ok) {
      expect(uploaded.data.images.map((image) => image.id)).toEqual(['img-0001', 'img-0002', 'img-0003'])
      expect(uploaded.data.images[1]).toMatchObject({ source: 'uploaded', file: 'images/img-0002.png' })
      expect(uploaded.data.images[2]).toMatchObject({ source: 'uploaded', file: 'images/img-0003.jpg' })
      expect(uploaded.data.images[0]!.author).toBe('engine-1')
    }

    const bad = join(dataRoot(), 'not-an-image.png')
    writeFileSync(bad, Buffer.from('plain text pretending to be png'))
    const badResult = await invoke<ShootStyleSampleList>(Ipc.shootStylesUpload, { styleId: 'magazine', paths: [second, bad] })
    expect(badResult).toMatchObject({ ok: false, error: { code: 'E_IMAGE_FORMAT' } })

    const huge = join(dataRoot(), 'huge.png')
    writeFileSync(huge, png(10, 10))
    truncateSync(huge, 80 * 1024 * 1024 + 1)
    const hugeResult = await invoke<ShootStyleSampleList>(Ipc.shootStylesUpload, { styleId: 'magazine', paths: [huge] })
    expect(hugeResult).toMatchObject({ ok: false, error: { code: 'E_IMAGE_TOO_LARGE' } })

    // Neither rejected batch touched manifest or added files.
    const after = await invoke<ShootStyleSampleList>(Ipc.shootStylesList, { styleId: 'magazine' })
    if (after.ok) expect(after.data.images.map((image) => image.id)).toEqual(['img-0001', 'img-0002', 'img-0003'])
    expect(existsSync(join(styleDir('magazine'), 'images', 'img-0004.png'))).toBe(false)

    // Schema rejects path-like styleId before service runs.
    const invalidStyle = await invoke(Ipc.shootStylesList, { styleId: '../escape' })
    expect(invalidStyle).toMatchObject({ ok: false, error: { code: 'BAD_REQUEST' } })
  })

  it('opens the file picker when upload paths are omitted and leaves state alone on cancel', async () => {
    seedGenerated('art-25d', 1)
    const pickedPath = join(dataRoot(), 'picked.webp')
    // RIFF/WEBP VP8X header (30 bytes) readImageHeader accepts.
    const webp = Buffer.alloc(30)
    webp.write('RIFF', 0, 'ascii')
    webp.writeUInt32LE(22, 4)
    webp.write('WEBP', 8, 'ascii')
    webp.write('VP8X', 12, 'ascii')
    webp.writeUIntLE(20, 24, 3)
    webp.writeUIntLE(30, 27, 3)
    writeFileSync(pickedPath, webp)

    vi.spyOn(dialog, 'showOpenDialog').mockResolvedValueOnce({ canceled: false, filePaths: [pickedPath] } as never)
    const uploaded = await invoke<ShootStyleSampleList>(Ipc.shootStylesUpload, { styleId: 'art-25d' })
    expect(uploaded.ok).toBe(true)
    if (uploaded.ok) expect(uploaded.data.images.at(-1)).toMatchObject({ file: 'images/img-0002.webp', source: 'uploaded' })

    vi.spyOn(dialog, 'showOpenDialog').mockResolvedValueOnce({ canceled: true, filePaths: [] } as never)
    const canceled = await invoke<ShootStyleSampleList>(Ipc.shootStylesUpload, { styleId: 'art-25d' })
    expect(canceled.ok && canceled.data.images).toHaveLength(2)
  })

  it('replaces one sample in place, deletes files, sets cover and reorders', async () => {
    seedGenerated('cyberpunk', 3)
    const dir = styleDir('cyberpunk')

    const cover = await invoke<ShootStyleSampleList>(Ipc.shootStylesCover, { styleId: 'cyberpunk', imageId: 'img-0003' })
    expect(cover.ok && cover.data.images.map((image) => image.id)).toEqual(['img-0003', 'img-0001', 'img-0002'])
    const manifestAfterCover = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
    expect(manifestAfterCover.generatorVersion).toBe(1)
    expect(manifestAfterCover.images[0].author).toBe('engine-3')

    const down = await invoke<ShootStyleSampleList>(Ipc.shootStylesReorder, {
      styleId: 'cyberpunk',
      imageId: 'img-0003',
      direction: 'down',
    })
    expect(down.ok && down.data.images.map((image) => image.id)).toEqual(['img-0001', 'img-0003', 'img-0002'])

    const upBoundary = await invoke<ShootStyleSampleList>(Ipc.shootStylesReorder, {
      styleId: 'cyberpunk',
      imageId: 'img-0001',
      direction: 'up',
    })
    expect(upBoundary.ok && upBoundary.data.images.map((image) => image.id)).toEqual(['img-0001', 'img-0003', 'img-0002'])

    const replacement = join(dataRoot(), 'replacement.png')
    writeFileSync(replacement, png(128, 256))
    const replaced = await invoke<ShootStyleSampleList>(Ipc.shootStylesUpload, {
      styleId: 'cyberpunk',
      paths: [replacement],
      replaceImageId: 'img-0003',
    })
    expect(replaced.ok).toBe(true)
    if (replaced.ok) {
      expect(replaced.data.images.map((image) => image.id)).toEqual(['img-0001', 'img-0004', 'img-0002'])
      expect(existsSync(join(dir, 'images', 'img-0003.png'))).toBe(false)
      expect(existsSync(join(dir, 'images', 'img-0004.png'))).toBe(true)
    }

    const deleted = await invoke<ShootStyleSampleList>(Ipc.shootStylesDelete, { styleId: 'cyberpunk', imageId: 'img-0001' })
    expect(deleted.ok).toBe(true)
    if (deleted.ok) expect(deleted.data.images.map((image) => image.id)).toEqual(['img-0004', 'img-0002'])
    expect(existsSync(join(dir, 'images', 'img-0001.png'))).toBe(false)

    const deleteMissing = await invoke(Ipc.shootStylesDelete, { styleId: 'cyberpunk', imageId: 'img-0001' })
    expect(deleteMissing).toMatchObject({ ok: false, error: { code: 'E_NOT_FOUND' } })
  })
})
