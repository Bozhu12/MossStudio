import { describe, expect, it, vi } from 'vitest'
import { cloverPathOf, cloverPictureUrl } from '@renderer/lib/clover'

describe('clover picture URLs in the web page', () => {
  it('extracts the picture path from web and desktop picture URLs', () => {
    expect(cloverPathOf('/api/studio/picture?path=%2Fdata%2Fa.png&seq=3')).toBe('/data/a.png')
    expect(cloverPathOf('clover://local?path=%2Fdata%2Fb.png')).toBe('/data/b.png')
    expect(cloverPathOf('data:image/png;base64,AAAA')).toBeUndefined()
  })

  it('resolves web picture URLs through the authenticated bridge blob loader', async () => {
    const pictureUrl = vi.fn(async (path: string) => 'blob:test:' + path)
    ;(window as unknown as { clover: unknown }).clover = { web: true, pictureUrl }
    await expect(cloverPictureUrl('/data/a.png', 3)).resolves.toBe('blob:test:/data/a.png')
    expect(pictureUrl).toHaveBeenCalledWith('/data/a.png', 3)
    delete (window as unknown as { clover?: unknown }).clover
  })
})
