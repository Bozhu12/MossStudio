import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Events, Ipc } from '@shared/channels'
import { RETRY_BACKOFF_MS } from '@shared/batchPolicy'
import { progress, startBatch, type ShootBatch, type ShootRecipe } from '@shared/shoot'
import { createMockBackend, type MockBackend } from '../../mocks/backend'
import { engineFeaturesFixture, submittedJobFixture } from '../../mocks/backend/fixtures'
import { scenario } from '../../mocks/backend/scenarios'
import { createShootQueueRunner, type ShootQueueRunner } from '@renderer/pages/shoot/useShootQueue'
import { useShootStore } from '@renderer/pages/shoot/shootStore'
import { useApp } from '@renderer/store'

let backend: MockBackend
let runners: ShootQueueRunner[]
let seq = 0
let postedBodies: Array<Record<string, unknown>>

function makeRunner(extra: Partial<Parameters<typeof createShootQueueRunner>[0]> = {}): ShootQueueRunner {
  const runner = createShootQueueRunner({
    fetchFeatures: async () => engineFeaturesFixture(),
    postJob: async (_backend, body) => {
      postedBodies.push(body)
      seq += 1
      const job = submittedJobFixture(body, `job-${seq}`)
      backend.state.jobs = [job, ...backend.state.jobs]
      return job
    },
    ...extra,
  })
  runners.push(runner)
  return runner
}

function baseRecipe(patch: Partial<ShootRecipe> = {}): ShootRecipe {
  return {
    projectId: 'project-shoot',
    portraits: [{ sourceId: 'src', assetId: 'p1', name: '人像', localPath: '/assets/p1.png', rating: 'sfw' }],
    outfits: Array.from({ length: 6 }, (_, i) => ({
      sourceId: 'src',
      assetId: `o${i}`,
      name: `服装${i}`,
      localPath: `/assets/o${i}.png`,
      rating: 'sfw',
    })),
    poses: [],
    styleIds: ['realistic'],
    copies: 1,
    draft: true,
    size: { width: 832, height: 832 },
    extraPrompt: '',
    ...patch,
  }
}

function resetStore(recipePatch: Partial<ShootRecipe> = {}): void {
  useShootStore.setState({
    recipe: baseRecipe(recipePatch),
    projectId: 'project-shoot',
    batches: [],
    selectedBatchId: null,
    batchesLoaded: false,
    fetchingKeys: [],
  })
}

beforeEach(() => {
  vi.useRealTimers()
  backend = createMockBackend('ready')
  backend.install()
  runners = []
  seq = 0
  postedBodies = []
  const settings = { ...scenario('ready').settings, shootConcurrency: 1 }
  useApp.setState({ settings, catalog: backend.state.catalog, jobs: [], ready: true })
  resetStore()
})

afterEach(() => {
  for (const runner of runners) runner.stop()
  vi.useRealTimers()
})

function tasksOf(batchId: string) {
  return useShootStore.getState().batches.find((batch) => batch.id === batchId)!.tasks
}

