import { Check, ExternalLink, Image as ImageIcon, Sparkles } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Ipc } from '@shared/channels'
import { SHOOT_AXES, SHOOT_STYLE_PRESETS, type ShootStylePreset } from '@shared/shoot'
import type { ShootAssetIndexItem } from '@shared/types'
import { call } from '../../lib/api'
import { Button, EmptyState, Input, LoadingRow, Modal, Pill, ProgressBar, Sheet, cn, useCopyText, useToast } from '../../components/ui'
import { Notice } from '../../components/common/Notice'
import { useApp } from '../../store'
import { AXIS_LABELS } from './AxisStrip'
import { creditLabel, isSfwItem, sourceOfItem, thumbKeyOf } from './assets'
import { useShootStore } from './shootStore'
import { cloverUrl } from '../../lib/clover'
import { StyleCoverThumb } from './StyleCoverThumb'
import { StyleSampleLightbox } from './StyleSampleLightbox'
import { mergeStyleSamples, remoteStyleItemsForPreset } from './styleSamples'

/** Remote index item plus the matching source metadata for badges and terms. */
interface RemoteCard {
  kind: 'remote'
  item: ShootAssetIndexItem
  sourceName: string
  sourceAuthor: string
}

interface PresetCard {
  kind: 'preset'
  preset: ShootStylePreset
}

type DrawerCard = RemoteCard | PresetCard

function matchesQuery(text: string, query: string): boolean {
  return text.toLowerCase().includes(query.toLowerCase())
}

