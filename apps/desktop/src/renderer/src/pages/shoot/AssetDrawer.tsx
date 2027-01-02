import { Check, ExternalLink, Image as ImageIcon, Sparkles } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Ipc } from '@shared/channels'
import { SHOOT_AXES, SHOOT_STYLE_PRESETS, type ShootStylePreset } from '@shared/shoot'
import type { ShootAssetIndexItem } from '@shared/types'
import { call } from '../../lib/api'
import { Button, EmptyState, Input, LoadingRow, Modal, Pill, ProgressBar, Sheet, cn, useCopyText, useToast } from '../../components/ui'
import { Notice } from '../../components/common/Notice'
import { dateTime } from '../../lib/format'
import { useApp } from '../../store'
import { AXIS_LABELS } from './AxisStrip'
import { creditLabel, sourceOfItem, thumbKeyOf } from './assets'
import { CATALOG_PAGE_SIZE, buildFacetGroups, catalogBaseCount, filterCatalogItems, matchesCatalogQuery } from './catalog'
import { CloverPicture } from '../../components/common/CloverImage'
import { useShootStore } from './shootStore'
import { cloverUrl } from '../../lib/clover'
import { StyleCoverThumb } from './StyleCoverThumb'
import { StyleSampleLightbox } from './StyleSampleLightbox'
import { mergeStyleSamples, remoteStyleItemsForPreset, type StyleSampleView } from './styleSamples'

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

