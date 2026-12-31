import { describe, expect, it } from 'vitest'
import { DEFAULT_CONCURRENCY, MAX_ATTEMPTS, RETRY_BACKOFF_MS, retryDelay } from '@shared/batchPolicy'
import {
  DRAFT_PARAMS,
  FULL_PARAMS,
  MAX_IN_FLIGHT,
  applyJob,
  applyJobToBatch,
  cancelAll,
  estimateRemaining,
  expandRecipe,
  inFlightLimit,
  markSending,
  markSubmitFailed,
  markSubmitted,
  nextRetryAt,
  nextToSubmit,
  pause,
  progress,
  promoteRetries,
  randomSeed,
  reconcile,
  resume,
  retry,
  retryFailed,
  retryTask,
  runningJobIds,
  shootBatchSchema,
  shootRecipeSchema,
  shootTaskSchema,
  startBatch,
  updateTask,
} from '@shared/shoot'
import type { ShootBatch, ShootTask } from '@shared/shoot'
import { asset, makeRecipe } from './helpers'

const T0 = 1_800_000_000_000

function batchOf(count = 8): ShootBatch {
  return startBatch(makeRecipe({ portraits: [asset('p1')], outfits: Array.from({ length: count }, (_, i) => asset(`o${i}`)) }), {
    batchId: 'b1',
    now: T0,
  })
}

function output(seed = 1) {
  return { path: `/outputs/${seed}.png`, width: 1024, height: 1024, seed }
}

describe('batchPolicy contract shared with 漫画', () => {
  it('uses MAX_ATTEMPTS=3, RETRY_BACKOFF_MS=15000, retryDelay(n)=15000*n and default concurrency 2', () => {
    expect(MAX_ATTEMPTS).toBe(3)
    expect(RETRY_BACKOFF_MS).toBe(15_000)
    expect(retryDelay(1)).toBe(15_000)
    expect(retryDelay(2)).toBe(30_000)
    expect(DEFAULT_CONCURRENCY).toBe(2)
  })
})

describe('nextToSubmit sliding window', () => {
  it('sends up to concurrency + 2 tasks at once and caps in-flight (sending + running) at min(6, limit + 2)', () => {
    expect(inFlightLimit(1)).toBe(3)
    expect(inFlightLimit(2)).toBe(4)
    expect(inFlightLimit(4)).toBe(MAX_IN_FLIGHT)
    expect(MAX_IN_FLIGHT).toBe(6)

    const batch = batchOf(10)
    expect(nextToSubmit(batch, 2, T0)).toHaveLength(4)
    expect(nextToSubmit(batch, 4, T0)).toHaveLength(6)

    let current = batch
    const first = nextToSubmit(current, 2, T0)
    first.forEach((task, index) => {
      current = updateTask(current, task.id, (item) => (index === 0 ? markSending(item) : markSubmitted(item, `job-${index}`, T0)))
    })
    // 4 in flight (1 sending + 3 running) -> window full at limit=2
    expect(nextToSubmit(current, 2, T0)).toEqual([])
    expect(nextToSubmit(current, 3, T0)).toHaveLength(1)
  })

  it('returns nothing when paused or finished, and holds tasks until their retryAt', () => {
    let batch = batchOf(3)
    const first = nextToSubmit(batch, 2, T0)[0]!
    batch = updateTask(batch, first.id, (task) => markSubmitFailed(markSubmitted(task, 'j1', T0), 'busy', true, T0))
    expect(nextToSubmit(batch, 2, T0 - 1)).toHaveLength(2) // only the two never-submitted tasks
    expect(nextToSubmit(batch, 2, T0 + 14_999).map((task) => task.id)).not.toContain(first.id)
    expect(nextToSubmit(batch, 2, T0 + 15_000)[0]?.id).toBe(first.id)
    expect(nextRetryAt(batch, T0)).toBe(T0 + 15_000)

    batch = promoteRetries(batch, T0 + 15_000)
    expect(batch.tasks.find((task) => task.id === first.id)?.state).toBe('queued')

    const paused = pause(batch)
    expect(paused.state).toBe('paused')
    expect(nextToSubmit(paused, 2, T0 + 20_000)).toEqual([])
    expect(nextToSubmit(resume(paused), 2, T0 + 20_000).length).toBeGreaterThan(0)
  })
})

