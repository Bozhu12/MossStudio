import { Image as ImageIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ShootAssetIndexItem } from '@shared/types'
import { CloverPicture } from '../../components/common/CloverImage'
import { styleSampleThumbSrc, type StyleSampleView } from './styleSamples'
import { useShootStore } from './shootStore'

/**
 * Cover thumbnail on a style preset card. Requests the manifest list once for the
 * style, but only mounts `<img>` (local `clover://` URL) or requests a remote
 * cached thumbnail once the card nears the viewport (`IntersectionObserver`).
 */
export function StyleCoverThumb({
  styleId,
  label,
  remoteFallback,
  onOpen,
}: {
  styleId: string
  label: string
  remoteFallback?: ShootAssetIndexItem
  onOpen: () => void
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const localList = useShootStore((state) => state.styleSamples[styleId])
  const localLoaded = useShootStore((state) => Boolean(state.styleSamplesLoaded[styleId]))
  const loadStyleSamples = useShootStore((state) => state.loadStyleSamples)
  const requestThumbs = useShootStore((state) => state.requestThumbs)
  const thumbUrls = useShootStore((state) => state.thumbUrls)
  const [failedSrc, setFailedSrc] = useState<string | undefined>()

  useEffect(() => {
    void loadStyleSamples(styleId)
  }, [styleId, loadStyleSamples])

  useEffect(() => {
    if (visible) return
    const el = box.current
    if (!el || typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: '120px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [visible])

  const cover: StyleSampleView | undefined = localList?.length
    ? {
        key: `local:${localList[0]!.id}`,
        id: localList[0]!.id,
        source: localList[0]!.source,
        author: localList[0]!.author,
        license: localList[0]!.license,
        localUrl: localList[0]!.url,
      }
    : remoteFallback
      ? {
          key: `remote:${remoteFallback.sourceId}:${remoteFallback.id}`,
          id: remoteFallback.id,
          source: 'remote',
          author: remoteFallback.author,
          license: remoteFallback.license,
          remote: { sourceId: remoteFallback.sourceId, id: remoteFallback.id, thumb: remoteFallback.thumb },
        }
      : undefined

  useEffect(() => {
    if (visible && cover?.remote) requestThumbs([{ sourceId: cover.remote.sourceId, id: cover.remote.id }])
  }, [visible, cover?.remote, requestThumbs])

  const src = cover ? styleSampleThumbSrc(cover, thumbUrls) : undefined
  const ready = localLoaded || cover !== undefined
  const failed = failedSrc === src
  const showImage = Boolean(visible && src && !failed)

  const inner =
    src && showImage ? (
      <CloverPicture
        src={src}
        crossOrigin="anonymous"
        alt={`${label}画风封面样片`}
        onError={() => setFailedSrc(src)}
        className="size-full object-cover"
      />
    ) : (
      <div className="flex size-full flex-col items-center justify-center gap-1 bg-well p-2 text-center text-ink-2">
        <ImageIcon className="size-5" strokeWidth={1.6} />
        <span className="text-caption text-ink">{ready || localLoaded ? '暂无样片' : '正在读取…'}</span>
      </div>
    )

  return (
    <div ref={box} className="relative aspect-[4/3] w-full overflow-hidden rounded-md bg-well" data-style-cover={styleId}>
      {cover && src && !failed ? (
        <button
          type="button"
          aria-label={`放大查看 ${label} 样片`}
          data-style-cover-open={styleId}
          onClick={onOpen}
          className="block size-full cursor-zoom-in"
        >
          {inner}
        </button>
      ) : (
        inner
      )}
    </div>
  )
}
