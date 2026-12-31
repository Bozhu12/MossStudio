import { DEFAULT_CONCURRENCY, MAX_ATTEMPTS, retryDelay } from '../batchPolicy'
import { generationErrorText } from '../generationError'
import type { JobRecord } from '../types'
import { expandRecipe, type ExpandRecipeOptions } from './expand'
import { newShootId, type ShootBatch, type ShootRecipe, type ShootTask, type ShootTaskState } from './model'

/**
 * Batch state machine of 快速出片. Pure: the renderer drives it from timers,
 * `event:job` and sliding-window refills, and persists the result through
 * `shoot:save`; main never mutates batch state. Retries reuse `batchPolicy`
 * (15 s x attempt, MAX_ATTEMPTS attempts); every submit draws a fresh seed in
 * the caller's request builder so a retry is a new picture.
 */

export { DEFAULT_CONCURRENCY, MAX_ATTEMPTS, retryDelay }
export { RETRY_BACKOFF_MS } from '../batchPolicy'

/** Sliding window allows concurrency + 2 tasks in the engine at once, never more than 6. */
export const MAX_IN_FLIGHT = 6
export const WINDOW_EXTRA = 2

const ACTIVE_STATES: ReadonlySet<ShootTaskState> = new Set(['queued', 'waiting', 'sending', 'running'])
const IN_FLIGHT_STATES: ReadonlySet<ShootTaskState> = new Set(['sending', 'running'])

export type ShootJobLike = Pick<JobRecord, 'id' | 'state' | 'outputs' | 'error'> & Partial<Pick<JobRecord, 'progress'>>

export type ShootProgress = Record<ShootTaskState, number> & { total: number }

export interface StartBatchOptions extends ExpandRecipeOptions {
  id?: string
  title?: string
  now?: number | Date
}

export function inFlightLimit(concurrency = DEFAULT_CONCURRENCY): number {
  return Math.min(MAX_IN_FLIGHT, Math.max(1, Math.floor(concurrency)) + WINDOW_EXTRA)
}

/** Fresh 31-bit seed for each submit attempt (seeds are never frozen into `task.request`). */
export function randomSeed(random: () => number = Math.random): number {
  return Math.floor(random() * 2 ** 31)
}

function iso(now: number | Date): string {
  return (now instanceof Date ? now : new Date(now)).toISOString()
}

export function startBatch(recipe: ShootRecipe, options: StartBatchOptions = {}): ShootBatch {
  const id = options.id ?? options.batchId ?? newShootId('batch')
  const createdAt = iso(options.now ?? Date.now())
  const expanded = expandRecipe(recipe, { ...options, batchId: id })
  const firstName = recipe.portraits[0]?.name || '人像'
  return {
    schemaVersion: 1,
    id,
    projectId: recipe.projectId,
    title: options.title?.trim() || `出片 · ${firstName} 等 ${expanded.tasks.length} 张`,
    createdAt,
    updatedAt: createdAt,
    recipe: structuredClone(recipe),
    tasks: expanded.tasks,
    state: expanded.tasks.length ? 'active' : 'finished',
  }
}

function syncState(batch: ShootBatch): ShootBatch {
  const hasActive = batch.tasks.some((task) => ACTIVE_STATES.has(task.state))
  const next = hasActive ? (batch.state === 'finished' ? 'active' : batch.state) : 'finished'
  return next === batch.state ? batch : { ...batch, state: next }
}

export function updateTask(batch: ShootBatch, taskId: string, change: (task: ShootTask) => ShootTask): ShootBatch {
  let touched = false
  const tasks = batch.tasks.map((task) => {
    if (task.id !== taskId) return task
    const next = change(task)
    if (next !== task) touched = true
    return next
  })
  return touched ? syncState({ ...batch, tasks }) : batch
}

const waitingDue = (task: ShootTask, now: number): boolean =>
  task.state === 'waiting' && Boolean(task.retryAt) && Date.parse(task.retryAt!) <= now

/**
 * Tasks to submit now, in snapshot order (portrait first). `limit` is
 * `shootConcurrency`; in-flight (`sending` + `running`) never exceeds
 * `min(6, limit + 2)`, and retries wait until their `retryAt`.
 */
export function nextToSubmit(batch: Pick<ShootBatch, 'tasks' | 'state'>, limit = DEFAULT_CONCURRENCY, now = Date.now()): ShootTask[] {
  if (batch.state !== 'active') return []
  const inFlight = batch.tasks.filter((task) => IN_FLIGHT_STATES.has(task.state)).length
  const slots = Math.max(0, inFlightLimit(limit) - inFlight)
  if (!slots) return []
  return batch.tasks
    .filter((task) => task.state === 'queued' || waitingDue(task, now))
    .sort((a, b) => a.index - b.index)
    .slice(0, slots)
}

