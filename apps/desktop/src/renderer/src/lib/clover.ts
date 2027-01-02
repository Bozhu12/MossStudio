import { useEffect, useState } from 'react'

interface WebClover {
  web?: boolean
  pictureUrl?: (file: string, seq?: number) => Promise<string>
}

const webClover = (): WebClover | undefined => (window as unknown as { clover?: WebClover }).clover

export function cloverUrl(file: string, seq?: number): string {
  if (webClover()?.web) {
    return `/api/studio/picture?path=${encodeURIComponent(file)}${seq === undefined ? '' : `&seq=${seq}`}`
  }
  return `clover://local?path=${encodeURIComponent(file)}${seq === undefined ? '' : `&seq=${seq}`}`
}

export async function cloverPictureUrl(file: string, seq?: number): Promise<string> {
  const clover = webClover()
  if (clover?.web && typeof clover.pictureUrl === 'function') return clover.pictureUrl(file, seq)
  return cloverUrl(file, seq)
}

function directSrc(file: string | undefined, seq?: number): string | undefined {
  if (!file) return undefined
  if (/^data:/i.test(file)) return file
  return webClover()?.web ? undefined : cloverUrl(file, seq)
}

/** The local picture path inside a clover:// or /api/studio/picture URL, when it is one. */
export function cloverPathOf(src: string | undefined): string | undefined {
  if (!src) return undefined
  const query = src.startsWith('clover://local?')
    ? src.slice('clover://local?'.length)
    : src.startsWith('/api/studio/picture?')
      ? src.slice('/api/studio/picture?'.length)
      : ''
  if (!query) return undefined
  return new URLSearchParams(query.split('#')[0]).get('path') ?? undefined
}

/**
 * Resolves a clover picture URL (clover://, /api/studio/picture or a direct data:/blob: URL)
 * into something an <img> can load in this runtime: in the web page the path is fetched with
 * the Authorization header and shown through a cached blob: URL.
 */
export function useCloverPictureSrc(src: string | undefined, seq?: number): string | undefined {
  const path = cloverPathOf(src)
  const direct = path === undefined ? src : undefined
  const fromFile = useCloverSrc(direct ?? path, seq)
  return direct ?? fromFile
}

export function useCloverSrc(file: string | undefined, seq?: number): string | undefined {
  const direct = directSrc(file, seq)
  const key = `${file ?? ''}\0${seq ?? ''}`
  const [resolved, setResolved] = useState<{ key: string; src: string } | null>(null)
  useEffect(() => {
    if (direct !== undefined || !file) return
    let alive = true
    void cloverPictureUrl(file, seq).then(
      (src) => {
        if (alive) setResolved({ key, src })
      },
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [direct, file, seq, key])
  return direct ?? (resolved && resolved.key === key ? resolved.src : undefined)
}
