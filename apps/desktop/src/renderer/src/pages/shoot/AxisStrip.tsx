import { Dices, Image as ImageIcon, PersonStanding, Plus, Sparkles, Upload, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Ipc } from '@shared/channels'
import { SHOOT_STYLE_PRESETS, randomAppearance, type ShootAxisId } from '@shared/shoot'
import type { ShootAssetIndexItem } from '@shared/types'
import { call } from '../../lib/api'
import { cloverUrl } from '../../lib/clover'
import { useApp } from '../../store'
import { assetKeyOf, assetThumbSrc, creditLabel, isSfwItem, poseKeyOf, sourceOfItem, thumbKeyOf } from './assets'
import { CloverPicture } from '../../components/common/CloverImage'
import { useShootStore } from './shootStore'
import { Button, FieldLabel, IconButton, Input, cn, useToast } from '../../components/ui'

export const AXIS_LABELS: Record<ShootAxisId, string> = {
  portrait: '人像',
  outfit: '服装',
  pose: '姿势',
  style: '风格',
}

const POSE_TEXT_IDEAS = ['双手插兜站立', '侧身回眸，手扶帽檐', '坐在窗边托腮', '抱臂倚墙微笑', '行走中回头，发丝飘动']

interface StripEntry {
  key: string
  name: string
  sub: string
  thumb?: string
  kind: 'asset' | 'pose-text' | 'pose-image' | 'style' | 'style-ref'
  assetId?: string
  styleId?: string
}