/** When the next waiting retry is due (ms since epoch), or null when none waits. */
export function nextRetryAt(batch: Pick<ShootBatch, 'tasks'>, now = Date.now()): number | null {
  const due = batch.tasks
    .filter((task) => task.state === 'waiting' && task.retryAt && Date.parse(task.retryAt) > now)
    .map((task) => Date.parse(task.retryAt!))
  return due.length ? Math.min(...due) : null
}

/** Moves due `waiting` retries back to `queued` (used when the retry timer fires). */
export function promoteRetries(batch: ShootBatch, now = Date.now()): ShootBatch {
  let touched = false
  const tasks = batch.tasks.map((task) => {
    if (!waitingDue(task, now)) return task
    touched = true
    return { ...task, state: 'queued' as const, retryAt: undefined }
  })
  return touched ? syncState({ ...batch, tasks }) : batch
}

/** Marks a task as being POSTed to the engine (no `jobId` yet, still counts in the in-flight window). */
export function markSending(task: ShootTask): ShootTask {
  if (task.state !== 'queued' && task.state !== 'waiting') return task
  return { ...task, state: 'sending', retryAt: undefined }
}

export function markSubmitted(task: ShootTask, jobId: string, now: number | Date = Date.now()): ShootTask {
  if (task.state === 'cancelled' || task.state === 'done') return task
  return { ...task, state: 'running', jobId, retryAt: undefined, startedAt: iso(now) }
}

function failedTask(task: ShootTask, message: string, now: number): ShootTask {
  const attempts = task.attempts + 1
  const rest: ShootTask = { ...task, jobId: undefined, attempts, error: message, progress: undefined }
  // Retrying keeps the task alive in `waiting`; the next submit draws a new seed.
  if (attempts < MAX_ATTEMPTS) {
    return { ...rest, state: 'waiting', retryAt: new Date(now + retryDelay(attempts)).toISOString() }
  }
  return { ...rest, state: 'failed', retryAt: undefined }
}

/** Sending the job failed before the engine accepted it (no model, engine starting…). */
export function markSubmitFailed(task: ShootTask, message: string, retry = true, now = Date.now()): ShootTask {
  if (task.state === 'cancelled') return task
  if (!retry) return { ...task, jobId: undefined, state: 'failed', error: message, retryAt: undefined }
  return failedTask(task, message, now)
}

/** Applies a job record to its task; records of other jobs or unchanged states return `task` itself. */
export function applyJob(task: ShootTask, job: ShootJobLike, now = Date.now()): ShootTask {
  if (!task.jobId || task.jobId !== job.id) return task
  if (job.state === 'succeeded') {
    const outputs = job.outputs ?? []
    if (!outputs.length) return failedTask(task, '生成完成了，但没有拿到图片', now)
    return {
      ...task,
      state: 'done',
      // Keep earlier pictures of this task: a retry never overwrites an old result.
      outputs: [...(task.outputs ?? []), ...outputs].slice(-32),
      jobId: undefined,
      attempts: 0,
      error: undefined,
      retryAt: undefined,
      progress: 100,
      finishedAt: iso(now),
    }
  }
  if (job.state === 'failed') return failedTask(task, job.error ? generationErrorText(job.error) : '生成失败了', now)
  if (job.state === 'canceled') return { ...task, jobId: undefined, state: 'cancelled', retryAt: undefined, progress: undefined }
  if (task.state === 'cancelled') return task
  return task.state === 'running' && task.progress === job.progress?.percent
    ? task
    : { ...task, state: 'running', ...(job.progress ? { progress: job.progress.percent } : {}) }
}

export function applyJobToBatch(batch: ShootBatch, job: ShootJobLike, now = Date.now()): ShootBatch {
  if (!batch.tasks.some((task) => task.jobId === job.id)) return batch
  return updateTasksMatching(
    batch,
    (task) => task.jobId === job.id,
    (task) => applyJob(task, job, now),
  )
}

function updateTasksMatching(batch: ShootBatch, match: (task: ShootTask) => boolean, change: (task: ShootTask) => ShootTask): ShootBatch {
  let touched = false
  const tasks = batch.tasks.map((task) => {
    if (!match(task)) return task
    const next = change(task)
    if (next !== task) touched = true
    return next
  })
  return touched ? syncState({ ...batch, tasks }) : batch
}

