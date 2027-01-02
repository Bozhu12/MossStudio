import { useEffect, useRef } from 'react'
import { Events, Ipc } from '@shared/channels'
import type { BackendInfo } from '@shared/backend'
import {
  applyJob,
  applyJobToBatch,
  cancelAll,
  expandRecipe,
  markSending,
  markSubmitted,
  markSubmitFailed,
  nextRetryAt,
  nextToSubmit,
  reconcile,
  runningJobIds,
  startBatch,
  updateTask,
  newShootId,
  randomAppearance,
  SHOOT_STYLE_PRESETS,
  type ShootBatch,
} from '@shared/shoot'
import { DEFAULT_CONCURRENCY } from '@shared/batchPolicy'
import type { EngineFeatures, JobRecord, ShootStyleImageReply } from '@shared/types'
import { call, onEvent } from '../../lib/api'
import { postEngineJob } from '../../lib/engineJobSubmit'
import { electronStudioClient } from '../../lib/studioClient'
import { useApp } from '../../store'
import { useToast } from '../../components/ui'
import { useShootStore, flushShootSaves, saveNewShootBatch } from './shootStore'
import { editAdapterFor, taskRequest } from './submit'
import { assetRefFromItem, isSfwItem, localPathFromFetchReply, sourceOfItem, type ShootCatalogItem } from './assets'

/**
 * Drives the 出片 batches while mounted: restores saved batches through
 * `shoot:list` + `jobs:list` + `reconcile` on start, subscribes to `event:job`
 * (`Events.job`), and keeps each active batch's engine sliding window
 * (`nextToSubmit`, window = concurrency + 2 capped at 6) filled. Retry timing and
 * attempt caps come from `@shared/shoot`'s state machine over `batchPolicy`.
 */

export type NotifyFn = (message: string, tone: 'info' | 'error') => void

export interface ShootQueueDeps {
  postJob?: (backend: BackendInfo | null, body: Record<string, unknown>) => Promise<JobRecord>
  fetchFeatures?: () => Promise<EngineFeatures | null>
  notify?: NotifyFn
}

export interface StartShootResult {
  ok: boolean
  message?: string
  batch?: ShootBatch
}