/** One axis strip: title + count, selected thumbnails horizontally, 换一个 on hover, 添加 and upload buttons. */
export function AxisStrip({ axis }: { axis: ShootAxisId }): React.JSX.Element {
  const recipe = useShootStore((state) => state.recipe)
  const assetIndex = useShootStore((state) => state.assetIndex)
  const thumbUrls = useShootStore((state) => state.thumbUrls)
  const addPortrait = useShootStore((state) => state.addPortrait)
  const addOutfit = useShootStore((state) => state.addOutfit)
  const addPose = useShootStore((state) => state.addPose)
  const addTextPose = useShootStore((state) => state.addTextPose)
  const removeAsset = useShootStore((state) => state.removeAsset)
  const removePose = useShootStore((state) => state.removePose)
  const replaceStyle = useShootStore((state) => state.replaceStyle)
  const setDrawer = useShootStore((state) => state.setDrawer)
  const ensureProjectId = useShootStore((state) => state.ensureProjectId)
  const settings = useApp((state) => state.settings)
  const toast = useToast()
  const [poseDraft, setPoseDraft] = useState('')
  const [uploading, setUploading] = useState(false)

  const label = AXIS_LABELS[axis]
  const sfwOnly = settings?.shootSfwOnly !== false
  const activeStyleReference =
    recipe.styleReference && recipe.styleIds.includes(recipe.styleReference.styleId) ? recipe.styleReference : undefined

  const cachedThumb = (asset: { sourceId: string; assetId?: string }): string | undefined =>
    asset.assetId ? thumbUrls[thumbKeyOf(asset.sourceId, asset.assetId)] : undefined

  const entries: StripEntry[] =
    axis === 'portrait'
      ? recipe.portraits.map((asset) => ({
          key: assetKeyOf(asset),
          name: asset.name || '人像',
          sub: asset.credit ? creditLabel(asset.credit) : asset.sourceId === 'random' ? '文字外观' : '本地导入',
          thumb: assetThumbSrc(asset, cachedThumb(asset)),
          kind: 'asset',
          assetId: asset.assetId,
        }))
      : axis === 'outfit'
        ? recipe.outfits.map((asset) => ({
            key: assetKeyOf(asset),
            name: asset.name || '服装',
            sub: asset.credit ? creditLabel(asset.credit) : '本地导入',
            thumb: assetThumbSrc(asset, cachedThumb(asset)),
            kind: 'asset',
            assetId: asset.assetId,
          }))
        : axis === 'pose'
          ? recipe.poses.map((pose) => {
              const imageThumb = pose.asset ? assetThumbSrc(pose.asset, cachedThumb(pose.asset)) : undefined
              return {
                key: poseKeyOf(pose),
                name: pose.description || pose.asset?.name || '姿势参考',
                sub: pose.description && pose.asset ? '图片 + 文字（参考）' : pose.asset ? '姿势参考图（软参考）' : '文字描述',
                thumb: imageThumb,
                kind: imageThumb ? 'pose-image' : pose.asset ? 'pose-image' : 'pose-text',
              }
            })
          : [
              ...recipe.styleIds.map((id) => ({
                key: `style:${id}`,
                name: presetLabel(id),
                sub: '内置画风',
                kind: 'style' as const,
                styleId: id,
              })),
              ...(activeStyleReference
                ? [
                    {
                      key: `style-ref:${activeStyleReference.styleId}:${activeStyleReference.imageId}`,
                      name: `风格参考 ${activeStyleReference.imageId}`,
                      sub: `${presetLabel(activeStyleReference.styleId)} 样片`,
                      thumb: cloverUrl(activeStyleReference.path),
                      kind: 'style-ref' as const,
                    },
                  ]
                : []),
            ]

  function removeEntry(entry: StripEntry): void {
    if (entry.kind === 'style-ref') useShootStore.getState().clearStyleReference()
    else if (axis === 'style' && entry.styleId) useShootStore.getState().toggleStyle(entry.styleId)
    else if (axis === 'portrait' || axis === 'outfit') removeAsset(axis, entry.key)
    else removePose(entry.key)
  }

  async function swapEntry(entry: StripEntry): Promise<void> {
    if (entry.kind === 'style-ref') {
      setDrawer(true, 'style')
      return
    }
    if (axis === 'style' && entry.styleId) {
      replaceStyle(entry.styleId)
      return
    }
    if (axis === 'pose' && !entry.assetId) {
      const currentText = entry.name
      const next = POSE_TEXT_IDEAS[(POSE_TEXT_IDEAS.indexOf(currentText) + 1) % POSE_TEXT_IDEAS.length]!
      removePose(entry.key)
      addPose({ description: next })
      return
    }
    const pool = (assetIndex?.items ?? []).filter((item: ShootAssetIndexItem) => {
      if (item.category !== axis) return false
      if (sfwOnly && !isSfwItem(item, sourceOfItem(assetIndex, item))) return false
      return !entries.some((picked) => picked.assetId === item.id)
    })
    if (!pool.length) {
      setDrawer(true, axis)
      toast.push(`去素材库挑一张新的${label}吧`, 'info')
      return
    }
    const nextItem = pool[0]!
    removeEntry(entry)
    await useShootStore.getState().toggleCatalogItem(nextItem)
  }

  async function uploadLocal(): Promise<void> {
    if (axis !== 'portrait' && axis !== 'outfit') return
    setUploading(true)
    try {
      const paths = await call<string[]>(Ipc.pickImages, { title: `选择${label}图片` }).catch(() => [])
      if (!paths.length) return
      const projectId = await ensureProjectId()
      let okCount = 0
      for (const path of paths) {
        try {
          const imported = await call<{ path: string }>(Ipc.studioImportImage, { projectId, path })
          const base = path.split(/[\\/]/).at(-1) ?? label
          const asset = { sourceId: 'upload', name: base.replace(/\.[^.]+$/, ''), localPath: imported.path, rating: 'sfw' as const }
          if (axis === 'portrait') addPortrait(asset)
          else addOutfit(asset)
          okCount += 1
        } catch (error) {
          toast.push(error instanceof Error ? error.message : '图片导入失败', 'error')
        }
      }
      if (okCount) toast.push(`已加入 ${okCount} 张本地${label}图片`, 'success')
    } finally {
      setUploading(false)
    }
  }

  function randomPortrait(): void {
    const look = randomAppearance()
    addPortrait({ sourceId: 'random', name: look.text, rating: 'sfw' })
  }

  return (
    <section aria-label={label} data-axis-strip={axis} className="flex min-w-0 items-center gap-3 rounded-xl bg-panel px-3.5 py-2">
      <div className="flex w-20 shrink-0 flex-col gap-0.5">
        <FieldLabel as="h3" className="gap-1.5">
          {label} ({entries.length})
        </FieldLabel>
      </div>

      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto py-1" data-strip-scroll={axis}>
        {entries.map((entry) => (
          <div
            key={entry.key}
            data-axis-item={entry.key}
            className="group relative flex w-48 shrink-0 items-center gap-2 rounded-lg bg-surface p-1.5"
          >
            <Thumb entry={entry} icon={iconFor(axis, entry)} />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-caption font-medium text-ink" title={entry.name}>
                {entry.name}
              </span>
              <span className="truncate text-micro text-ink-2">{entry.sub}</span>
            </div>
            <IconButton label={`移除 ${entry.name}`} className="size-7" onClick={() => removeEntry(entry)}>
              <X className="size-3.5" strokeWidth={1.6} />
            </IconButton>

            <div className="absolute inset-0 hidden items-center justify-center gap-1.5 rounded-lg bg-surface group-focus-within:flex group-hover:flex">
              <Button size="xs" onClick={() => void swapEntry(entry)}>
                换一个
              </Button>
              <Button size="xs" tone="ghost" onClick={() => removeEntry(entry)}>
                移除
              </Button>
            </div>
          </div>
        ))}

        {axis === 'style' ? (
          <div className="flex shrink-0 items-center gap-1.5 pl-1">
            {['写实人像写真', '日系二次元', '复古胶片', '新海诚'].map((presetLabelText) => {
              const preset = quickPreset(presetLabelText)
              if (!preset || recipe.styleIds.includes(preset.id)) return null
              const active = recipe.styleIds.includes(preset.id)
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => useShootStore.getState().toggleStyle(preset.id)}
                  className={cn(
                    'shrink-0 rounded-full px-3 py-1.5 text-ui transition-colors',
                    active ? 'bg-ink font-semibold text-on-ink' : 'bg-surface text-ink hover:bg-well',
                  )}
                >
                  {preset.label}
                </button>
              )
            })}
          </div>
        ) : null}

        {axis === 'pose' ? (
          <Input
            aria-label="姿势描述"
            placeholder="一句话描述姿势，回车加入"
            value={poseDraft}
            onChange={(event) => setPoseDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                addTextPose(poseDraft)
                setPoseDraft('')
              }
            }}
            className="w-44 shrink-0"
          />
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {axis === 'portrait' ? (
          <Button tone="ghost" size="xs" onClick={randomPortrait} title="用文字随机生成一位人物外观">
            <Dices className="size-3.5" strokeWidth={1.6} />
            随机捏人
          </Button>
        ) : null}
        {axis === 'portrait' || axis === 'outfit' ? (
          <Button tone="ghost" size="xs" disabled={uploading} onClick={() => void uploadLocal()}>
            <Upload className="size-3.5" strokeWidth={1.6} />
            上传
          </Button>
        ) : null}
        <Button size="xs" onClick={() => setDrawer(true, axis)} aria-label={`选${label}`}>
          <Plus className="size-3.5" strokeWidth={1.6} />选{label}
        </Button>
      </div>
    </section>
  )
}

function Thumb({ entry, icon }: { entry: StripEntry; icon: ReactNode }): React.JSX.Element {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [entry.thumb])
  return (
    <div className="relative flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-md bg-well text-ink-2">
      {entry.thumb && !failed ? (
        <CloverPicture src={entry.thumb} alt="" loading="lazy" onError={() => setFailed(true)} className="size-full object-cover" />
      ) : (
        icon
      )}
    </div>
  )
}

function iconFor(axis: ShootAxisId, entry: StripEntry): React.JSX.Element {
  if (entry.kind === 'style-ref') return <ImageIcon className="size-4" strokeWidth={1.6} />
  if (axis === 'style' || entry.kind === 'style') return <Sparkles className="size-4" strokeWidth={1.6} />
  if (axis === 'pose' && entry.kind === 'pose-text') return <PersonStanding className="size-4" strokeWidth={1.6} />
  return <ImageIcon className="size-4" strokeWidth={1.6} />
}

function presetLabel(id: string): string {
  return SHOOT_STYLE_PRESETS.find((preset) => preset.id === id)?.label ?? id
}

function quickPreset(label: string) {
  return SHOOT_STYLE_PRESETS.find((preset) => preset.label === label)
}
