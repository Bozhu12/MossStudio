import { Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { progress, type ShootBatch, type ShootTask } from '@shared/shoot'
import { Button, ConfirmDialog, EmptyState, FieldLabel, IconButton, cn } from '../../components/ui'
import { assetKeyOf } from './assets'
import { useShootStore } from './shootStore'
import { TaskCard } from './TaskCard'
import type { ShootQueueRunner } from './useShootQueue'

interface PortraitGroup {
  key: string
  label: string
  tasks: ShootTask[]
}

function groupByPortrait(tasks: ShootTask[]): PortraitGroup[] {
  const groups = new Map<string, PortraitGroup>()
  for (const task of tasks) {
    const key = assetKeyOf(task.combo.portrait)
    const existing = groups.get(key)
    if (existing) existing.tasks.push(task)
    else groups.set(key, { key, label: task.combo.portrait.name || '人像', tasks: [task] })
  }
  return [...groups.values()]
}

function batchStateLabel(batch: ShootBatch): string {
  if (batch.state === 'paused') return '已暂停'
  if (batch.state === 'finished') return '已结束'
  return '进行中'
}

/** Queue and result wall in one grid, grouped by portrait so each portrait's matrix finishes first. */
export function QueuePanel({ runner }: { runner: ShootQueueRunner }): React.JSX.Element {
  const batches = useShootStore((state) => state.batches)
  const selectedBatchId = useShootStore((state) => state.selectedBatchId)
  const selectBatch = useShootStore((state) => state.selectBatch)
  const removeBatch = useShootStore((state) => state.removeBatch)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)

  const batch = batches.find((item) => item.id === selectedBatchId) ?? batches[0] ?? null
  const counts = batch ? progress(batch) : null
  const groups = useMemo(() => (batch ? groupByPortrait(batch.tasks) : []), [batch])

  const gallery = useMemo(() => {
    if (!batch) return []
    return batch.tasks.flatMap((task) =>
      (task.outputs ?? []).map((item) => ({ path: item.path, title: `${task.combo.style.label} · ${task.combo.portrait.name}` })),
    )
  }, [batch])

  const hasPending = Boolean(counts && counts.queued + counts.waiting + counts.sending + counts.running > 0)
  const runningCount = counts ? counts.running + counts.sending : 0

  return (
    <section aria-label="出片队列" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3 px-1">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-3">
            <FieldLabel as="h2" className="text-ui font-semibold text-ink-2">
              出片队列
            </FieldLabel>
            {counts ? (
              <span className="text-caption text-ink-2" data-queue-summary>
                进行中 {runningCount} · 排队 {counts.queued} · 重试等待 {counts.waiting} · 完成 {counts.done} · 失败 {counts.failed} ·
                已取消 {counts.cancelled}
              </span>
            ) : null}
          </div>
          {batch?.state === 'paused' ? <p className="text-caption text-ink-2">画完当前的 {runningCount} 张后停下，不再发送新任务</p> : null}
        </div>

        {batch && counts ? (
          <div className="flex flex-wrap items-center gap-2">
            {batches.length > 1
              ? batches.map((item) => (
                  <Button
                    key={item.id}
                    size="xs"
                    tone={item.id === batch.id ? 'secondary' : 'ghost'}
                    title={`${batchStateLabel(item)} · ${item.title}`}
                    onClick={() => selectBatch(item.id)}
                  >
                    {item.title.slice(0, 18)}
                  </Button>
                ))
              : null}
            {counts.failed > 0 ? (
              <Button size="sm" onClick={() => runner.retryFailed(batch.id)}>
                重试失败（{counts.failed}）
              </Button>
            ) : null}
            {batch.state !== 'finished' ? (
              <Button size="sm" onClick={() => (batch.state === 'paused' ? runner.resumeBatch(batch.id) : runner.pauseBatch(batch.id))}>
                {batch.state === 'paused' ? '继续' : '暂停'}
              </Button>
            ) : null}
            {hasPending ? (
              <Button size="sm" tone="ghost-danger" onClick={() => setCancelOpen(true)}>
                全部取消
              </Button>
            ) : null}
            {batch.state === 'finished' ? (
              <IconButton label="删除这批记录" onClick={() => setDeleteOpen(true)}>
                <Trash2 className="size-4" strokeWidth={1.6} />
              </IconButton>
            ) : null}
          </div>
        ) : null}
      </div>

      {!batch || !counts ? (
        <div className="rounded-xl bg-panel">
          <EmptyState
            size="section"
            title="还没有出片批次"
            description="先选一张人像，或点「随机捏人」直接开始"
            action={<span className="text-caption text-ink-2">多选素材 → 看组合数 → 点开始出片</span>}
          />
        </div>
      ) : (
        <div className={cn('flex flex-col gap-4 rounded-xl bg-panel p-3.5', batch.state === 'finished' && 'bg-panel')}>
          {groups.map((group) => {
            const doneCount = group.tasks.filter((task) => task.state === 'done').length
            return (
              <div key={group.key} className="flex flex-col gap-2">
                <div className="flex items-center justify-between px-1">
                  <span className="truncate text-ui font-medium text-ink">{group.label}</span>
                  <span className="text-caption text-ink-2">
                    完成 {doneCount}/{group.tasks.length}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
                  {group.tasks.map((task) => (
                    <TaskCard key={task.id} batch={batch} task={task} gallery={gallery} runner={runner} />
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      )}

      <ConfirmDialog
        open={cancelOpen}
        title="全部取消这批出片？"
        description="排队中的任务会立刻取消，正在画的会通知引擎停止。已经画好的图片会保留。"
        confirmLabel="全部取消"
        onClose={() => setCancelOpen(false)}
        onConfirm={() => {
          setCancelOpen(false)
          if (batch) void runner.cancelBatch(batch.id)
        }}
      />
      <ConfirmDialog
        open={deleteOpen}
        title="删除这批出片记录？"
        description="只删除批次记录，已生成到作品库的图片不会删除。"
        confirmLabel="删除记录"
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => {
          setDeleteOpen(false)
          if (batch) void removeBatch(batch.id).catch(() => undefined)
        }}
      />
    </section>
  )
}