export interface ShootQueueRunner {
  start: () => Promise<void>
  stop: () => void
  pumpAll: () => void
  startNewBatch: () => Promise<StartShootResult>
  startRandomGroup: () => Promise<StartShootResult>
  pauseBatch: (batchId: string) => void
  resumeBatch: (batchId: string) => void
  cancelBatch: (batchId: string) => Promise<void>
  retryTask: (batchId: string, taskId: string) => void
  retryFailed: (batchId: string) => void
  features: () => Promise<EngineFeatures | null>
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function catalogHasLocalPictures(batchRecipe: ShootBatch['recipe']): boolean {
  const assets = [
    ...batchRecipe.portraits,
    ...batchRecipe.outfits,
    ...batchRecipe.poses.flatMap((pose) => (pose.asset ? [pose.asset] : [])),
  ]
  return assets.some((asset) => asset.assetId && !asset.localPath)
}

export function createShootQueueRunner(deps: ShootQueueDeps = {}): ShootQueueRunner {
  const postJob = deps.postJob ?? postEngineJob
  const notify: NotifyFn = deps.notify ?? (() => undefined)
  const store = () => useShootStore.getState()

  let stopped = false
  let unsubscribeJob: (() => void) | null = null
  let unsubscribeStore: (() => void) | null = null
  let unsubscribeApp: (() => void) | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let pumpQueued = false
  let featuresPromise: Promise<EngineFeatures | null> | null = null
  let restorePromise: Promise<void> | null = null
  const pumping = new Set<string>()
  const lastNotifiedError = new Map<string, string>()

  function features(): Promise<EngineFeatures | null> {
    if (!featuresPromise) {
      const load = deps.fetchFeatures ?? (() => call<EngineFeatures | null>(Ipc.engineFeatures, {}))
      featuresPromise = load().catch(() => null)
    }
    return featuresPromise
  }

  function concurrency(): number {
    return useApp.getState().settings?.shootConcurrency ?? DEFAULT_CONCURRENCY
  }

  function schedulePump(): void {
    if (stopped || pumpQueued) return
    pumpQueued = true
    queueMicrotask(() => {
      pumpQueued = false
      if (!stopped) pumpAll()
    })
  }

  function armRetryTimer(): void {
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    if (stopped) return
    let earliest: number | null = null
    for (const batch of store().batches) {
      if (batch.state !== 'active') continue
      const due = nextRetryAt(batch, Date.now())
      if (due !== null && (earliest === null || due < earliest)) earliest = due
    }
    if (earliest === null) return
    retryTimer = setTimeout(
      () => {
        retryTimer = null
        pumpAll()
      },
      Math.max(25, earliest - Date.now() + 20),
    )
  }

  function applyBatchTasks(batchId: string, updater: (batch: ShootBatch) => ShootBatch): void {
    store().updateBatch(batchId, updater)
  }

  async function pumpBatch(batchId: string): Promise<void> {
    if (pumping.has(batchId) || stopped) return
    const catalog = useApp.getState().catalog
    // Until the model library is loaded no request can resolve a bundle; pump again when catalog arrives.
    if (!catalog) return
    pumping.add(batchId)
    const notes = new Set<string>()
    let failureNotice: string | null = null
    try {
      const engineFeatures = await features()
      if (stopped) return
      let batch = store().batches.find((item) => item.id === batchId)
      while (!stopped && batch && batch.state === 'active') {
        const pending = nextToSubmit(batch, concurrency(), Date.now())
        if (!pending.length) break

        for (const candidate of pending) {
          if (stopped) break
          batch = store().batches.find((item) => item.id === batchId)
          if (!batch || batch.state !== 'active') break
          const live = batch.tasks.find((task) => task.id === candidate.id)
          if (!live || (live.state !== 'queued' && live.state !== 'waiting')) continue

          applyBatchTasks(batchId, (current) => updateTask(current, live.id, markSending))

          const freshBatch = store().batches.find((item) => item.id === batchId)
          const freshTask = freshBatch?.tasks.find((task) => task.id === live.id)
          if (!freshBatch || !freshTask || freshTask.state !== 'sending') continue

          const request = taskRequest(freshBatch, freshTask, catalog, engineFeatures)
          if (!request.ok) {
            applyBatchTasks(batchId, (current) =>
              updateTask(current, live.id, (task) => markSubmitFailed(task, request.message, request.retry)),
            )
            failureNotice = request.message
            continue
          }
          for (const note of request.notes) notes.add(note)

          try {
            const info = await electronStudioClient.backendInfo().catch(() => null)
            const job = await postJob(info, request.body)
            const current = store()
              .batches.find((item) => item.id === batchId)
              ?.tasks.find((task) => task.id === live.id)
            if (!current || current.state === 'cancelled') {
              // The person cancelled while POST was in flight: cancel the late engine job too.
              void call(Ipc.jobCancel, { id: job.id }).catch(() => undefined)
              continue
            }
            const seen = useApp.getState().jobs.find((item) => item.id === job.id) ?? job
            applyBatchTasks(batchId, (value) => updateTask(value, live.id, (task) => applyJob(markSubmitted(task, job.id), seen)))
          } catch (error) {
            const message = messageOf(error)
            const retryable = Boolean(error && typeof error === 'object' && 'retryable' in error && error.retryable)
            applyBatchTasks(batchId, (currentBatch) =>
              updateTask(currentBatch, live.id, (task) => markSubmitFailed(task, message, retryable)),
            )
            failureNotice = message
          }
        }
        batch = store().batches.find((item) => item.id === batchId)
      }
    } finally {
      pumping.delete(batchId)
      for (const note of notes) notify(note, 'info')
      if (failureNotice && lastNotifiedError.get(batchId) !== failureNotice) {
        lastNotifiedError.set(batchId, failureNotice)
        notify(failureNotice, 'error')
      } else if (!failureNotice) {
        lastNotifiedError.delete(batchId)
      }
      armRetryTimer()
    }
  }

  function pumpAll(): void {
    if (stopped) return
    for (const batch of store().batches) {
      if (batch.state === 'active') void pumpBatch(batch.id)
    }
  }

  async function restore(): Promise<void> {
    try {
      const [saved, jobs] = await Promise.all([
        call<ShootBatch[]>(Ipc.shootList),
        call<JobRecord[]>(Ipc.jobList).catch(() => useApp.getState().jobs),
      ])
      if (stopped) return
      // Reconcile against the job list read after the batch snapshot so in-flight updates are folded in.
      const reconciled = saved.map((batch) => reconcile(batch, jobs, true))
      store().hydrateBatches(reconciled)
    } catch (error) {
      if (!stopped) notify(`没能恢复上次的出片批次：${messageOf(error)}`, 'error')
      store().hydrateBatches([])
    }
    pumpAll()
    armRetryTimer()
  }

  async function startNewBatch(): Promise<StartShootResult> {
    const currentStore = store()
    if (currentStore.fetchingKeys.length) {
      return { ok: false, message: '正在下载选中的素材原图，请稍等几秒' }
    }
    try {
      await currentStore.ensureProjectId()
    } catch (error) {
      return { ok: false, message: `准备出片项目失败：${messageOf(error)}` }
    }
    const storedRecipe = store().recipe
    let recipe = { ...storedRecipe, projectId: store().projectId }
    const styleReference = storedRecipe.styleReference
    if (styleReference && recipe.styleIds.includes(styleReference.styleId)) {
      try {
        // Re-resolve at enqueue time so a moved data root or replaced file never leaves a stale path in the batch.
        const resolved = await call<ShootStyleImageReply>(Ipc.shootStylesImage, {
          styleId: styleReference.styleId,
          imageId: styleReference.imageId,
        })
        if (resolved.path !== styleReference.path) {
          const updated = { ...styleReference, path: resolved.path }
          recipe = { ...recipe, styleReference: updated }
          store().updateRecipe({ styleReference: updated })
        }
      } catch {
        return { ok: false, message: `风格参考样片「${styleReference.imageId}」找不到了，请重新选用一张样片` }
      }
    }
    if (catalogHasLocalPictures(recipe)) {
      return { ok: false, message: '部分素材原图还没下载好，请稍等或重新选择' }
    }
    const engineFeatures = await features()
    const catalog = useApp.getState().catalog
    const editAdapter = editAdapterFor(catalog)
    const expanded = expandRecipe(recipe, { features: engineFeatures, editAdapter })
    if (expanded.problems.length) return { ok: false, message: expanded.problems[0] }

    const batchId = newShootId('batch')
    const draftBatch = startBatch(recipe, { id: batchId, features: engineFeatures, editAdapter })
    // Save once without `id` first so main assigns the authoritative batch id used by every later save.
    let batch: ShootBatch
    try {
      const saved = await saveNewShootBatch(draftBatch)
      batch = { ...draftBatch, id: saved.id, createdAt: saved.createdAt, updatedAt: saved.updatedAt }
    } catch (error) {
      return { ok: false, message: `出片批次保存失败：${messageOf(error)}` }
    }
    store().addBatch(batch, { alreadySaved: true })
    // Yield one task turn so the initial 排队中 cards commit to the DOM before filling the engine window.
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    pumpAll()
    return { ok: true, batch }
  }

  async function startRandomGroup(): Promise<StartShootResult> {
    const currentStore = store()
    const sfwOnly = useApp.getState().settings?.shootSfwOnly !== false
    const index = currentStore.assetIndex
    const poolOf = (category: 'portrait' | 'outfit'): ShootCatalogItem[] =>
      (index?.items ?? []).filter((item) => item.category === category && (!sfwOnly || isSfwItem(item, sourceOfItem(index, item))))
    const pick = <T>(list: readonly T[]): T | undefined => list[Math.floor(Math.random() * list.length)]

    const randomPortrait = pick(poolOf('portrait'))
    const randomOutfit = pick(poolOf('outfit'))
    const randomStyle = pick(SHOOT_STYLE_PRESETS)

    let portraitAsset = randomPortrait ? assetRefFromItem(randomPortrait, sourceOfItem(index, randomPortrait)) : null
    let outfitAsset = randomOutfit ? assetRefFromItem(randomOutfit, sourceOfItem(index, randomOutfit)) : null

    // Fetch chosen remote full images once so the batch snapshot carries local paths.
    const projectId = await currentStore.ensureProjectId()
    const fetchLocal = async (item: ShootCatalogItem | undefined) => {
      if (!item) return undefined
      try {
        const reply = await call<unknown>(Ipc.shootAssetFetch, {
          sourceId: item.sourceId,
          assetId: item.id,
          projectId,
          kind: 'full',
        })
        const localPath = localPathFromFetchReply(reply)
        return localPath ? { localPath } : undefined
      } catch {
        // Random group can fall back to text-only portrait if one remote download fails.
        return undefined
      }
    }
    const [pLocal, oLocal] = await Promise.all([fetchLocal(randomPortrait), fetchLocal(randomOutfit)])
    if (portraitAsset && pLocal) portraitAsset = { ...portraitAsset, ...pLocal }
    if (outfitAsset && oLocal) outfitAsset = { ...outfitAsset, ...oLocal }
    if (!portraitAsset || (portraitAsset.assetId && !portraitAsset.localPath)) {
      const look = randomAppearance()
      portraitAsset = { sourceId: 'random', name: look.text, rating: 'sfw', tags: [look.hairStyle, look.face, look.vibe] }
    }
    if (outfitAsset && !outfitAsset.localPath && outfitAsset.assetId) outfitAsset = null

    currentStore.updateRecipe({
      portraits: [portraitAsset],
      outfits: outfitAsset ? [outfitAsset] : [],
      poses: [],
      styleIds: randomStyle ? [randomStyle.id] : [SHOOT_STYLE_PRESETS[0]!.id],
      styleReference: undefined,
    })
    return startNewBatch()
  }

  return {
    async start() {
      if (unsubscribeJob) return
      stopped = false
      unsubscribeJob = onEvent<JobRecord>(Events.job, (job) => {
        if (stopped) return
        for (const batch of store().batches) {
          if (batch.tasks.some((task) => task.jobId === job.id)) {
            applyBatchTasks(batch.id, (current) => applyJobToBatch(current, job))
          }
        }
        pumpAll()
      })
      unsubscribeStore = useShootStore.subscribe(() => schedulePump())
      let previousCatalog = useApp.getState().catalog
      unsubscribeApp = useApp.subscribe((state) => {
        if (state.catalog !== previousCatalog) {
          previousCatalog = state.catalog
          pumpAll()
        }
      })
      restorePromise = restore()
      await restorePromise
    },

    stop() {
      stopped = true
      unsubscribeJob?.()
      unsubscribeStore?.()
      unsubscribeApp?.()
      unsubscribeJob = null
      unsubscribeStore = null
      unsubscribeApp = null
      if (retryTimer) {
        clearTimeout(retryTimer)
        retryTimer = null
      }
      void flushShootSaves()
    },

    pumpAll,
    startNewBatch,
    startRandomGroup,

    pauseBatch(batchId) {
      store().pauseBatch(batchId)
    },

    resumeBatch(batchId) {
      store().resumeBatch(batchId)
      pumpAll()
    },

    async cancelBatch(batchId) {
      const batch = store().batches.find((item) => item.id === batchId)
      if (!batch) return
      const jobIds = runningJobIds(batch)
      store().updateBatch(batchId, (current) => {
        let next = cancelAll(current)
        for (const task of next.tasks) {
          if (task.state === 'sending') {
            next = updateTask(next, task.id, (item) => ({ ...item, state: 'cancelled' as const, retryAt: undefined }))
          }
        }
        return next
      })
      await Promise.all(
        jobIds.map(async (jobId) => {
          await call(Ipc.jobCancel, { id: jobId }).catch(() => null)
          store().updateBatch(batchId, (value) => {
            let next = value
            for (const task of value.tasks) {
              if (task.jobId === jobId) {
                next = updateTask(next, task.id, (item) => ({
                  ...item,
                  state: 'cancelled' as const,
                  jobId: undefined,
                  progress: undefined,
                }))
              }
            }
            return next
          })
        }),
      )
      armRetryTimer()
    },

    retryTask(batchId, taskId) {
      store().retryBatchTask(batchId, taskId)
      pumpAll()
    },

    retryFailed(batchId) {
      store().retryBatchFailed(batchId)
      pumpAll()
    },

    features,
  }
}

/** Mounts one queue runner for the page and binds it to toast notifications. */
export function useShootQueue(): ShootQueueRunner {
  const toast = useToast()
  const runnerRef = useRef<ShootQueueRunner | null>(null)
  if (!runnerRef.current) {
    runnerRef.current = createShootQueueRunner({
      notify: (message, tone) => toast.push(message, tone === 'error' ? 'error' : 'info'),
    })
  }
  const runner = runnerRef.current

  useEffect(() => {
    void runner.start()
    return () => runner.stop()
  }, [runner])

  return runner
}
