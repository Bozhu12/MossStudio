import { ChevronLeft, ChevronRight, ExternalLink, Image as ImageIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Ipc } from '@shared/channels'
import type { ShootStyleReference } from '@shared/shoot'
import { call } from '../../lib/api'
import { Button, IconButton, Modal, Pill } from '../../components/ui'
import { useShootStore } from './shootStore'
import { styleSampleThumbSrc, type StyleSampleView } from './styleSamples'

/**
 * Style sample lightbox over a preset's merged sample list. Supports 上一张/下一张
 * buttons, keyboard ←/→ and Esc, counter `第 n / N 张`, and pre-decodes adjacent
 * neighbours (`Image.decode()`) plus `decoding="sync"` on the shown `<img>` so
 * stepping through cached local samples does not flash or stutter.
 */
export function StyleSampleLightbox({
  open,
  presetLabel,
  styleId,
  items,
  initialIndex,
  styleReference,
  onClose,
  onSelectStyle,
  onUseSample,
}: {
  open: boolean
  presetLabel: string
  styleId: string
  items: StyleSampleView[]
  initialIndex: number
  styleReference?: ShootStyleReference
  onClose: () => void
  onSelectStyle: () => void
  onUseSample: (sample: StyleSampleView) => Promise<void> | void
}): React.JSX.Element {
  const [index, setIndex] = useState(initialIndex)
  const [using, setUsing] = useState(false)
  const thumbUrls = useShootStore((state) => state.thumbUrls)
  const requestThumbs = useShootStore((state) => state.requestThumbs)

  useEffect(() => {
    if (open) setIndex(Math.min(Math.max(0, initialIndex), Math.max(0, items.length - 1)))
  }, [open, initialIndex, styleId, items.length])

  // Keep index inside range when remote thumbs or local samples refresh while open.
  useEffect(() => {
    if (items.length === 0) {
      if (index !== 0) setIndex(0)
      return
    }
    if (index >= items.length) setIndex(items.length - 1)
  }, [items.length, index])

  const step = (delta: number): void => {
    if (items.length <= 1) return
    setIndex((current) => (((current + delta) % items.length) + items.length) % items.length)
  }

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'ArrowRight') {
        event.preventDefault()
        step(1)
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        step(-1)
      } else if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // Fetch cached thumbnails for current and neighbour remote items (through main, never origin URL).
  useEffect(() => {
    if (!open || !items.length) return
    const wanted = [index, index + 1, index - 1, (index + 1) % items.length]
    const remoteThumbs = wanted
      .map((i) => items[((i % items.length) + items.length) % items.length])
      .filter((view): view is StyleSampleView => Boolean(view?.remote))
      .map((view) => ({ sourceId: view.remote!.sourceId, id: view.remote!.id }))
    if (remoteThumbs.length) requestThumbs(remoteThumbs)
  }, [open, index, items, requestThumbs])

  // Preload and pre-decode adjacent local images so stepping never decodes on click.
  useEffect(() => {
    if (!open || items.length < 2 || typeof Image === 'undefined') return
    for (const offset of [1, -1, 2]) {
      const view = items[(index + offset + items.length * 2) % items.length]
      const url = view ? styleSampleThumbSrc(view, thumbUrls) : undefined
      if (!url) continue
      const pre = new Image()
      pre.decoding = 'sync'
      pre.src = url
      if (typeof pre.decode === 'function') void pre.decode().catch(() => undefined)
    }
  }, [open, index, items, thumbUrls])

  const current = items[index]
  const src = current ? styleSampleThumbSrc(current, thumbUrls) : undefined
  const isSelected = Boolean(current && styleReference?.styleId === styleId && styleReference.imageId === current.id)

  async function chooseSample(): Promise<void> {
    if (!current || current.remote || using) return
    setUsing(true)
    try {
      await onUseSample(current)
    } finally {
      setUsing(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`${presetLabel} · 画风样片`}
      description="用键盘 ← / → 或下方按钮切换样片；「选用这张样片」会把本机样片作为风格参考图送进引擎，Esc 关闭。"
      width="max-w-4xl"
      footer={
        <>
          <Button tone="ghost" size="md" onClick={onClose}>
            关闭
          </Button>
          <Button
            tone={isSelected ? 'secondary' : 'primary'}
            size="md"
            data-style-lightbox-use={current?.id ?? ''}
            aria-pressed={isSelected}
            disabled={!current || Boolean(current.remote) || using}
            title={current?.remote ? '远端样片只作展示，请选用本机样片作为风格参考图' : undefined}
            onClick={() => void chooseSample()}
          >
            {using ? '正在选用…' : isSelected ? '已选用这张样片' : '选用这张样片'}
          </Button>
          <Button tone="secondary" size="md" onClick={onSelectStyle}>
            选用「{presetLabel}」画风
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3" data-style-lightbox={styleId}>
        <div
          data-dialog-initial-focus
          tabIndex={-1}
          className="relative flex h-[52vh] min-h-72 items-center justify-center overflow-hidden rounded-lg bg-well outline-none"
        >
          {current && src ? (
            <img
              key={current.key}
              src={src}
              crossOrigin="anonymous"
              decoding="sync"
              alt={`${presetLabel}样片 ${index + 1}`}
              data-style-lightbox-image={current.id}
              className="size-full object-contain"
            />
          ) : (
            <div className="flex flex-col items-center gap-2 text-ink-2">
              <ImageIcon className="size-7" strokeWidth={1.6} />
              <span className="text-caption">{items.length ? '正在加载图片…' : '暂无样片'}</span>
            </div>
          )}

          {items.length > 1 ? (
            <>
              <IconButton
                label="上一张"
                data-style-lightbox-prev
                onClick={() => step(-1)}
                className="absolute left-3 top-1/2 size-10 -translate-y-1/2 bg-surface text-ink shadow-float hover:bg-raised"
              >
                <ChevronLeft className="size-5" strokeWidth={1.6} />
              </IconButton>
              <IconButton
                label="下一张"
                data-style-lightbox-next
                onClick={() => step(1)}
                className="absolute right-3 top-1/2 size-10 -translate-y-1/2 bg-surface text-ink shadow-float hover:bg-raised"
              >
                <ChevronRight className="size-5" strokeWidth={1.6} />
              </IconButton>
            </>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Button size="sm" disabled={items.length <= 1} onClick={() => step(-1)}>
              <ChevronLeft className="size-3.5" strokeWidth={1.6} />
              上一张
            </Button>
            <Button size="sm" disabled={items.length <= 1} onClick={() => step(1)}>
              下一张
              <ChevronRight className="size-3.5" strokeWidth={1.6} />
            </Button>
          </div>
          <span data-style-lightbox-counter className="text-ui font-medium text-ink">
            第 {items.length ? index + 1 : 0} / {items.length} 张
          </span>
        </div>

        {current ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-panel px-3 py-2 text-caption text-ink-2">
            <Pill tone={current.source === 'remote' ? 'neutral' : 'accent'}>
              {current.source === 'generated' ? '本机生成' : current.source === 'uploaded' ? '本地上传' : '远端图库'}
            </Pill>
            {isSelected ? <Pill tone="accent-strong">已选用为风格参考</Pill> : null}
            <span>作者：{current.author || '未标注'}</span>
            <span>许可：{current.license || '未标注'}</span>
            {current.licenseUrl ? (
              <Button
                size="xs"
                tone="ghost"
                onClick={() => void call(Ipc.openExternal, { url: current.licenseUrl! }).catch(() => undefined)}
              >
                许可全文
                <ExternalLink className="size-3.5" strokeWidth={1.6} />
              </Button>
            ) : null}
            {current.sourceUrl ? (
              <Button
                size="xs"
                tone="ghost"
                onClick={() => void call(Ipc.openExternal, { url: current.sourceUrl! }).catch(() => undefined)}
              >
                打开原页面
                <ExternalLink className="size-3.5" strokeWidth={1.6} />
              </Button>
            ) : null}
            {current.source === 'remote' ? <span>运行时引用原图，不下载镜像，不随软件分发。</span> : null}
          </div>
        ) : null}
      </div>
    </Modal>
  )
}
