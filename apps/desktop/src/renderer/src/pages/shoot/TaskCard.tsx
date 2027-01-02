import { Heart, Image as ImageIcon, Maximize2, Send } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { ShootBatch, ShootTask, ShootTaskState } from '@shared/shoot'
import { CloverImage } from '../../components/common/CloverImage'
import { openImagePreview } from '../../components/common/ImageLightbox'
import { Button, IconButton, Pill, ProgressBar, Tag, useToast } from '../../components/ui'
import { useApp } from '../../store'
import { useShootStore } from './shootStore'
import { retryCountdownSeconds } from './logic'
import type { ShootQueueRunner } from './useShootQueue'

type PillTone = 'neutral' | 'accent' | 'accent-strong' | 'ok' | 'warn' | 'danger'

const STATE_TONE: Record<ShootTaskState, PillTone> = {
  queued: 'neutral',
  sending: 'accent',
  running: 'accent',
  waiting: 'warn',
  done: 'ok',
  failed: 'danger',
  cancelled: 'neutral',
}

function statusLabel(task: ShootTask, nowMs: number): string {
  switch (task.state) {
    case 'queued':
      return '排队中'
    case 'sending':
    case 'running':
      return '正在画'
    case 'waiting':
      return `${retryCountdownSeconds(task, nowMs)} 秒后重试`
    case 'done':
      return '完成'
    case 'failed':
      return '失败'
    case 'cancelled':
      return '已取消'
  }
}

/** One grid card that moves from queued/running state to the generated picture and result actions. */
export function TaskCard({
  batch,
  task,
  gallery,
  runner,
}: {
  batch: ShootBatch
  task: ShootTask
  gallery: Array<{ path: string; title?: string }>
  runner: ShootQueueRunner
}): React.JSX.Element {
  // Read Date.now() during render so entering `waiting` never paints with a mount-time `nowMs`;
  // the interval only asks React to re-render once a second while a countdown is showing.
  const [, bumpClock] = useState(0)
  const toggleKept = useShootStore((state) => state.toggleKept)
  const toast = useToast()
  const navigate = useNavigate()

  useEffect(() => {
    if (task.state !== 'waiting') return
    const timer = setInterval(() => bumpClock((value) => value + 1), 1000)
    return () => clearInterval(timer)
  }, [task.state])
  const nowMs = Date.now()

  const output = task.outputs?.length ? task.outputs[task.outputs.length - 1]! : undefined
  const portraitName = task.combo.portrait.name || '人像'
  const outfitName = task.combo.outfit?.name ?? '自由穿搭'
  const summary = `${portraitName} × ${outfitName} · ${task.combo.style.label}`
  const styleReference = task.combo.styleReference
  const label = statusLabel(task, nowMs)
  const creditsText = task.credits.length
    ? `素材来源：${[...new Set(task.credits.map((credit) => `${credit.source}（${credit.license}）`))].join('、')}`
    : '本地或文字素材'

  function sendToBoard(): void {
    if (!output) return
    useApp.getState().requestStudioReuse({
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      sourcePath: output.path,
      prompt: task.request.prompt,
      negativePrompt: task.request.negative,
      width: task.request.width,
      height: task.request.height,
      steps: task.request.steps,
      cfg: task.request.cfg,
      projectId: batch.projectId,
      useAs: 'start',
    })
    toast.push('已发送到创作页，作为新画面的起始图', 'success')
    void navigate('/studio')
  }

  return (
    <article
      data-shoot-task={task.id}
      data-task-state={task.state}
      data-job-id={task.jobId ?? ''}
      data-task-style-reference={styleReference?.imageId ?? ''}
      className="flex flex-col overflow-hidden rounded-xl bg-panel"
    >
      <div className="relative aspect-square w-full bg-well">
        {output ? (
          <CloverImage path={output.path} alt={summary} loading="lazy" className="size-full object-cover" />
        ) : (
          <div className="flex size-full items-center justify-center text-ink-3">
            <ImageIcon className="size-8" strokeWidth={1.6} />
          </div>
        )}
        {task.kept ? (
          <span
            className="absolute left-2 top-2 flex size-6 items-center justify-center rounded-full bg-ok-soft text-ok"
            title="已标记保留"
          >
            <Heart className="size-3.5" strokeWidth={2} />
          </span>
        ) : null}
        {task.state === 'running' || task.state === 'sending' ? (
          <div className="absolute inset-x-2 bottom-2">
            <ProgressBar value={task.progress ?? null} label={`${summary} 生成进度`} />
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-2 p-3">
        <p className="truncate text-caption font-medium text-ink" title={task.request.prompt}>
          {summary}
        </p>
        <div className="flex flex-wrap gap-1">
          <Tag className="max-w-full truncate">{portraitName}</Tag>
          <Tag className="max-w-full truncate">{outfitName}</Tag>
          <Tag className="max-w-full truncate">{task.combo.style.label}</Tag>
          {styleReference ? <Tag className="max-w-full truncate">风格参考 {styleReference.imageId}</Tag> : null}
        </div>
        <div className="flex items-center justify-between gap-2">
          <Pill tone={STATE_TONE[task.state]}>{label}</Pill>
          {task.state === 'running' && task.progress !== undefined ? (
            <span className="tabular text-caption text-ink-2">{Math.round(task.progress)}%</span>
          ) : null}
        </div>
        {task.error && (task.state === 'failed' || task.state === 'waiting') ? (
          <p className="line-clamp-2 text-caption text-ink-2" title={task.error}>
            {task.error}
          </p>
        ) : null}
        <p className="truncate text-micro text-ink-2" title={creditsText}>
          {creditsText}
        </p>

        <div className="flex min-h-7 flex-wrap items-center justify-between gap-1">
          {task.state === 'done' || task.state === 'failed' || task.state === 'cancelled' ? (
            <Button size="xs" onClick={() => runner.retryTask(batch.id, task.id)}>
              {task.state === 'done' ? '再来一张' : '重试'}
            </Button>
          ) : (
            <span />
          )}
          {task.state === 'done' && output ? (
            <div className="flex items-center gap-0.5">
              <IconButton
                label="保留这张"
                aria-pressed={Boolean(task.kept)}
                className={`size-7 ${task.kept ? 'text-accent' : ''}`}
                onClick={() => toggleKept(batch.id, task.id)}
              >
                <Heart className={`size-3.5 ${task.kept ? 'fill-current' : ''}`} strokeWidth={1.6} />
              </IconButton>
              <IconButton
                label="看大图"
                className="size-7"
                onClick={() => openImagePreview({ path: output.path, title: summary, gallery })}
              >
                <Maximize2 className="size-3.5" strokeWidth={1.6} />
              </IconButton>
              <IconButton label="发送到画板" className="size-7" onClick={sendToBoard}>
                <Send className="size-3.5" strokeWidth={1.6} />
              </IconButton>
            </div>
          ) : null}
        </div>
      </div>
    </article>
  )
}