describe('markSubmitted and applyJob', () => {
  it('moves sending -> running with jobId and applies only matching job records', () => {
    const task = markSending(batchOf(1).tasks[0]!)
    expect(task.state).toBe('sending')
    expect(task).toBeTruthy()
    const submitted = markSubmitted(task, 'job-9', T0)
    expect(submitted.state).toBe('running')
    expect(submitted.jobId).toBe('job-9')
    expect(applyJob(submitted, { id: 'other-job', state: 'succeeded', outputs: [output()] })).toBe(submitted)

    const running = applyJob(submitted, {
      id: 'job-9',
      state: 'running',
      outputs: [],
      progress: { stage: 'denoise', current: 1, total: 2, percent: 50 },
    })
    expect(running.state).toBe('running')
    expect(running.progress).toBe(50)

    const done = applyJob(running, { id: 'job-9', state: 'succeeded', outputs: [output(42)] }, T0 + 60_000)
    expect(done.state).toBe('done')
    expect(done.jobId).toBeUndefined()
    expect(done.outputs).toEqual([output(42)])
    expect(done.attempts).toBe(0)
    expect(done.progress).toBe(100)
  })

  it('appends outputs on later runs instead of overwriting old results, and never revives a cancelled task on late submit', () => {
    let task = markSubmitted(batchOf(1).tasks[0]!, 'j1', T0)
    task = applyJob(task, { id: 'j1', state: 'succeeded', outputs: [output(1)] }, T0 + 1000)
    task = retry(task)
    expect(task.state).toBe('queued')
    task = markSubmitted(task, 'j2', T0 + 2000)
    task = applyJob(task, { id: 'j2', state: 'succeeded', outputs: [output(2)] }, T0 + 3000)
    expect(task.outputs?.map((item) => item.seed)).toEqual([1, 2])

    const cancelled = { ...task, state: 'cancelled' as const }
    expect(markSubmitted(cancelled, 'late-job')).toBe(cancelled)
  })

  it('retries failures with 15s then 30s backoff and marks failed after MAX_ATTEMPTS, translating OOM errors', () => {
    let task = markSubmitted(batchOf(1).tasks[0]!, 'j1', T0)
    task = applyJob(task, { id: 'j1', state: 'failed', error: { code: 'E_OOM', message: 'CUDA out of memory' } }, T0)
    expect(task.state).toBe('waiting')
    expect(task.attempts).toBe(1)
    expect(task.error).toBe('显存不够这个尺寸')
    expect(Date.parse(task.retryAt!)).toBe(T0 + 15_000)
    expect(task.jobId).toBeUndefined()

    // Retry submits a new job; seed comes from randomSeed per attempt, not a frozen request seed.
    const seedA = randomSeed(() => 0.1)
    const seedB = randomSeed(() => 0.5)
    expect(seedA).not.toBe(seedB)
    expect(task.request).not.toHaveProperty('seed')

    task = markSubmitted(task, 'j2', T0 + 15_000)
    task = applyJob(task, { id: 'j2', state: 'failed', error: { code: 'E_X', message: 'engine busy' } }, T0 + 15_000)
    expect(task.state).toBe('waiting')
    expect(task.attempts).toBe(2)
    expect(Date.parse(task.retryAt!)).toBe(T0 + 15_000 + 30_000)

    task = markSubmitted(task, 'j3', T0 + 45_000)
    task = applyJob(task, { id: 'j3', state: 'failed', error: { code: 'E_X', message: 'engine busy' } }, T0 + 45_000)
    expect(task.state).toBe('failed')
    expect(task.attempts).toBe(MAX_ATTEMPTS)
    expect(task.retryAt).toBeUndefined()

    expect(markSubmitFailed(task, 'no model', false, T0).state).toBe('failed')
    const submitFail = markSubmitFailed(markSubmitted(batchOf(1).tasks[0]!, 'j9', T0), 'engine starting', true, T0)
    expect(submitFail.state).toBe('waiting')
    expect(Date.parse(submitFail.retryAt!)).toBe(T0 + 15_000)
  })

  it('treats a succeeded job with no outputs as a failed attempt', () => {
    const task = markSubmitted(batchOf(1).tasks[0]!, 'j1', T0)
    const result = applyJob(task, { id: 'j1', state: 'succeeded', outputs: [] }, T0)
    expect(result.state).toBe('waiting')
    expect(result.error).toContain('没有拿到图片')
  })
})