describe('shoot queue runner', () => {
  it('fills a sliding window of concurrency+2, applies event:job updates, pauses new sends and resumes', async () => {
    const runner = makeRunner()
    await runner.start()
    const started = await runner.startNewBatch()
    expect(started.ok).toBe(true)
    const batchId = started.batch!.id

    // concurrency 1 -> window min(6, 1+2) = 3 tasks in the engine at once.
    await vi.waitFor(() => expect(postedBodies).toHaveLength(3))
    expect(tasksOf(batchId).filter((task) => task.state === 'running')).toHaveLength(3)
    expect(tasksOf(batchId).filter((task) => task.state === 'queued')).toHaveLength(3)
    expect(postedBodies[0]).not.toHaveProperty('canvasId')
    expect(progress(useShootStore.getState().batches.find((batch) => batch.id === batchId)!).total).toBe(6)

    const firstJobId = tasksOf(batchId)[0]!.jobId!
    const jobRecord = backend.state.jobs.find((job) => job.id === firstJobId)!
    backend.emit(Events.job, {
      ...jobRecord,
      state: 'running',
      stage: 'denoise',
      progress: { stage: 'denoise', current: 4, total: 8, percent: 50 },
    })
    await vi.waitFor(() => expect(tasksOf(batchId)[0]!.progress).toBe(50))

    runner.pauseBatch(batchId)
    const running = tasksOf(batchId).filter((task) => task.state === 'running')
    for (const task of running) {
      const job = backend.state.jobs.find((item) => item.id === task.jobId)!
      backend.emit(Events.job, {
        ...job,
        state: 'succeeded',
        stage: 'ready',
        outputs: [{ path: `/out/${job.id}.png`, width: 832, height: 832, seed: job.params.seed }],
      })
    }
    await vi.waitFor(() => expect(tasksOf(batchId).filter((task) => task.state === 'done')).toHaveLength(3))
    expect(postedBodies).toHaveLength(3)
    expect(tasksOf(batchId).filter((task) => task.state === 'running')).toHaveLength(0)

    runner.resumeBatch(batchId)
    await vi.waitFor(() => expect(postedBodies.length).toBeGreaterThan(3))
  })

  it('cancels queued and running tasks on cancel all and leaves no queued work behind', async () => {
    const runner = makeRunner()
    await runner.start()
    const started = await runner.startNewBatch()
    const batchId = started.batch!.id
    await vi.waitFor(() => expect(postedBodies).toHaveLength(3))

    await runner.cancelBatch(batchId)
    const batch = useShootStore.getState().batches.find((item) => item.id === batchId)!
    const counts = progress(batch)
    expect(counts.queued).toBe(0)
    expect(counts.running).toBe(0)
    expect(counts.sending).toBe(0)
    expect(counts.cancelled).toBe(6)
    expect(batch.state).toBe('finished')
    expect(backend.callsTo(Ipc.jobCancel).length).toBe(3)
  })

  it('backs a failed task off by RETRY_BACKOFF_MS from batchPolicy and retries it with a new seed when due', async () => {
    vi.useFakeTimers()
    resetStore({
      outfits: [{ sourceId: 'src', assetId: 'o0', name: '服装0', localPath: '/assets/o0.png', rating: 'sfw' }],
      styleIds: ['realistic'],
    })
    const runner = makeRunner()
    await runner.start()
    const startPromise = runner.startNewBatch()
    await vi.advanceTimersByTimeAsync(10)
    const started = await startPromise
    const batchId = started.batch!.id
    expect(postedBodies).toHaveLength(1)

    const firstTask = tasksOf(batchId)[0]!
    const job = backend.state.jobs.find((item) => item.id === firstTask.jobId)!
    backend.emit(Events.job, { ...job, state: 'failed', error: { code: 'E_OOM', message: 'CUDA out of memory' } })

    const waiting = tasksOf(batchId).find((task) => task.id === firstTask.id)!
    expect(waiting.state).toBe('waiting')
    expect(waiting.attempts).toBe(1)
    expect(Date.parse(waiting.retryAt!) - Date.now()).toBe(RETRY_BACKOFF_MS)

    const firstSeed = postedBodies[0]!['seed']
    await vi.advanceTimersByTimeAsync(RETRY_BACKOFF_MS - 200)
    expect(postedBodies).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(500)
    expect(postedBodies).toHaveLength(2)
    expect(postedBodies[1]!['seed']).not.toBe(firstSeed)
  })

  it('does not retry when a submit outcome is uncertain (network loss or lost response)', async () => {
    vi.useFakeTimers()
    resetStore({
      outfits: [{ sourceId: 'src', assetId: 'o0', name: '服装0', localPath: '/assets/o0.png', rating: 'sfw' }],
      styleIds: ['realistic'],
    })
    let calls = 0
    const runner = makeRunner({
      postJob: async () => {
        calls += 1
        throw Object.assign(new Error('network lost'), { retryable: false })
      },
    })
    await runner.start()
    const startPromise = runner.startNewBatch()
    await vi.advanceTimersByTimeAsync(10)
    const started = await startPromise
    const batchId = started.batch!.id
    await vi.waitFor(() => expect(calls).toBe(1))
    const task = tasksOf(batchId)[0]!
    expect(task.state).toBe('failed')
    expect(task.error).toContain('network lost')
    await vi.advanceTimersByTimeAsync(RETRY_BACKOFF_MS * 4)
    expect(calls).toBe(1)
  })

  it('resolves the selected style sample at enqueue time and sends it as the last vision reference', async () => {
    const samplePath = '/fixture/data/shoot/styles/realistic/images/img-0002-800x1000.png'
    backend.state.shootStyles.realistic = [
      {
        id: 'img-0002',
        file: 'images/img-0002.png',
        source: 'uploaded',
        author: '',
        license: '本地上传',
        createdAt: '2026-12-31',
        path: samplePath,
        url: `clover://local?path=${encodeURIComponent(samplePath)}`,
      },
    ]
    resetStore({
      outfits: [],
      styleReference: { styleId: 'realistic', imageId: 'img-0002', path: '/stale/path/img-0002.png', file: 'images/img-0002.png' },
    })
    const runner = makeRunner()
    await runner.start()
    const started = await runner.startNewBatch()
    expect(started.ok).toBe(true)
    await vi.waitFor(() => expect(postedBodies).toHaveLength(1))
    expect(postedBodies[0]!['visionReferences']).toEqual({ paths: ['/assets/p1.png', samplePath], maxPixels: 100_000 })
    expect(useShootStore.getState().recipe.styleReference?.path).toBe(samplePath)
  })

  it('refuses to start with a readable error when the chosen style sample file is gone', async () => {
    const samplePath = '/fixture/data/shoot/styles/realistic/images/img-0002-800x1000.png'
    backend.state.shootStyles.realistic = [
      {
        id: 'img-0002',
        file: 'images/img-0002.png',
        source: 'uploaded',
        author: '',
        license: '本地上传',
        createdAt: '2026-12-31',
        path: samplePath,
        url: `clover://local?path=${encodeURIComponent(samplePath)}`,
      },
    ]
    backend.state.shootStyleMissingFileIds = ['img-0002']
    resetStore({
      outfits: [],
      styleReference: { styleId: 'realistic', imageId: 'img-0002', path: '/stale/path/img-0002.png' },
    })
    const runner = makeRunner()
    await runner.start()
    const result = await runner.startNewBatch()
    expect(result).toEqual({ ok: false, message: '风格参考样片「img-0002」找不到了，请重新选用一张样片' })
    expect(useShootStore.getState().batches).toHaveLength(0)
    expect(backend.callsTo(Ipc.shootSave)).toHaveLength(0)
    expect(postedBodies).toHaveLength(0)
  })

  it('recovers persisted batches with reconcile on start and deletes batches through shoot:delete', async () => {
    const base = startBatch(baseRecipe({ outfits: [] }), { id: 'batch-restored' })
    const doneTemplate = startBatch(baseRecipe({ outfits: [] }), { id: 'batch-restored' }).tasks[0]!
    const doneJob = {
      ...submittedJobFixture({ prompt: base.tasks[0]!.request.prompt, width: 832, height: 832, steps: 8, seed: 5 }, 'job-finished-away'),
      state: 'succeeded' as const,
      outputs: [{ path: '/out/restored.png', width: 832, height: 832, seed: 5 }],
    }
    const runningJob = { ...doneJob, id: 'job-still-running', state: 'running' as const, outputs: [] }

    const batchDoneAndRunning: ShootBatch = {
      ...base,
      id: 'batch-done-running',
      state: 'paused',
      tasks: [
        { ...doneTemplate, id: 'batch-done-running-0', index: 0, state: 'running', jobId: doneJob.id },
        { ...doneTemplate, id: 'batch-done-running-1', index: 1, state: 'running', jobId: runningJob.id },
      ],
    }
    backend.state.jobs = [doneJob, runningJob]
    backend.state.shoot = [batchDoneAndRunning]

    const runner = makeRunner()
    await runner.start()
    const restored = useShootStore.getState().batches.find((item) => item.id === 'batch-done-running')!
    expect(restored.tasks[0]!.state).toBe('done')
    expect(restored.tasks[0]!.outputs?.[0]?.path).toBe('/out/restored.png')
    expect(restored.tasks[1]!.state).toBe('running')

    backend.state.shoot = [
      {
        ...base,
        id: 'batch-lost',
        state: 'paused',
        tasks: [{ ...doneTemplate, id: 'batch-lost-0', index: 0, state: 'running', jobId: 'job-missing' }],
      },
    ]
    const runner2 = makeRunner()
    await runner2.start()
    const lostRestored = useShootStore.getState().batches.find((item) => item.id === 'batch-lost')!
    expect(lostRestored.tasks[0]!.state).toBe('waiting')
    expect(lostRestored.tasks[0]!.error).toContain('找不到这次生成的记录')

    await useShootStore.getState().removeBatch('batch-lost')
    expect(backend.callsTo(Ipc.shootDelete)).toContainEqual({ id: 'batch-lost' })
    expect(backend.state.shoot.map((item) => item.id)).not.toContain('batch-lost')
  })
})