/** Right-side sheet for picking remote catalog items and built-in style presets. */
export function AssetDrawer(): React.JSX.Element {
  const open = useShootStore((state) => state.drawerOpen)
  const setDrawer = useShootStore((state) => state.setDrawer)
  const axis = useShootStore((state) => state.drawerAxis)
  const setAxis = useShootStore((state) => state.setDrawerAxis)
  const search = useShootStore((state) => state.drawerSearch)
  const setSearch = useShootStore((state) => state.setDrawerSearch)
  const facet = useShootStore((state) => state.drawerFacet)
  const setFacet = useShootStore((state) => state.setDrawerFacet)
  const assetIndex = useShootStore((state) => state.assetIndex)
  const loading = useShootStore((state) => state.assetIndexLoading)
  const loadError = useShootStore((state) => state.assetIndexError)
  const stale = useShootStore((state) => state.assetIndexStale)
  const staleReason = useShootStore((state) => state.assetIndexStaleReason)
  const assetIndexFallback = useShootStore((state) => state.assetIndexFallback)
  const fetchedAt = useShootStore((state) => state.assetIndexFetchedAt)
  const loadIndex = useShootStore((state) => state.loadAssetIndex)
  const assetError = useShootStore((state) => state.assetError)
  const clearAssetError = useShootStore((state) => state.clearAssetError)
  const fetchingKeys = useShootStore((state) => state.fetchingKeys)
  const recipe = useShootStore((state) => state.recipe)
  const thumbUrls = useShootStore((state) => state.thumbUrls)
  const toggleCatalogItem = useShootStore((state) => state.toggleCatalogItem)
  const toggleStyle = useShootStore((state) => state.toggleStyle)
  const selectStyleSample = useShootStore((state) => state.selectStyleSample)
  const settings = useApp((state) => state.settings)
  const toast = useToast()
  const copy = useCopyText()
  const navigate = useNavigate()

  const [lightbox, setLightbox] = useState<ShootAssetIndexItem | null>(null)
  const [styleLightboxId, setStyleLightboxId] = useState<string | null>(null)
  const [online, setOnline] = useState(() => navigator.onLine)
  const [visibleLimit, setVisibleLimit] = useState(CATALOG_PAGE_SIZE)
  const loadMoreRef = useRef<HTMLDivElement>(null)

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
  const remoteAxis = axis === 'style' ? null : axis

  const cards: DrawerCard[] = useMemo(() => {
    if (axis === 'style') {
      return SHOOT_STYLE_PRESETS.filter(
        (preset) =>
          !query || matchesCatalogQuery({ name: preset.label, author: '', tags: [preset.prompt], facets: undefined }, undefined, query),
      ).map((preset) => ({ kind: 'preset', preset }))
    }
    if (!assetIndex) return []
    return filterCatalogItems(assetIndex, { axis, canSeeR18, query, facet }).map((item) => {
      const source = sourceOfItem(assetIndex, item)
      return {
        kind: 'remote' as const,
        item,
        sourceName: source?.name || item.sourceId,
        sourceAuthor: source?.author || item.author,
      }
    })
  }, [axis, assetIndex, query, canSeeR18, facet])

  const facetGroups = useMemo(() => {
    if (!remoteAxis || !assetIndex) return []
    return buildFacetGroups(assetIndex, { axis: remoteAxis, canSeeR18, query })
  }, [remoteAxis, assetIndex, canSeeR18, query])

  const facetBaseCount = useMemo(() => {
    if (!remoteAxis || !assetIndex) return 0
    return catalogBaseCount(assetIndex, { axis: remoteAxis, canSeeR18, query })
  }, [remoteAxis, assetIndex, canSeeR18, query])

  const facetKey = facet ? `${facet.dim}:${facet.value}` : ''

  useEffect(() => {
    setVisibleLimit(CATALOG_PAGE_SIZE)
  }, [axis, query, facetKey, assetIndex])

  const hasMore = cards.length > visibleLimit
  const shownCards = cards.slice(0, visibleLimit)
  const shownCount = Math.min(visibleLimit, cards.length)

  useEffect(() => {
    if (!hasMore) return
    const el = loadMoreRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleLimit((current) => Math.min(current + CATALOG_PAGE_SIZE, cards.length))
        }
      },
      { rootMargin: '240px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasMore, cards.length, visibleLimit])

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

  async function handleSelectSample(sample: StyleSampleView): Promise<void> {
    if (!activeStylePreset) return
    const result = await selectStyleSample(activeStylePreset.id, sample.id)
    if (!result.ok) {
      toast.push(result.message, 'error')
      return
    }
    setStyleLightboxId(null)
    toast.push(`已选用这张样片作为「${activeStylePreset.label}」的风格参考图`, 'success')
  }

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
        description="点击卡片选中，再次点击取消。CC0 来源可存入本机离线包离线使用，其余素材在运行时逐张引用自原站。"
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
            素材来自公开图库并在界面标注作者与许可，图片在运行时从原站按需加载、不随软件分发。只有 CC0 来源（anhao
            人像、Shisei）可以存入本机离线包并标为「离线包内」，其余来源条款禁止镜像、标为「需联网」。详情可点每张卡片的「详情」查看。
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

          {remoteAxis && facetGroups.length ? (
            <div
              className="flex items-center gap-2 overflow-x-auto pb-1"
              data-facet-strip={axis}
              role="group"
              aria-label={`${AXIS_LABELS[axis]}二级分类`}
            >
              <button
                type="button"
                data-facet-all
                aria-pressed={!facet}
                onClick={() => setFacet(null)}
                className={cn(
                  'shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-caption transition-colors',
                  !facet ? 'bg-ink font-semibold text-on-ink' : 'bg-panel text-ink hover:bg-well',
                )}
              >
                全部 {facetBaseCount}
              </button>
              {facetGroups.map((group) => (
                <div key={group.dim} className="flex shrink-0 items-center gap-1.5">
                  <span className="shrink-0 text-caption text-ink-2">{group.label}</span>
                  {group.values.map((entry) => {
                    const active = facet?.dim === group.dim && facet.value === entry.value
                    return (
                      <button
                        key={`${group.dim}:${entry.value}`}
                        type="button"
                        data-facet-dim={group.dim}
                        data-facet-value={entry.value}
                        aria-pressed={active}
                        onClick={() => setFacet(active ? null : { dim: group.dim, value: entry.value })}
                        className={cn(
                          'shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-caption transition-colors',
                          active ? 'bg-ink font-semibold text-on-ink' : 'bg-panel text-ink hover:bg-well',
                        )}
                      >
                        {entry.value} {entry.count}
                      </button>
                    )
                  })}
                </div>
              ))}
            </div>
          ) : null}

          <div className="flex items-center gap-2">
            <Input
              aria-label="搜索素材"
              placeholder={
                axis === 'portrait'
                  ? '搜索人像名称、发型、分区或标签（中英文）…'
                  : axis === 'outfit'
                    ? '搜索服装名称、来源、季节或标签（中英文）…'
                    : axis === 'pose'
                      ? '搜索姿势名称、分类、视角或标签（中英文）…'
                      : '搜索画风名称或描述…'
              }
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="flex-1"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-caption text-ink-2">
            <span>{canSeeR18 ? '已显示成人向素材（安全模式已关）' : '安全模式开启中：仅显示 SFW 素材'}</span>
            <span data-asset-count={cards.length}>
              {axis === 'style' ? `共 ${cards.length} 个画风` : `共 ${cards.length} 条 / 已显示 ${shownCount} 条`}
            </span>
            <span>
              已选：人像 {recipe.portraits.length} · 服装 {recipe.outfits.length} · 姿势 {recipe.poses.length} · 风格{' '}
              {recipe.styleIds.length}
            </span>
          </div>

          {!online ? (
            <Notice tone="warn">
              当前网络处于离线状态：标有「离线包内」的 CC0 素材仍可浏览和导入原图；标有「需联网」的素材需要联网后才能使用。
            </Notice>
          ) : null}
          {stale && assetIndexFallback === 'offline' ? (
            <Notice
              tone="warn"
              data-stale-notice
              data-offline-fallback
              title="正在使用本机离线包"
              action={
                <Button size="xs" onClick={() => void loadIndex(true)}>
                  重试
                </Button>
              }
            >
              原站暂时连不上{staleReason ? `（${staleReason}）` : ''}
              ，现在显示的是本机 CC0 离线包里的 1,556 条素材（anhao 人像与 Shisei）；标有「需联网」的条目需要联网后再看。
            </Notice>
          ) : stale && assetIndexFallback === 'bundled' ? (
            <Notice
              tone="warn"
              data-stale-notice
              data-bundled-notice
              title="原站暂时连不上，正在显示随包自带的兜底素材"
              action={
                <Button size="xs" onClick={() => void loadIndex(true)}>
                  重试
                </Button>
              }
            >
              全量素材目录（人像 / 服装 / 姿势数千条）加载失败{staleReason ? `（${staleReason}）` : ''}
              。现在只显示随包自带的 26 条兜底素材，不代表素材库只有这么多；请检查网络后点「重试」。
            </Notice>
          ) : stale ? (
            <Notice
              tone="warn"
              data-stale-notice
              title="素材列表已过期"
              action={
                <Button size="xs" onClick={() => void loadIndex(true)}>
                  重新加载
                </Button>
              }
            >
              素材库暂时连不上{staleReason ? `（${staleReason}）` : ''}，现在显示的是 {fetchedAt ? dateTime(fetchedAt) : '之前'}
              缓存到本机的旧列表，部分图片地址可能已经失效。
            </Notice>
          ) : null}
          {loadError ? (
            <Notice
              tone="warn"
              action={
                <Button size="xs" onClick={() => void loadIndex(true)}>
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
              <>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3" data-asset-grid={axis}>
                  {shownCards.map((card) => {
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
                        data-asset-offline={item.offlinePack ? 'offline' : 'online'}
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
                          <span className="absolute bottom-1.5 left-1.5" data-asset-offline-badge>
                            <Pill tone={item.offlinePack ? 'ok' : 'accent'}>{item.offlinePack ? '离线包内' : '需联网'}</Pill>
                          </span>
                          {item.rating === 'r18' ? (
                            <span className="absolute bottom-1.5 right-1.5">
                              <Pill tone="warn">R18</Pill>
                            </span>
                          ) : null}
                        </button>
                        {fetching ? (
                          <ProgressBar value={null} label={`正在下载 ${item.name} 原图`} className="w-full rounded-none" />
                        ) : null}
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
                {hasMore ? (
                  <div ref={loadMoreRef} data-load-more className="flex flex-col items-center gap-2 py-2 text-caption text-ink-2">
                    <span>
                      已显示 {shownCount} / {cards.length} 条，继续向下滚动加载更多
                    </span>
                    <Button
                      size="xs"
                      tone="ghost"
                      onClick={() => setVisibleLimit((current) => Math.min(current + CATALOG_PAGE_SIZE, cards.length))}
                    >
                      加载下一批
                    </Button>
                  </div>
                ) : null}
              </>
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
        styleReference={recipe.styleReference}
        onClose={() => setStyleLightboxId(null)}
        onSelectStyle={() => {
          if (!activeStylePreset) return
          if (!recipe.styleIds.includes(activeStylePreset.id)) toggleStyle(activeStylePreset.id)
          setStyleLightboxId(null)
        }}
        onUseSample={handleSelectSample}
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
                <CloverPicture src={lightboxSrc} crossOrigin="anonymous" alt={lightbox.name} className="size-full object-contain" />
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
              <p className="text-caption text-ink-2">
                {lightbox.offlinePack
                  ? '这张图已保存在本机 CC0 离线包内，可离线使用；离线包不随软件或分享物分发。'
                  : '本软件在运行时引用该图，不随软件分发。'}
              </p>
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
  // A failed thumb under a stale index is usually a dead address, not an offline machine; say so.
  const stale = useShootStore((state) => state.assetIndexStale)
  const markThumbFailed = useShootStore((state) => state.markThumbFailed)
  const requestThumbs = useShootStore((state) => state.requestThumbs)
  // A reloaded index resets thumbFailed; asking again then gives a dead address a second chance.
  const assetIndex = useShootStore((state) => state.assetIndex)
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
  }, [visible, sourceId, assetId, requestThumbs, assetIndex])

  return (
    <div ref={box} data-thumb-for={assetId} className="size-full bg-well">
      {url && !failed ? (
        <CloverPicture src={url} crossOrigin="anonymous" alt="" onError={() => markThumbFailed(key)} className="size-full object-cover" />
      ) : (
        <div className="flex size-full flex-col items-center justify-center gap-1.5 p-3 text-center text-ink">
          <ImageIcon className="size-6" strokeWidth={1.6} />
          <span className="line-clamp-2 text-caption">{name}</span>
          {failed ? <span className="text-micro text-ink-3">{stale ? '地址可能已失效' : '离线或未加载'}</span> : null}
        </div>
      )}
    </div>
  )
}