/** 暂停: stop submitting new tasks; jobs already with the engine finish naturally. */
export function pause(batch: ShootBatch): ShootBatch {
  return batch.state === 'active' ? { ...batch, state: 'paused' } : batch
}

export function resume(batch: ShootBatch): ShootBatch {
  return batch.state === 'paused' ? { ...batch, state: 'active' } : batch
}

/** Active engine jobs the caller must pass to `jobs:cancel` after `cancelAll`. */
export function runningJobIds(batch: ShootBatch): string[] {
  return batch.tasks.flatMap((task) => (task.jobId && (task.state === 'running' || task.state === 'sending') ? [task.jobId] : []))
}

/** 全部取消: queued and waiting become cancelled at once; running jobs finish cancelling via `jobs:cancel`. */
export function cancelAll(batch: ShootBatch): ShootBatch {
  const next = updateTasksMatching(
    batch,
    (task) => task.state === 'queued' || task.state === 'waiting',
    (task) => ({ ...task, state: 'cancelled', retryAt: undefined }),
  )
  return next.state === 'finished' || runningJobIds(next).length ? next : syncState(next)
}

/** 失败重试: puts one failed/cancelled task back in `queued` with fresh attempts and keeps old outputs. */
export function retry(task: ShootTask): ShootTask {
  if (task.state !== 'failed' && task.state !== 'cancelled' && task.state !== 'done') return task
  return {
    ...task,
    state: 'queued',
    attempts: 0,
    error: undefined,
    retryAt: undefined,
    jobId: undefined,
    progress: undefined,
    startedAt: undefined,
    finishedAt: undefined,
  }
}

export function retryTask(batch: ShootBatch, taskId: string): ShootBatch {
  return updateTask(batch, taskId, retry)
}

export function retryFailed(batch: ShootBatch): ShootBatch {
  return updateTasksMatching(batch, (task) => task.state === 'failed', retry)
}

/**
 * Restores batch tasks from the engine's job list after restart or a missed
 * event. With `complete` (the full job list was read), `running`/`sending` tasks
 * with no matching job record are treated as a failed run (same as 漫画).
 */
export function reconcile(batch: ShootBatch, jobs: readonly ShootJobLike[], complete = false, now = Date.now()): ShootBatch {
  const byId = new Map(jobs.map((job) => [job.id, job]))
  let touched = false
  const tasks = batch.tasks.map((task) => {
    const job = task.jobId ? byId.get(task.jobId) : undefined
    if (job) {
      const next = applyJob(task, job, now)
      if (next !== task) touched = true
      return next
    }
    if (complete && (task.state === 'running' || task.state === 'sending')) {
      touched = true
      return failedTask(task, '找不到这次生成的记录', now)
    }
    if (waitingDue(task, now)) {
      touched = true
      return { ...task, state: 'queued' as const, retryAt: undefined }
    }
    return task
  })
  return touched ? syncState({ ...batch, tasks }) : batch
}

export function progress(batch: Pick<ShootBatch, 'tasks'>): ShootProgress {
  const counts: ShootProgress = { queued: 0, sending: 0, running: 0, waiting: 0, done: 0, failed: 0, cancelled: 0, total: 0 }
  for (const task of batch.tasks) {
    counts[task.state] += 1
    counts.total += 1
  }
  return counts
}

/**
 * Rolling ETA in ms: mean duration of the last 5 timed completions x remaining
 * tasks / concurrency. Returns null when fewer than 5 timed completions exist,
 * which the UI shows as 「—」.
 */
export function estimateRemaining(batch: Pick<ShootBatch, 'tasks'>, concurrency = DEFAULT_CONCURRENCY): number | null {
  const durations = batch.tasks
    .filter((task) => task.state === 'done' && task.startedAt && task.finishedAt)
    .map((task) => ({ ended: Date.parse(task.finishedAt!), ms: Date.parse(task.finishedAt!) - Date.parse(task.startedAt!) }))
    .filter((item) => Number.isFinite(item.ended) && item.ms > 0)
    .sort((a, b) => b.ended - a.ended)
    .slice(0, 5)
  if (durations.length < 5) return null
  const mean = durations.reduce((sum, item) => sum + item.ms, 0) / durations.length
  const remaining = batch.tasks.filter((task) => ACTIVE_STATES.has(task.state)).length
  return Math.round((mean * remaining) / Math.max(1, concurrency))
}
