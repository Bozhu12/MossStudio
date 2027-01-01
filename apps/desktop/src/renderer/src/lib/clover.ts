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
