import { Shuffle, Sparkles } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { DEFAULT_CONCURRENCY } from '@shared/batchPolicy'
import { DRAFT_PARAMS, estimateRemaining, expandRecipe, FULL_PARAMS, SHOOT_COPIES, type ShootCopies } from '@shared/shoot'
import type { EngineFeatures } from '@shared/types'
import { dimensions, eta, strength } from '../../lib/format'
import { useApp } from '../../store'
import { Advanced, Button, Field, Segmented, Select, Switch, Tag, Textarea, useToast } from '../../components/ui'
import { Notice } from '../../components/common/Notice'
import { SliderField } from '../studio/InputControls'
import { DRAFT_SIZE, FULL_SIZE, LARGE_SIZE, combinationTotal, useShootStore } from './shootStore'
import { editAdapterFor } from './submit'
import { RecipeDetails } from './RecipeDetails'
import type { ShootQueueRunner } from './useShootQueue'

const SIZE_OPTIONS = [DRAFT_SIZE, FULL_SIZE, LARGE_SIZE]

/** Combination count / draft / concurrency / ETA / advanced parameters / start button row. */
export function ComboBar({ runner }: { runner: ShootQueueRunner }): React.JSX.Element {
  const recipe = useShootStore((state) => state.recipe)
  const fetchingCount = useShootStore((state) => state.fetchingKeys.length)
  const updateRecipe = useShootStore((state) => state.updateRecipe)
  const settings = useApp((state) => state.settings)
  const catalog = useApp((state) => state.catalog)
  const saveSettings = useApp((state) => state.saveSettings)
  const batches = useShootStore((state) => state.batches)
  const selectedBatchId = useShootStore((state) => state.selectedBatchId)
  const toast = useToast()

  const [features, setFeatures] = useState<EngineFeatures | null>(null)
  const [starting, setStarting] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)

  useEffect(() => {
    let alive = true
    void runner.features().then((value) => {
      if (alive) setFeatures(value)
    })
    return () => {
      alive = false
    }
  }, [runner])

  const concurrency = settings?.shootConcurrency ?? DEFAULT_CONCURRENCY
  const total = combinationTotal(recipe)
  const expanded = useMemo(() => expandRecipe(recipe, { features, editAdapter: editAdapterFor(catalog) }), [recipe, features, catalog])
  const selectedBatch = batches.find((batch) => batch.id === selectedBatchId) ?? batches[0]
  const remainingMs = selectedBatch ? estimateRemaining(selectedBatch, concurrency) : null
  const etaText = remainingMs !== null ? eta(remainingMs) : '—'
  const blockedByDownload = fetchingCount > 0
  const disabled = total === 0 || expanded.problems.length > 0 || blockedByDownload || starting

  async function start(): Promise<void> {
    if (disabled) return
    setStarting(true)
    try {
      const result = await runner.startNewBatch()
      if (!result.ok && result.message) toast.push(result.message, 'error')
    } catch (error) {
      toast.push(error instanceof Error ? error.message : '没能开始出片，请再试一次', 'error')
    } finally {
      setStarting(false)
    }
  }

  async function randomStart(): Promise<void> {
    if (starting || blockedByDownload) return
    setStarting(true)
    try {
      const result = await runner.startRandomGroup()
      if (!result.ok && result.message) toast.push(result.message, 'error')
    } catch (error) {
      toast.push(error instanceof Error ? error.message : '随机出片失败，请再试一次', 'error')
    } finally {
      setStarting(false)
    }
  }

  const sizeValue = `${recipe.size.width}x${recipe.size.height}`

  return (
    <div className="flex flex-col gap-2 rounded-xl bg-panel">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 pt-3 pb-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex items-baseline gap-2" data-testid="combo-summary">
            <span className="text-control font-semibold text-ink" data-combo-total>
              共 {total} 张
            </span>
            <span className="text-caption text-ink-2">
              {recipe.portraits.length}×{recipe.outfits.length || 1}×{recipe.poses.length || 1}×{new Set(recipe.styleIds).size} · 每组{' '}
              {recipe.copies} 张
            </span>
          </div>

          <label
            className="flex items-center gap-2 text-ui text-ink-2"
            title="草稿模式用 8 步 / CFG 1 快速铺开组合，成图偏草稿感；默认用 20 步 / CFG 3 标准参数，切换不会改动已选尺寸"
          >
            <Switch checked={recipe.draft} aria-label="草稿模式" onCheckedChange={(draft) => updateRecipe({ draft })} />
            草稿模式
          </label>

          <div className="flex items-center gap-1.5 text-ui text-ink-2">
            <span>同时画</span>
            <Select
              aria-label="同时画几张"
              className="w-16"
              value={String(concurrency)}
              options={['1', '2', '3', '4'].map((value) => ({ value, label: value }))}
              onValueChange={(value) => {
                void saveSettings({ shootConcurrency: Number(value) }).catch(() => undefined)
              }}
            />
          </div>

          <span className="text-caption text-ink-2">预计剩余：{etaText}</span>
        </div>

        <div className="flex items-center gap-2">
          <Button size="sm" disabled={starting || blockedByDownload} onClick={() => void randomStart()}>
            <Shuffle className="size-3.5" strokeWidth={1.6} />
            随机一组
          </Button>
          <Button tone="primary" size="lg" disabled={disabled} aria-busy={starting || undefined} onClick={() => void start()}>
            <Sparkles className="size-4" strokeWidth={1.6} />
            {starting ? '正在开始…' : `开始出片（${total} 张）`}
          </Button>
        </div>
      </div>

      {expanded.problems.length || blockedByDownload ? (
        <p className="px-4 pb-1 text-caption text-ink-2">
          {blockedByDownload ? '正在下载选中的素材原图，下好后即可开始…' : expanded.problems[0]}
        </p>
      ) : null}

      <Advanced
        dense
        title="高级"
        summary="每组份数、尺寸、参考强度、补充描述"
        open={advancedOpen}
        onOpenChange={setAdvancedOpen}
        className="px-2 pb-2"
      >
        <div className="flex flex-wrap items-start gap-x-6 gap-y-3 px-3.5 pt-1 pb-2">
          <div className="flex flex-col gap-1.5">
            <span className="text-caption font-medium text-ink-2">每组份数</span>
            <Segmented<string>
              label="每组份数"
              value={String(recipe.copies)}
              options={SHOOT_COPIES.map((copies) => ({ value: String(copies), label: `${copies} 张` }))}
              onChange={(value) => updateRecipe({ copies: Number(value) as ShootCopies })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-caption font-medium text-ink-2">出图尺寸</span>
            <Segmented<string>
              label="出图尺寸"
              value={SIZE_OPTIONS.some((size) => `${size.width}x${size.height}` === sizeValue) ? sizeValue : ''}
              options={SIZE_OPTIONS.map((size) => ({
                value: `${size.width}x${size.height}`,
                label: dimensions(size.width, size.height),
              }))}
              onChange={(value) => {
                const [width, height] = value.split('x').map(Number)
                if (width && height) updateRecipe({ size: { width, height } })
              }}
            />
          </div>
          <div className="flex w-56 flex-col gap-1">
            <SliderField
              label="参考强度"
              ariaLabel="人物参考强度"
              value={recipe.portraitStrength ?? 1}
              min={0.5}
              max={1.5}
              step={0.05}
              format={(value) => strength(value, 'weight')}
              onChange={(portraitStrength) => updateRecipe({ portraitStrength })}
            />
            <span className="text-caption text-ink-2">低于 100% 减弱参考图，高于 100% 增强（引擎不支持参考强度调节时按默认画）</span>
          </div>
          <div className="min-w-64 flex-1">
            <Field label="补充描述" hint="写进提示词的风格与画面段，可填光线、场景、镜头要求">
              <Textarea
                rows={2}
                value={recipe.extraPrompt}
                placeholder="例如：午后窗边自然光，浅景深背景"
                onChange={(event) => updateRecipe({ extraPrompt: event.target.value })}
              />
            </Field>
          </div>
        </div>
      </Advanced>

      {expanded.warnings.length ? <Notice tone="info">{expanded.warnings[0]}</Notice> : null}
      <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
        <Tag>
          {recipe.draft
            ? `草稿参数 · ${DRAFT_PARAMS.steps} 步 / CFG ${DRAFT_PARAMS.cfg}`
            : `标准参数 · ${FULL_PARAMS.steps} 步 / CFG ${FULL_PARAMS.cfg}`}
        </Tag>
        <Button size="sm" aria-expanded={detailsOpen} onClick={() => setDetailsOpen((open) => !open)}>
          {detailsOpen ? '收起配方详情' : '配方详情'}
        </Button>
        {recipe.styleReference && recipe.styleIds.includes(recipe.styleReference.styleId) ? (
          <span data-combo-style-reference={recipe.styleReference.imageId}>
            <Tag>风格参考 {recipe.styleReference.imageId}</Tag>
          </span>
        ) : null}
        {recipe.portraits.length === 0 ? <span className="text-caption text-ink-2">先选一张人像，或点「随机捏人」直接开始</span> : null}
      </div>
      {detailsOpen ? <RecipeDetails recipe={recipe} tasks={expanded.tasks} features={features} catalog={catalog} /> : null}
    </div>
  )
}