describe('pause, resume, cancelAll and retry', () => {
  it('pause stops new submissions while already running jobs finish naturally, and resume continues', () => {
    let batch = batchOf(4)
    const first = nextToSubmit(batch, 2, T0)[0]!
    batch = updateTask(batch, first.id, (task) => markSubmitted(task, 'j1', T0))
    batch = pause(batch)

    expect(nextToSubmit(batch, 2, T0)).toEqual([])
    const job = { id: 'j1', state: 'succeeded' as const, outputs: [output(9)] }
    batch = applyJobToBatch(batch, job, T0 + 10_000)
    expect(batch.tasks[0]!.state).toBe('done')
    expect(batch.state).toBe('paused')

    batch = resume(batch)
    expect(batch.state).toBe('active')
    expect(nextToSubmit(batch, 2, T0 + 10_000).length).toBeGreaterThan(0)
  })

  it('cancelAll cancels queued and waiting immediately, asks engine to cancel running, and keeps completed results', () => {
    let batch = batchOf(4)
    batch = updateTask(batch, batch.tasks[0]!.id, (task) => ({ ...task, state: 'done', outputs: [output(1)] }))
    batch = updateTask(batch, batch.tasks[1]!.id, (task) => markSubmitted(task, 'job-run', T0))
    batch = updateTask(batch, batch.tasks[2]!.id, (task) => ({ ...task, state: 'waiting', retryAt: new Date(T0 + 15_000).toISOString() }))

    const beforeCancelIds = runningJobIds(batch)
    expect(beforeCancelIds).toEqual(['job-run'])
    batch = cancelAll(batch)

    const states = batch.tasks.map((task) => task.state)
    expect(states).toEqual(['done', 'running', 'cancelled', 'cancelled'])
    expect(nextToSubmit(batch, 2, T0 + 20_000)).toEqual([])
    expect(runningJobIds(batch)).toEqual(['job-run'])

    batch = applyJobToBatch(batch, { id: 'job-run', state: 'canceled', outputs: [] }, T0 + 500)
    expect(batch.tasks[1]!.state).toBe('cancelled')
    expect(batch.state).toBe('finished')
    expect(batch.tasks[0]!.outputs).toEqual([output(1)])
  })

  it('retries a failed task and resets the batch to active when finished', () => {
    let batch = batchOf(1)
    let task = batch.tasks[0]!
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
      task = markSubmitted(task, `j${i}`, T0)
      task = applyJob(task, { id: `j${i}`, state: 'failed', error: { code: 'E', message: 'bad' } }, T0)
    }
    expect(task.state).toBe('failed')
    batch = updateTask(batch, task.id, () => task)
    expect(batch.state).toBe('finished')

    batch = retryTask(batch, task.id)
    expect(batch.state).toBe('active')
    expect(batch.tasks[0]).toMatchObject({ state: 'queued', attempts: 0 })
    expect(batch.tasks[0]!.error).toBeUndefined()

    const failedAgain = { ...task, state: 'failed' as const }
    expect(retryFailed({ ...batch, tasks: [failedAgain], state: 'finished' }).tasks[0]!.state).toBe('queued')
  })
})