/** Right-side sheet for picking remote catalog items and built-in style presets. */
export function AssetDrawer(): React.JSX.Element {
  const open = useShootStore((state) => state.drawerOpen)
  const setDrawer = useShootStore((state) => state.setDrawer)
  const axis = useShootStore((state) => state.drawerAxis)
  const setAxis = useShootStore((state) => state.setDrawerAxis)
  const search = useShootStore((state) => state.drawerSearch)
  const setSearch = useShootStore((state) => state.setDrawerSearch)
  const assetIndex = useShootStore((state) => state.assetIndex)
  const loading = useShootStore((state) => state.assetIndexLoading)
  const loadError = useShootStore((state) => state.assetIndexError)
  const stale = useShootStore((state) => state.assetIndexStale)
  const loadIndex = useShootStore((state) => state.loadAssetIndex)
  const assetError = useShootStore((state) => state.assetError)
  const clearAssetError = useShootStore((state) => state.clearAssetError)
  const fetchingKeys = useShootStore((state) => state.fetchingKeys)
  const recipe = useShootStore((state) => state.recipe)
  const thumbUrls = useShootStore((state) => state.thumbUrls)
  const toggleCatalogItem = useShootStore((state) => state.toggleCatalogItem)
  const toggleStyle = useShootStore((state) => state.toggleStyle)
  const settings = useApp((state) => state.settings)
  const toast = useToast()
  const copy = useCopyText()
  const navigate = useNavigate()

  const [lightbox, setLightbox] = useState<ShootAssetIndexItem | null>(null)
  const [styleLightboxId, setStyleLightboxId] = useState<string | null>(null)
  const [online, setOnline] = useState(() => navigator.onLine)

  useEffect(() => {
    const up = (): void => setOnline(true)
    const down = (): void => setOnline(false)
    window.addEventListener('online', up)
    window.addEventListener('offline', down)
    return () => {
      window.removeEventListener('online', up)
      window.removeEventListener('offline', down)
    }
  }, [])

  useEffect(() => {
    if (open && !assetIndex && !loading && !loadError) void loadIndex()
  }, [open, assetIndex, loading, loadError, loadIndex])

  // R18 content needs BOTH an explicit 18+ confirmation and 安全模式 off.
  const canSeeR18 = settings?.shootAdultConfirmed === true && settings?.shootSfwOnly === false
  const query = search.trim()

  const cards: DrawerCard[] = useMemo(() => {
    if (axis === 'style') {
      return SHOOT_STYLE_PRESETS.filter((preset) => !query || matchesQuery(preset.label, query) || matchesQuery(preset.prompt, query)).map(
        (preset) => ({ kind: 'preset', preset }),
      )
    }
    const items = assetIndex?.items ?? []
    return items
      .filter((item) => item.category === axis)
      .filter((item) => (canSeeR18 ? true : isSfwItem(item, sourceOfItem(assetIndex, item))))
      .filter((item) => {
        const source = sourceOfItem(assetIndex, item)
        if (!canSeeR18 && source?.rating === 'r18') return false
        if (!query) return true
        return (
          matchesQuery(item.name, query) ||
          matchesQuery(item.author, query) ||
          matchesQuery(item.tags.join(' '), query) ||
          Boolean(source && matchesQuery(source.name, query))
        )
      })
      .map((item) => {
        const source = sourceOfItem(assetIndex, item)
        return {
          kind: 'remote' as const,
          item,
          sourceName: source?.name || item.sourceId,
          sourceAuthor: source?.author || item.author,
        }
      })
  }, [axis, assetIndex, query, canSeeR18])

  function isSelected(item: ShootAssetIndexItem): boolean {
    if (item.category === 'portrait') return recipe.portraits.some((asset) => asset.assetId === item.id)
    if (item.category === 'outfit') return recipe.outfits.some((asset) => asset.assetId === item.id)
    if (item.category === 'pose') return recipe.poses.some((pose) => pose.asset?.assetId === item.id)
    return recipe.styleIds.includes(item.id)
  }

  function toggle(card: DrawerCard): void {
    if (card.kind === 'preset') {
      toggleStyle(card.preset.id)
      return
    }
    void toggleCatalogItem(card.item).then((result) => {
      if (result === 'failed') toast.push('安全模式开启中，这张成人向素材不可选', 'info')
    })
  }

  const lightboxSource = lightbox ? sourceOfItem(assetIndex, lightbox) : undefined
  const requestThumbs = useShootStore((state) => state.requestThumbs)
  const localStyleSamples = useShootStore((state) => state.styleSamples)

  const presetSampleViews = useMemo(() => {
    const map: Record<string, ReturnType<typeof mergeStyleSamples>> = {}
    for (const preset of SHOOT_STYLE_PRESETS) {
      const remoteItems = remoteStyleItemsForPreset(assetIndex, preset.id, preset.label, canSeeR18)
      map[preset.id] = mergeStyleSamples(localStyleSamples[preset.id] ?? [], remoteItems, assetIndex)
    }
    return map
  }, [assetIndex, canSeeR18, localStyleSamples])

  const activeStylePreset = styleLightboxId ? SHOOT_STYLE_PRESETS.find((preset) => preset.id === styleLightboxId) : undefined

  useEffect(() => {
    if (lightbox) requestThumbs([{ sourceId: lightbox.sourceId, id: lightbox.id }])
  }, [lightbox, requestThumbs])

  // Lightbox also shows only project-local or cache-served files, never a direct origin URL.
  const lightboxSrc = useMemo(() => {
    if (!lightbox) return undefined
    const selectedAssets = [...recipe.portraits, ...recipe.outfits, ...recipe.poses.flatMap((pose) => (pose.asset ? [pose.asset] : []))]
    const localPath = selectedAssets.find((asset) => asset.assetId === lightbox.id)?.localPath
    return localPath ? cloverUrl(localPath) : thumbUrls[thumbKeyOf(lightbox.sourceId, lightbox.id)]
  }, [lightbox, recipe, thumbUrls])

  return (
    <>
      <Sheet
        open={open}
        onClose={() => setDrawer(false)}
        title="素材库"
        description="点击卡片选中，再次点击取消。所有远端素材在运行时逐张引用自原站。"
        width="max-w-[640px]"
        footer={
          <>
            <Button tone="ghost" size="md" onClick={() => setDrawer(false)}>
              取消
            </Button>
            <Button tone="primary" size="md" onClick={() => setDrawer(false)}>
              选好了
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Notice tone="info">
            素材来自公开图库并在界面标注作者与许可，图片在运行时从原站按需加载、不随软件分发。请按各来源许可范围使用（生成参考、禁止批量下载或镜像等），详情可点每张卡片的「详情」查看。
          </Notice>

          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="素材分类">
            {SHOOT_AXES.map((entryAxis) => {
              const active = axis === entryAxis
              return (
                <button
                  key={entryAxis}
                  type="button"
                  aria-pressed={active}
                  data-drawer-axis={entryAxis}
                  onClick={() => setAxis(entryAxis)}
                  className={cn(
                    'rounded-full px-3.5 py-1.5 text-ui transition-colors',
                    active ? 'bg-ink font-semibold text-on-ink' : 'bg-panel text-ink hover:bg-well',
                  )}
                >
                  {AXIS_LABELS[entryAxis]}
                </button>
              )
            })}
            <div className="flex-1" />
            <Button
              size="xs"
              tone="ghost"
              onClick={() => {
                setDrawer(false)
                void navigate('/shoot/credits')
              }}
            >
              素材来源与许可
            </Button>
          </div>

          <div className="flex items-center gap-2">
            <Input
              aria-label="搜索素材"
              placeholder={`搜索${AXIS_LABELS[axis]}名字、作者或标签…`}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="flex-1"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-caption text-ink-2">
            <span>{canSeeR18 ? '已显示成人向素材（安全模式已关）' : '安全模式开启中：仅显示 SFW 素材'}</span>
            <span>
              已选：人像 {recipe.portraits.length} · 服装 {recipe.outfits.length} · 姿势 {recipe.poses.length} · 风格{' '}
              {recipe.styleIds.length}
            </span>
          </div>

          {!online ? <Notice tone="warn">当前网络处于离线状态。未缓存的图片缩略图会显示占位图，已下载原图的素材照常使用。</Notice> : null}
          {stale ? <Notice tone="warn">素材列表可能过期：当前展示的是上次成功拉取并缓存在本机的列表。</Notice> : null}
          {loadError ? (
            <Notice
              tone="warn"
              action={
                <Button size="xs" onClick={() => void loadIndex()}>
                  重试
                </Button>
              }
            >
              离线或素材库暂时连不上（{loadError}）。远端素材列表未加载时，请用页面上的「上传」导入本地图片。
            </Notice>
          ) : null}
          {assetError ? (
            <Notice
              tone="danger"
              action={
                <Button size="xs" onClick={clearAssetError}>
                  知道了
                </Button>
              }
            >
              {assetError}
            </Notice>
          ) : null}

          {loading ? <LoadingRow label="正在加载素材列表…" /> : null}

          {!loading || cards.length ? (
            cards.length ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3" data-asset-grid={axis}>
                {cards.map((card) => {
                  if (card.kind === 'preset') {
                    const { preset } = card
                    const selected = recipe.styleIds.includes(preset.id)
                    const views = presetSampleViews[preset.id] ?? []
                    const localCount = (localStyleSamples[preset.id] ?? []).length
                    const remoteFallback = !localCount
                      ? remoteStyleItemsForPreset(assetIndex, preset.id, preset.label, canSeeR18)[0]
                      : undefined
                    return (
                      <div
                        key={preset.id}
                        data-asset-card={preset.id}
                        className={cn('flex flex-col rounded-lg bg-panel p-2.5', selected && 'outline-2 outline-accent')}
                      >
                        <StyleCoverThumb
                          styleId={preset.id}
                          label={preset.label}
                          remoteFallback={remoteFallback}
                          onOpen={() => setStyleLightboxId(preset.id)}
                        />
                        <button
                          type="button"
                          aria-label={`选择 ${preset.label}`}
                          aria-pressed={selected}
                          onClick={() => toggle(card)}
                          className="mt-2 flex flex-col items-start gap-1 text-left"
                        >
                          <span className="text-control font-medium text-ink">{preset.label}</span>
                          <span className="line-clamp-3 text-caption text-ink-2">{preset.prompt || '不加额外画风描述'}</span>
                        </button>
                        <div className="mt-auto flex items-center justify-between gap-2 pt-2 text-micro text-ink-2">
                          <span>内置画风</span>
                          <span data-style-sample-count={preset.id}>{views.length ? `${views.length} 张样片` : '暂无样片'}</span>
                        </div>
                      </div>
                    )
                  }

                  const { item } = card
                  const selected = isSelected(item)
                  const fetching = fetchingKeys.includes(`id:${item.id}`)
                  const author = item.author || card.sourceAuthor
                  const creditText = `${author} · ${item.license}`
                  return (
                    <div
                      key={item.id}
                      data-asset-card={item.id}
                      className={cn('flex flex-col overflow-hidden rounded-lg bg-panel', selected && 'outline-2 outline-accent')}
                    >
                      <button
                        type="button"
                        aria-label={`选择 ${item.name}`}
                        aria-pressed={selected}
                        onClick={() => toggle(card)}
                        className="relative block aspect-square w-full overflow-hidden bg-well"
                      >
                        <CachedAssetThumb sourceId={item.sourceId} assetId={item.id} name={item.name} />
                        <span
                          className="absolute left-1.5 top-1.5 max-w-[calc(100%-12px)] truncate rounded bg-panel px-1.5 py-0.5 text-micro text-ink"
                          title={creditLabel({ source: card.sourceName, license: item.license })}
                        >
                          {card.sourceName}
                        </span>
                        {selected ? (
                          <span className="absolute right-1.5 top-1.5 flex size-5 items-center justify-center rounded-full bg-accent text-on-accent">
                            <Check className="size-3.5" strokeWidth={2.4} />
                          </span>
                        ) : null}
                        {item.rating === 'r18' ? (
                          <span className="absolute bottom-1.5 right-1.5">
                            <Pill tone="warn">R18</Pill>
                          </span>
                        ) : null}
                      </button>
                      {fetching ? <ProgressBar value={null} label={`正在下载 ${item.name} 原图`} className="w-full rounded-none" /> : null}
                      <div className="flex flex-col gap-1 p-2">
                        <p className="truncate text-caption font-medium text-ink" title={item.name}>
                          {item.name}
                        </p>
                        <p
                          className="truncate text-caption text-ink-2"
                          data-asset-credit={item.id}
                          title={`${card.sourceName} · ${creditText}`}
                        >
                          {creditText}
                        </p>
                        <div className="mt-0.5 flex items-center justify-between gap-1">
                          <Button size="xs" tone="ghost" onClick={() => setLightbox(item)}>
                            详情
                          </Button>
                          <Button size="xs" tone={selected ? 'secondary' : 'ghost'} onClick={() => toggle(card)}>
                            {selected ? '取消' : '选中'}
                          </Button>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="rounded-lg bg-panel">
                <EmptyState
                  size="section"
                  title={query ? '没有找到匹配的素材' : '这个分类暂时没有可选素材'}
                  description={query ? '换个关键词，或清空搜索框再看看' : '可以换其他分类，或用页面上的「上传」「随机捏人」'}
                />
              </div>
            )
          ) : null}
        </div>
      </Sheet>

      <StyleSampleLightbox
        open={Boolean(styleLightboxId)}
        styleId={activeStylePreset?.id ?? ''}
        presetLabel={activeStylePreset?.label ?? '画风'}
        items={activeStylePreset ? (presetSampleViews[activeStylePreset.id] ?? []) : []}
        initialIndex={0}
        onClose={() => setStyleLightboxId(null)}
        onSelectStyle={() => {
          if (!activeStylePreset) return
          if (!recipe.styleIds.includes(activeStylePreset.id)) toggleStyle(activeStylePreset.id)
          setStyleLightboxId(null)
        }}
      />

      <Modal
        open={Boolean(lightbox)}
        onClose={() => setLightbox(null)}
        title={lightbox?.name ?? '素材详情'}
        width="max-w-xl"
        footer={
          <>
            <Button tone="ghost" size="md" onClick={() => setLightbox(null)}>
              关闭
            </Button>
            {lightbox ? (
              <Button
                size="md"
                tone={isSelected(lightbox) ? 'secondary' : 'primary'}
                onClick={() => {
                  const found = cards.find((entry) => entry.kind === 'remote' && entry.item.id === lightbox.id)
                  if (found && found.kind === 'remote') toggle(found)
                  else void toggleCatalogItem(lightbox)
                }}
              >
                {isSelected(lightbox) ? '取消选择' : '选中这张'}
              </Button>
            ) : null}
          </>
        }
      >
        {lightbox ? (
          <div className="flex flex-col gap-3">
            <div className="flex h-64 items-center justify-center overflow-hidden rounded-lg bg-well">
              {lightboxSrc ? (
                <img src={lightboxSrc} crossOrigin="anonymous" alt={lightbox.name} className="size-full object-contain" />
              ) : (
                <div className="flex flex-col items-center gap-1.5 text-ink-2">
                  <ImageIcon className="size-6" strokeWidth={1.6} />
                  <span className="text-caption">图片尚未缓存</span>
                </div>
              )}
            </div>
            <div className="flex flex-col gap-1.5 text-ui text-ink-2">
              <p>
                <span className="font-medium text-ink">来源：</span>
                {lightboxSource?.name || lightbox.sourceId}
              </p>
              <p>
                <span className="font-medium text-ink">作者：</span>
                {lightbox.author || lightboxSource?.author || '未标注'}
              </p>
              <p>
                <span className="font-medium text-ink">许可：</span>
                {lightbox.license}
                {lightbox.licenseUrl ? (
                  <Button
                    size="xs"
                    tone="ghost"
                    className="ml-2"
                    onClick={() => void call(Ipc.openExternal, { url: lightbox.licenseUrl }).catch(() => undefined)}
                  >
                    查看许可
                    <ExternalLink className="size-3.5" strokeWidth={1.6} />
                  </Button>
                ) : null}
              </p>
              {lightbox.attributionNote ? <p className="text-caption text-ink-2">署名说明：{lightbox.attributionNote}</p> : null}
              <p className="text-caption text-ink-2">本软件在运行时引用该图，不随软件分发。</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {lightbox.sourceUrl ? (
                <Button size="xs" onClick={() => void call(Ipc.openExternal, { url: lightbox.sourceUrl! }).catch(() => undefined)}>
                  打开原页面
                  <ExternalLink className="size-3.5" strokeWidth={1.6} />
                </Button>
              ) : null}
              <Button size="xs" tone="ghost" onClick={() => void copy(`${lightbox.name} - ${lightbox.license}`, '已复制素材与许可信息')}>
                复制署名信息
              </Button>
            </div>
            {lightboxSource ? (
              <div className="flex items-center gap-2 text-caption text-ink-2">
                <Sparkles className="size-3.5" strokeWidth={1.6} />
                来源站点：
                <Button
                  size="xs"
                  tone="ghost"
                  onClick={() => void call(Ipc.openExternal, { url: lightboxSource.homepage }).catch(() => undefined)}
                >
                  {lightboxSource.homepage}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </>
  )
}

/**
 * Fetches a thumbnail through main (`shoot:asset-fetch` with `kind: 'thumb'`) only once
 * its card enters (or nears) the viewport, and renders only the cached `clover://` URL.
 */
function CachedAssetThumb({ sourceId, assetId, name }: { sourceId: string; assetId: string; name: string }): React.JSX.Element {
  const key = thumbKeyOf(sourceId, assetId)
  const url = useShootStore((state) => state.thumbUrls[key])
  const failed = useShootStore((state) => Boolean(state.thumbFailed[key]))
  const markThumbFailed = useShootStore((state) => state.markThumbFailed)
  const requestThumbs = useShootStore((state) => state.requestThumbs)
  const box = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)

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

  useEffect(() => {
    if (visible) requestThumbs([{ sourceId, id: assetId }])
  }, [visible, sourceId, assetId, requestThumbs])

  return (
    <div ref={box} data-thumb-for={assetId} className="size-full bg-well">
      {url && !failed ? (
        <img src={url} crossOrigin="anonymous" alt="" onError={() => markThumbFailed(key)} className="size-full object-cover" />
      ) : (
        <div className="flex size-full flex-col items-center justify-center gap-1.5 p-3 text-center text-ink-2">
          <ImageIcon className="size-6" strokeWidth={1.6} />
          <span className="line-clamp-2 text-caption">{name}</span>
          {failed ? <span className="text-micro text-ink-3">离线或未加载</span> : null}
        </div>
      )}
    </div>
  )
}
