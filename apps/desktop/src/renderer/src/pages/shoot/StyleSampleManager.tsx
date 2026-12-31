import { ArrowDown, ArrowUp, Star, Trash2, Upload } from 'lucide-react'
import { useEffect, useState } from 'react'
import { SHOOT_STYLE_PRESETS, stylePresetById } from '@shared/shoot'
import type { ShootStyleSample } from '@shared/types'
import { Button, ConfirmDialog, EmptyState, LoadingRow, Pill, Sheet, cn, useToast } from '../../components/ui'
import { Notice } from '../../components/common/Notice'
import { Select } from '../../components/form'
import { useShootStore } from './shootStore'

/**
 * Admin-only editor for local style sample galleries (`<data root>/shoot/styles/<id>/`).
 * Opened from 设置 › 功能 › 出片 › 画风样片管理, never from the normal style picker.
 * Mutations write `manifest.json` through main and apply the returned list to
 * `shootStore.styleSamples` immediately, so cards see the new cover on next render.
 */
export function StyleSampleManager({
  open,
  onClose,
  initialStyleId,
}: {
  open: boolean
  onClose: () => void
  initialStyleId?: string
}): React.JSX.Element {
  const toast = useToast()
  const [styleId, setStyleId] = useState(initialStyleId ?? SHOOT_STYLE_PRESETS[0]!.id)
  const [busy, setBusy] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<ShootStyleSample | null>(null)

  const samples = useShootStore((state) => state.styleSamples[styleId])
  const loading = useShootStore((state) => Boolean(state.styleSamplesLoading[styleId]))
  const loaded = useShootStore((state) => Boolean(state.styleSamplesLoaded[styleId]))
  const loadStyleSamples = useShootStore((state) => state.loadStyleSamples)
  const uploadStyleSamples = useShootStore((state) => state.uploadStyleSamples)
  const deleteStyleSample = useShootStore((state) => state.deleteStyleSample)
  const setStyleSampleCover = useShootStore((state) => state.setStyleSampleCover)
  const moveStyleSample = useShootStore((state) => state.moveStyleSample)

  useEffect(() => {
    if (open && initialStyleId) setStyleId(initialStyleId)
  }, [open, initialStyleId])

  useEffect(() => {
    if (open) void loadStyleSamples(styleId, true)
  }, [open, styleId, loadStyleSamples])

  const items = samples ?? []
  const preset = stylePresetById(styleId)

  async function runAction(action: () => Promise<unknown>, successMessage?: string): Promise<void> {
    if (busy) return
    setBusy(true)
    try {
      await action()
      if (successMessage) toast.push(successMessage, 'success')
    } catch (error) {
      toast.push(error instanceof Error ? error.message : '样片操作失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  function upload(replaceImageId?: string): Promise<unknown> {
    // Omitting paths lets main open the native image picker dialog.
    return uploadStyleSamples(styleId, [], replaceImageId).then((list) => {
      if (replaceImageId) toast.push('已替换样片', 'success')
      else toast.push(`样片已更新（共 ${list.images.length} 张）`, 'success')
    })
  }

  return (
    <>
      <Sheet
        open={open}
        onClose={onClose}
        title="画风样片管理"
        description="本地管理员自用：上传、替换、删除、排序和设置封面。图片保存在本机数据目录，不随安装包分发。"
        width="max-w-[780px]"
        footer={
          <Button tone="ghost" size="md" onClick={onClose}>
            完成
          </Button>
        }
      >
        <div className="flex flex-col gap-4" data-style-manager={styleId}>
          <Notice tone="info">
            样片存放在数据根目录下的 shoot/styles/&lt;画风标识&gt;/（manifest.json 与
            images/）。列表第一张就是封面缩略图；点「设为封面」会把该样片移到最前。
          </Notice>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Select
                aria-label="选择要管理的画风"
                value={styleId}
                options={SHOOT_STYLE_PRESETS.map((item) => ({ value: item.id, label: `${item.label}（${item.id}）` }))}
                onValueChange={setStyleId}
                className="w-64"
              />
              <span className="text-caption text-ink-2">共 {items.length} 张</span>
            </div>
            <Button tone="primary" size="sm" disabled={busy} data-style-upload onClick={() => void runAction(() => upload())}>
              <Upload className="size-3.5" strokeWidth={1.6} />
              {busy ? '正在处理…' : '上传样片'}
            </Button>
          </div>

          {loading && !loaded ? <LoadingRow label="正在读取画风样片…" /> : null}

          {!items.length && (!loading || loaded) ? (
            <div className="rounded-lg bg-panel" data-style-manager-empty>
              <EmptyState
                size="section"
                title="这个画风还没有本地样片"
                description={`点上方「上传样片」从电脑选择 PNG、JPEG 或 WebP 图片（单张不超过 80 MB），上传后会立刻显示在「${preset?.label ?? styleId}」卡片上。`}
              />
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" data-style-manager-grid>
            {items.map((sample, index) => (
              <div key={sample.id} data-style-manager-item={sample.id} className="flex flex-col gap-2 rounded-lg bg-panel p-2.5">
                <div className="relative aspect-[4/3] w-full overflow-hidden rounded-md bg-well">
                  {sample.url ? (
                    <img
                      src={sample.url}
                      crossOrigin="anonymous"
                      alt={`${preset?.label ?? styleId} 样片 ${sample.id}`}
                      loading="lazy"
                      className="size-full object-cover"
                    />
                  ) : null}
                  {index === 0 ? (
                    <span className="absolute left-1.5 top-1.5">
                      <Pill tone="accent">封面</Pill>
                    </span>
                  ) : null}
                </div>

                <div className="flex items-center justify-between gap-2 text-caption">
                  <span className="truncate font-medium text-ink">{sample.id}</span>
                  <span className="shrink-0 text-ink-2">{sample.source === 'generated' ? '本机生成' : '本地上传'}</span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="xs"
                    disabled={busy || index === 0}
                    onClick={() => void runAction(() => moveStyleSample(styleId, sample.id, 'up'))}
                  >
                    <ArrowUp className="size-3.5" strokeWidth={1.6} />
                    上移
                  </Button>
                  <Button
                    size="xs"
                    disabled={busy || index === items.length - 1}
                    onClick={() => void runAction(() => moveStyleSample(styleId, sample.id, 'down'))}
                  >
                    <ArrowDown className="size-3.5" strokeWidth={1.6} />
                    下移
                  </Button>
                  <Button
                    size="xs"
                    tone={index === 0 ? 'ghost' : 'secondary'}
                    disabled={busy || index === 0}
                    onClick={() => void runAction(() => setStyleSampleCover(styleId, sample.id), '已设为封面，第一张将作为卡片缩略图')}
                    className={cn(index === 0 && 'opacity-60')}
                  >
                    <Star className="size-3.5" strokeWidth={1.6} />
                    设为封面
                  </Button>
                  <Button size="xs" tone="ghost" disabled={busy} onClick={() => void runAction(() => upload(sample.id))}>
                    替换
                  </Button>
                  <Button size="xs" tone="ghost-danger" disabled={busy} onClick={() => setPendingDelete(sample)}>
                    <Trash2 className="size-3.5" strokeWidth={1.6} />
                    删除
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </Sheet>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        onClose={() => setPendingDelete(null)}
        title={`删除样片 ${pendingDelete?.id ?? ''}？`}
        description={`会从本机数据目录永久删除这张图片文件和清单记录，不可撤销。${
          pendingDelete && items[0]?.id === pendingDelete.id && items.length > 1 ? '当前封面被删除后，下一张会自动成为封面。' : ''
        }`}
        confirmLabel="删除"
        onConfirm={() => {
          const target = pendingDelete
          setPendingDelete(null)
          if (target) void runAction(() => deleteStyleSample(styleId, target.id), '已删除样片')
        }}
      />
    </>
  )
}