describe('reconcile, progress and estimateRemaining', () => {
  it('reconciles from the job list on restart, treating missing running records as failed runs (manga semantics)', () => {
    let batch = batchOf(4)
    batch = updateTask(batch, batch.tasks[0]!.id, (task) => markSubmitted(task, 'exists', T0))
    batch = updateTask(batch, batch.tasks[1]!.id, (task) => markSubmitted(task, 'missing-given-up', T0))
    batch = updateTask(batch, batch.tasks[1]!.id, (task) => ({ ...task, attempts: MAX_ATTEMPTS - 1 }))
    batch = updateTask(batch, batch.tasks[2]!.id, (task) => markSending(task))
    // Simulate mid-POST persistence before restart: sending with no jobId.
    batch = updateTask(batch, batch.tasks[3]!.id, (task) => ({ ...task, state: 'waiting', retryAt: new Date(T0 + 1000).toISOString() }))

    const partial = reconcile(batch, [{ id: 'exists', state: 'running', outputs: [] }], false, T0 + 2000)
    expect(partial.tasks[0]!.state).toBe('running')
    expect(partial.tasks[1]!.state).toBe('running') // partial job list does not fail unseen jobs

    const full = reconcile(batch, [{ id: 'exists', state: 'succeeded', outputs: [output(3)] }], true, T0 + 2000)
    expect(full.tasks[0]!.state).toBe('done')
    expect(full.tasks[1]!.state).toBe('failed')
    expect(full.tasks[1]!.error).toBe('找不到这次生成的记录')
    expect(full.tasks[2]!.state).toBe('waiting') // attempts 1 -> backoff retry for sending task lost on restart
    expect(full.tasks[3]!.state).toBe('queued') // due retry promoted on reconcile

    expect(reconcile(batch, [{ id: 'exists', state: 'running', outputs: [] }], false, T0)).toBe(batch)
    const same = reconcile(partial, [{ id: 'exists', state: 'running', outputs: [] }], false, T0 + 2000)
    expect(same).toBe(partial)
  })

  it('computes progress counts per state', () => {
    const counts = progress(batchOf(3))
    expect(counts).toEqual({ queued: 3, sending: 0, running: 0, waiting: 0, done: 0, failed: 0, cancelled: 0, total: 3 })
  })

  it('estimates remaining ms from the rolling mean of the last 5 completions, or null when fewer than 5', () => {
    let batch = batchOf(7)
    const finishedAtBase = T0 + 10_000
    for (let i = 0; i < 4; i += 1) {
      batch = updateTask(batch, batch.tasks[i]!.id, (task) => ({
        ...task,
        state: 'done',
        startedAt: new Date(finishedAtBase + i * 1000 - 60_000).toISOString(),
        finishedAt: new Date(finishedAtBase + i * 1000).toISOString(),
      }))
    }
    expect(estimateRemaining(batch, 2)).toBeNull()

    batch = updateTask(batch, batch.tasks[4]!.id, (task) => ({
      ...task,
      state: 'done',
      startedAt: new Date(finishedAtBase + 4000 - 120_000).toISOString(),
      finishedAt: new Date(finishedAtBase + 4000).toISOString(),
    }))
    // Durations of last 5: 60s, 60s, 60s, 60s, 120s -> mean 72s; remaining 2 tasks (indices 5 and 6) / concurrency 2 -> 72s.
    expect(estimateRemaining(batch, 2)).toBe(72_000)
    expect(estimateRemaining(batch, 1)).toBe(144_000)
  })

  it('helper functions keep tasks assignable to ShootTask', () => {
    const t: ShootTask = markSending(batchOf(1).tasks[0]!)
    expect(t.state).toBe('sending')
  })

  it('builds frozen task request snapshots with draft/full sampling, credits and stable ids', () => {
    const credit = { source: 'anhao', author: 'a', license: 'CC0 1.0', licenseUrl: 'https://license' }
    const recipe = makeRecipe({
      portraits: [asset('p1', { credit, tags: ['黑发'] })],
      outfits: [asset('o1', { credit })],
      draft: false,
      size: { width: 864, height: 1152 },
      portraitStrength: 0.8,
      extraPrompt: '午后阳光',
    })
    const batch = startBatch(recipe, { batchId: 'batch-x', now: 1_700_000_000_000 })
    expect(batch.id).toBe('batch-x')
    expect(batch.state).toBe('active')
    expect(batch.tasks[0]!.id).toBe('batch-x-0')
    expect(batch.tasks[0]!.index).toBe(0)
    expect(batch.tasks[0]!.state).toBe('queued')
    expect(batch.tasks[0]!.attempts).toBe(0)
    expect(batch.tasks[0]!.request.width).toBe(864)
    expect(batch.tasks[0]!.request.height).toBe(1152)
    expect(batch.tasks[0]!.request.steps).toBe(FULL_PARAMS.steps)
    expect(batch.tasks[0]!.request.cfg).toBe(FULL_PARAMS.cfg)
    expect(batch.tasks[0]!.request.visionReferences.weight).toBe(0.8)
    expect(batch.tasks[0]!.credits).toEqual([credit])

    const draft = expandRecipe(makeRecipe())
    expect(draft.tasks[0]!.request.steps).toBe(DRAFT_PARAMS.steps)
    expect(draft.tasks[0]!.request.cfg).toBe(DRAFT_PARAMS.cfg)

    // The recipe is frozen in the batch; mutating the caller's object later does not rewrite the batch.
    recipe.portraits[0]!.name = 'mutated later'
    expect(batch.recipe.portraits[0]!.name).toBe('素材 p1')
    expect(batch.tasks[0]!.combo.portrait.name).toBe('素材 p1')
    expect(batch.tasks[0]!.request.prompt).toContain('人像')
    expect(shootBatchSchema.safeParse(batch).success).toBe(true)
    expect(shootTaskSchema.safeParse(batch.tasks[0]).success).toBe(true)
    expect(shootRecipeSchema.safeParse(recipe).success).toBe(true)
  })
})
