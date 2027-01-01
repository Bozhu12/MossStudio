import { create } from 'zustand'
import { Ipc } from '@shared/channels'
import {
  DEFAULT_STYLE_PRESET_ID,
  SHOOT_STYLE_PRESETS,
  pause,
  resume,
  retryFailed,
  retryTask,
  updateTask,
  type ShootAssetRef,
  type ShootAxisId,
  type ShootBatch,
  type ShootBatchSave,
  type ShootPose,
  type ShootRecipe,
  type ShootStyleReference,
} from '@shared/shoot'
import type {
  ShootAssetFetchResult,
  ShootAssetIndex,
  ShootAssetIndexItem,
  ShootAssetIndexResponse,
  ShootStyleImageReply,
  ShootStyleSample,
  ShootStyleSampleList,
} from '@shared/types'
import { ApiError, call } from '../../lib/api'
import { electronStudioClient } from '../../lib/studioClient'
import { useApp } from '../../store'
import {
  assetKeyOf,
  assetRefFromItem,
  localImageUrl,
  localPathFromFetchReply,
  normalizeIndexReply,
  poseKeyOf,
  sourceOfItem,
  thumbKeyOf,
} from './assets'

/**
 * Zustand store of 快速出片. Holds the live recipe (four axes, copies, draft
 * switch, size and portrait strength), the batches loaded from main plus the ones
 * started here, and drawer/search/age-gate UI state.
 *
 * Persistence contract with main (`saveShootBatch`): a new batch's first
 * `shoot:save` omits `id` so main assigns it; the returned `ShootBatch.id` is then
 * the only id used for later saves. Batch documents are throttled; main never
 * mutates task states.
 */

export const SHOOT_SAVE_THROTTLE_MS = 800
/** Draft is an explicit opt-in: 832x832 square, 8 steps / CFG 1. */
export const DRAFT_SIZE = { width: 832, height: 832 } as const
/** Default standard portrait size: 896x1152 (16-multiple, slightly wider for full-body seated poses), 24 steps / CFG 3. */
export const FULL_SIZE = { width: 896, height: 1152 } as const
export const LARGE_SIZE = { width: 1024, height: 1216 } as const

const RECIPE_STORAGE_KEY = 'mossstudio.shoot.recipe.v1'
const PROJECT_STORAGE_KEY = 'mossstudio.shoot.projectId'
const SHOOT_PROJECT_NAME = '出片'

export function defaultShootRecipe(): ShootRecipe {
  return {
    projectId: '',
    portraits: [],
    outfits: [],
    poses: [],
    styleIds: [DEFAULT_STYLE_PRESET_ID],
    copies: 1,
    draft: false,
    size: { ...FULL_SIZE },
    portraitStrength: 1,
    extraPrompt: '',
  }
}

function readStoredRecipe(): ShootRecipe | null {
  try {
    const raw = localStorage.getItem(RECIPE_STORAGE_KEY)
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<ShootRecipe>
    if (!Array.isArray(value.portraits) || !Array.isArray(value.outfits) || !Array.isArray(value.poses) || !Array.isArray(value.styleIds))
      return null
    return {
      ...defaultShootRecipe(),
      ...value,
      projectId: '',
      styleIds: value.styleIds.length ? value.styleIds : [DEFAULT_STYLE_PRESET_ID],
    }
  } catch {
    return null
  }
}

function persistRecipe(recipe: ShootRecipe): void {
  try {
    localStorage.setItem(RECIPE_STORAGE_KEY, JSON.stringify({ ...recipe, projectId: '' }))
  } catch {
    // Recipe persistence is a convenience; batches themselves persist in main.
  }
}

function storedProjectId(): string {
  try {
    return localStorage.getItem(PROJECT_STORAGE_KEY) ?? ''
  } catch {
    return ''
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null
let windowStartedAt: number | null = null
const pendingSaves = new Map<string, ShootBatch>()
const revisions = new Map<string, number>()
/** Batch ids main already knows; only these may be sent as `shoot:save` `id`. */
const persistedIds = new Set<string>()
let projectPromise: Promise<string> | null = null

/** Max concurrent `shoot:asset-fetch` (`kind: 'thumb'`) calls so opening the drawer never floods main or the network. */
export const SHOOT_THUMB_CONCURRENCY = 4

interface ThumbJob {
  sourceId: string
  assetId: string
  key: string
}

const thumbQueue: ThumbJob[] = []
const thumbQueued = new Set<string>()
const thumbInFlight = new Set<string>()
const thumbIdleWaiters: Array<() => void> = []

function drainThumbQueue(): void {
  while (thumbInFlight.size < SHOOT_THUMB_CONCURRENCY && thumbQueue.length) {
    const job = thumbQueue.shift()!
    thumbQueued.delete(job.key)
    thumbInFlight.add(job.key)
    void runThumbJob(job)
  }
}

async function runThumbJob(job: ThumbJob): Promise<void> {
  try {
    const projectId = await useShootStore.getState().ensureProjectId()
    const reply = await call<ShootAssetFetchResult>(Ipc.shootAssetFetch, {
      sourceId: job.sourceId,
      assetId: job.assetId,
      projectId,
      kind: 'thumb',
    })
    const url = localImageUrl(reply)
    if (!url) throw new Error('thumb cache returned no local url')
    useShootStore.setState((state) => ({
      thumbUrls: { ...state.thumbUrls, [job.key]: url },
    }))
  } catch {
    // Whitelist rejection, offline or cache failure: placeholder only, never item.thumb direct.
    useShootStore.setState((state) => ({
      thumbFailed: { ...state.thumbFailed, [job.key]: true },
    }))
  } finally {
    thumbInFlight.delete(job.key)
    drainThumbQueue()
    if (!thumbQueue.length && !thumbInFlight.size) {
      for (const resolve of thumbIdleWaiters.splice(0)) resolve()
    }
  }
}

/** Resolves when every queued or in-flight thumbnail fetch has settled (used by tests). */
export function whenShootThumbsIdle(): Promise<void> {
  if (!thumbQueue.length && !thumbInFlight.size) return Promise.resolve()
  return new Promise((resolve) => thumbIdleWaiters.push(resolve))
}

function bumpRevision(batchId: string): number {
  const next = (revisions.get(batchId) ?? 0) + 1
  revisions.set(batchId, next)
  return next
}

export function toBatchSave(batch: ShootBatch, allowId = true): ShootBatchSave {
  const payload: ShootBatchSave = {
    schemaVersion: 1,
    projectId: batch.projectId,
    title: batch.title,
    updatedAt: batch.updatedAt ?? new Date().toISOString(),
    recipe: batch.recipe,
    tasks: batch.tasks,
    state: batch.state,
  }
  if (allowId && persistedIds.has(batch.id)) payload.id = batch.id
  return payload
}

export async function saveNewShootBatch(batch: ShootBatch): Promise<ShootBatch> {
  const saved = await call<ShootBatch>(Ipc.shootSave, toBatchSave(batch, false))
  persistedIds.add(saved.id)
  persistedIds.delete(batch.id)
  return saved
}

export interface ShootStore {
  recipe: ShootRecipe
  projectId: string
  batches: ShootBatch[]
  selectedBatchId: string | null
  batchesLoaded: boolean
  saveError: string | null

  drawerOpen: boolean
  drawerAxis: ShootAxisId
  drawerSearch: string
  /** Selected secondary-category chip (dimension id + raw value), reset on axis/search change. */
  drawerFacet: { dim: string; value: string } | null

  assetIndex: ShootAssetIndex | null
  assetIndexStale: boolean
  /** Main's last refresh error; set only while the index is stale, so the drawer can say why. */
  assetIndexStaleReason: string | null
  /** Offline fallback kind: cached full catalog, bundled 26-item index or the local CC0 offline pack. */
  assetIndexFallback: 'cache' | 'bundled' | 'offline' | null
  /** When main last fetched the index (ISO); a stale copy keeps the time of its last success. */
  assetIndexFetchedAt: string | null
  assetIndexLoading: boolean
  assetIndexError: string | null
  fetchingKeys: string[]
  assetError: string | null
  /** Cached `clover://` thumbnail URLs by `thumbKeyOf(sourceId, id)` (only URLs main returned from cache). */
  thumbUrls: Record<string, string>
  /** Items whose `kind: 'thumb'` fetch failed; shown as placeholders, never retried from the origin URL directly. */
  thumbFailed: Record<string, boolean>
  requestThumbs: (items: Array<Pick<ShootAssetIndexItem, 'sourceId' | 'id'>>) => void
  markThumbFailed: (key: string) => void

  /** Local style sample lists by preset id (`shoot:styles-list`), refreshed immediately after edits. */
  styleSamples: Record<string, ShootStyleSample[]>
  styleSamplesLoaded: Record<string, boolean>
  styleSamplesLoading: Record<string, boolean>
  loadStyleSamples: (styleId: string, force?: boolean) => Promise<void>
  uploadStyleSamples: (styleId: string, paths: string[], replaceImageId?: string) => Promise<ShootStyleSampleList>
  deleteStyleSample: (styleId: string, imageId: string) => Promise<void>
  setStyleSampleCover: (styleId: string, imageId: string) => Promise<void>
  moveStyleSample: (styleId: string, imageId: string, direction: 'up' | 'down') => Promise<void>
  /** Resolves the selected local sample's runtime path and stores it as the style reference picture. */
  selectStyleSample: (styleId: string, imageId: string) => Promise<{ ok: true } | { ok: false; message: string }>
  clearStyleReference: () => void

  setProjectId: (projectId: string) => void
  ensureProjectId: () => Promise<string>
  updateRecipe: (patch: Partial<ShootRecipe>) => void
  resetDraft: () => void

  addPortrait: (asset: ShootAssetRef) => void
  addOutfit: (asset: ShootAssetRef) => void
  addPose: (pose: ShootPose) => void
  addTextPose: (description: string) => void
  toggleStyle: (styleId: string) => void
  removeAsset: (axis: 'portrait' | 'outfit', key: string) => void
  removePose: (key: string) => void
  replaceAsset: (axis: 'portrait' | 'outfit', key: string, next: ShootAssetRef) => void
  replaceStyle: (styleId: string) => void
  clearAxis: (axis: ShootAxisId) => void

  toggleCatalogItem: (item: ShootAssetIndexItem) => Promise<'added' | 'removed' | 'failed'>
  loadAssetIndex: (force?: boolean) => Promise<void>
  clearAssetError: () => void

  setDrawer: (open: boolean, axis?: ShootAxisId) => void
  setDrawerAxis: (axis: ShootAxisId) => void
  setDrawerSearch: (search: string) => void
  setDrawerFacet: (facet: { dim: string; value: string } | null) => void
  selectBatch: (id: string | null) => void

  addBatch: (batch: ShootBatch, options?: { alreadySaved?: boolean }) => void
  updateBatch: (batchId: string, change: (batch: ShootBatch) => ShootBatch) => void
  hydrateBatches: (fromMain: ShootBatch[]) => void
  toggleKept: (batchId: string, taskId: string) => void
  retryBatchTask: (batchId: string, taskId: string) => void
  retryBatchFailed: (batchId: string) => void
  pauseBatch: (batchId: string) => void
  resumeBatch: (batchId: string) => void
  removeBatch: (batchId: string) => Promise<void>
}

function updateAssetInList(list: ShootAssetRef[], key: string, patch: Partial<ShootAssetRef>): ShootAssetRef[] {
  return list.map((asset) => (assetKeyOf(asset) === key ? { ...asset, ...patch } : asset))
}

function replaceAssetInList(list: ShootAssetRef[], key: string, next: ShootAssetRef): ShootAssetRef[] {
  if (list.some((asset) => assetKeyOf(asset) === assetKeyOf(next))) return list.filter((asset) => assetKeyOf(asset) !== key)
  return list.map((asset) => (assetKeyOf(asset) === key ? next : asset))
}

function isCatalogItemSelected(recipe: ShootRecipe, item: ShootAssetIndexItem): boolean {
  if (item.category === 'style') return recipe.styleIds.includes(item.id)
  if (item.category === 'portrait') return recipe.portraits.some((asset) => asset.assetId === item.id)
  if (item.category === 'outfit') return recipe.outfits.some((asset) => asset.assetId === item.id)
  return recipe.poses.some((pose) => pose.asset?.assetId === item.id)
}

/** Drops the style reference when its preset is no longer selected. */
function withStyleIds(recipe: ShootRecipe, styleIds: string[]): ShootRecipe {
  if (!recipe.styleReference || styleIds.includes(recipe.styleReference.styleId)) return { ...recipe, styleIds }
  const { styleReference: _removed, ...rest } = recipe
  return { ...rest, styleIds }
}

function removeCatalogItem(recipe: ShootRecipe, item: ShootAssetIndexItem): ShootRecipe {
  if (item.category === 'style')
    return withStyleIds(
      recipe,
      recipe.styleIds.filter((id) => id !== item.id),
    )
  if (item.category === 'portrait') return { ...recipe, portraits: recipe.portraits.filter((asset) => asset.assetId !== item.id) }
  if (item.category === 'outfit') return { ...recipe, outfits: recipe.outfits.filter((asset) => asset.assetId !== item.id) }
  return { ...recipe, poses: recipe.poses.filter((pose) => pose.asset?.assetId !== item.id) }
}

function removeByAssetKey(recipe: ShootRecipe, key: string): ShootRecipe {
  return {
    ...recipe,
    portraits: recipe.portraits.filter((asset) => assetKeyOf(asset) !== key),
    outfits: recipe.outfits.filter((asset) => assetKeyOf(asset) !== key),
    poses: recipe.poses.filter((pose) => (pose.asset ? assetKeyOf(pose.asset) !== key : true)),
  }
}

export const useShootStore = create<ShootStore>((set, get) => {
  function changeRecipe(change: (recipe: ShootRecipe) => ShootRecipe): void {
    const prev = get().recipe
    const next = change(prev)
    if (next === prev) return
    persistRecipe(next)
    set({ recipe: next })
  }

  function canUseAsset(asset: { rating: string }): boolean {
    return asset.rating !== 'r18' || useApp.getState().settings?.shootSfwOnly === false
  }

  async function fetchFullIntoRecipe(key: string, item: ShootAssetIndexItem): Promise<void> {
    try {
      const projectId = await get().ensureProjectId()
      const reply = await call<unknown>(Ipc.shootAssetFetch, {
        sourceId: item.sourceId,
        assetId: item.id,
        projectId,
        kind: 'full',
      })
      const localPath = localPathFromFetchReply(reply)
      if (!localPath) throw new Error('empty path')
      changeRecipe((recipe) => ({
        ...recipe,
        portraits: updateAssetInList(recipe.portraits, key, { localPath }),
        outfits: updateAssetInList(recipe.outfits, key, { localPath }),
        poses: recipe.poses.map((pose) =>
          pose.asset && assetKeyOf(pose.asset) === key ? { ...pose, asset: { ...pose.asset, localPath } } : pose,
        ),
      }))
    } catch {
      // Full pictures are required at enqueue time (design 3.1); drop the failed pick and say why.
      // A stale index usually means the picture's address no longer exists, which is not a network problem.
      changeRecipe((recipe) => removeByAssetKey(recipe, key))
      set({ assetError: get().assetIndexStale ? '素材下载失败：素材列表已过期，这张图的地址可能已失效' : '素材下载失败，请检查网络' })
    } finally {
      set((state) => ({ fetchingKeys: state.fetchingKeys.filter((entry) => entry !== key) }))
    }
  }

  return {
    recipe: readStoredRecipe() ?? defaultShootRecipe(),
    projectId: storedProjectId(),
    batches: [],
    selectedBatchId: null,
    batchesLoaded: false,
    saveError: null,

    drawerOpen: false,
    drawerAxis: 'portrait',
    drawerSearch: '',
    drawerFacet: null,

    assetIndex: null,
    assetIndexStale: false,
    assetIndexStaleReason: null,
    assetIndexFallback: null,
    assetIndexFetchedAt: null,
    assetIndexLoading: false,
    assetIndexError: null,
    fetchingKeys: [],
    assetError: null,
    thumbUrls: {},
    thumbFailed: {},
    styleSamples: {},
    styleSamplesLoaded: {},
    styleSamplesLoading: {},

    async loadStyleSamples(styleId, force = false) {
      const state = get()
      if (state.styleSamplesLoading[styleId] || (!force && state.styleSamplesLoaded[styleId])) return
      set((s) => ({ styleSamplesLoading: { ...s.styleSamplesLoading, [styleId]: true } }))
      try {
        const reply = await call<ShootStyleSampleList>(Ipc.shootStylesList, { styleId })
        set((s) => ({
          styleSamples: { ...s.styleSamples, [styleId]: reply.images },
          styleSamplesLoaded: { ...s.styleSamplesLoaded, [styleId]: true },
          styleSamplesLoading: { ...s.styleSamplesLoading, [styleId]: false },
        }))
      } catch {
        set((s) => ({ styleSamplesLoading: { ...s.styleSamplesLoading, [styleId]: false } }))
      }
    },

    async uploadStyleSamples(styleId, paths, replaceImageId) {
      const reply = await call<ShootStyleSampleList>(Ipc.shootStylesUpload, {
        styleId,
        ...(paths.length ? { paths } : {}),
        ...(replaceImageId ? { replaceImageId } : {}),
      })
      set((s) => ({
        styleSamples: { ...s.styleSamples, [styleId]: reply.images },
        styleSamplesLoaded: { ...s.styleSamplesLoaded, [styleId]: true },
      }))
      const reference = get().recipe.styleReference
      if (replaceImageId && reference?.styleId === styleId && reference.imageId === replaceImageId) get().clearStyleReference()
      return reply
    },

    async deleteStyleSample(styleId, imageId) {
      const reply = await call<ShootStyleSampleList>(Ipc.shootStylesDelete, { styleId, imageId })
      set((s) => ({ styleSamples: { ...s.styleSamples, [styleId]: reply.images } }))
      const reference = get().recipe.styleReference
      if (reference?.styleId === styleId && reference.imageId === imageId) get().clearStyleReference()
    },

    async setStyleSampleCover(styleId, imageId) {
      const reply = await call<ShootStyleSampleList>(Ipc.shootStylesCover, { styleId, imageId })
      set((s) => ({ styleSamples: { ...s.styleSamples, [styleId]: reply.images } }))
    },

    async moveStyleSample(styleId, imageId, direction) {
      const reply = await call<ShootStyleSampleList>(Ipc.shootStylesReorder, { styleId, imageId, direction })
      set((s) => ({ styleSamples: { ...s.styleSamples, [styleId]: reply.images } }))
    },

    async selectStyleSample(styleId, imageId) {
      try {
        const reply = await call<ShootStyleImageReply>(Ipc.shootStylesImage, { styleId, imageId })
        const sample = get().styleSamples[styleId]?.find((item) => item.id === imageId)
        const reference: ShootStyleReference = {
          styleId,
          imageId,
          path: reply.path,
          ...(sample?.file ? { file: sample.file } : {}),
          ...(sample?.author ? { author: sample.author } : {}),
          ...(sample?.license ? { license: sample.license } : {}),
        }
        changeRecipe((recipe) => ({
          ...recipe,
          styleIds: recipe.styleIds.includes(styleId) ? recipe.styleIds : [...recipe.styleIds, styleId],
          styleReference: reference,
        }))
        return { ok: true }
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error && error.message ? error.message : '样片文件找不到了，请重新选择一张样片',
        }
      }
    },

    clearStyleReference() {
      changeRecipe((recipe) => {
        if (!recipe.styleReference) return recipe
        const { styleReference: _removed, ...rest } = recipe
        return rest
      })
    },

    setProjectId(projectId) {
      if (!projectId) return
      try {
        localStorage.setItem(PROJECT_STORAGE_KEY, projectId)
      } catch {
        // Keeping it in memory for this session is enough.
      }
      set((state) => ({ projectId, recipe: { ...state.recipe, projectId } }))
    },

    ensureProjectId() {
      const current = get().projectId
      if (current) return Promise.resolve(current)
      // Concurrent thumb/full fetches share one in-flight lookup so they never create duplicate 出片 projects.
      if (!projectPromise) {
        projectPromise = (async () => {
          const projects = await electronStudioClient.listProjects()
          const existing = projects.find((project) => project.name === SHOOT_PROJECT_NAME)
          if (existing) {
            get().setProjectId(existing.id)
            return existing.id
          }
          const created = await electronStudioClient.saveProject({ name: SHOOT_PROJECT_NAME, canvases: [] })
          get().setProjectId(created.id)
          return created.id
        })().finally(() => {
          projectPromise = null
        })
      }
      return projectPromise
    },

    updateRecipe(patch) {
      changeRecipe((recipe) => ({ ...recipe, ...patch }))
    },

    resetDraft() {
      changeRecipe(() => ({ ...defaultShootRecipe(), projectId: get().projectId }))
    },

    addPortrait(asset) {
      if (!canUseAsset(asset)) return
      changeRecipe((recipe) =>
        recipe.portraits.some((item) => assetKeyOf(item) === assetKeyOf(asset))
          ? recipe
          : { ...recipe, portraits: [...recipe.portraits, asset] },
      )
    },

    addOutfit(asset) {
      if (!canUseAsset(asset)) return
      changeRecipe((recipe) =>
        recipe.outfits.some((item) => assetKeyOf(item) === assetKeyOf(asset)) ? recipe : { ...recipe, outfits: [...recipe.outfits, asset] },
      )
    },

    addPose(pose) {
      if (pose.asset && !canUseAsset(pose.asset)) return
      changeRecipe((recipe) =>
        recipe.poses.some((item) => poseKeyOf(item) === poseKeyOf(pose)) ? recipe : { ...recipe, poses: [...recipe.poses, pose] },
      )
    },

    addTextPose(description) {
      const text = description.trim()
      if (!text) return
      get().addPose({ description: text })
    },

    toggleStyle(styleId) {
      changeRecipe((recipe) =>
        withStyleIds(
          recipe,
          recipe.styleIds.includes(styleId) ? recipe.styleIds.filter((id) => id !== styleId) : [...recipe.styleIds, styleId],
        ),
      )
    },

    removeAsset(axis, key) {
      changeRecipe((recipe) =>
        axis === 'portrait'
          ? { ...recipe, portraits: recipe.portraits.filter((asset) => assetKeyOf(asset) !== key) }
          : { ...recipe, outfits: recipe.outfits.filter((asset) => assetKeyOf(asset) !== key) },
      )
    },

    removePose(key) {
      changeRecipe((recipe) => ({ ...recipe, poses: recipe.poses.filter((pose) => poseKeyOf(pose) !== key) }))
    },

    replaceAsset(axis, key, next) {
      if (!canUseAsset(next)) return
      changeRecipe((recipe) =>
        axis === 'portrait'
          ? { ...recipe, portraits: replaceAssetInList(recipe.portraits, key, next) }
          : { ...recipe, outfits: replaceAssetInList(recipe.outfits, key, next) },
      )
    },

    replaceStyle(styleId) {
      const presets = SHOOT_STYLE_PRESETS
      const index = presets.findIndex((preset) => preset.id === styleId)
      if (index < 0) return
      changeRecipe((recipe) => {
        for (let step = 1; step <= presets.length; step += 1) {
          const candidate = presets[(index + step) % presets.length]!
          if (!recipe.styleIds.includes(candidate.id)) {
            return withStyleIds(
              recipe,
              recipe.styleIds.map((id) => (id === styleId ? candidate.id : id)),
            )
          }
        }
        return recipe
      })
    },

    clearAxis(axis) {
      changeRecipe((recipe) => {
        if (axis === 'portrait') return { ...recipe, portraits: [] }
        if (axis === 'outfit') return { ...recipe, outfits: [] }
        if (axis === 'pose') return { ...recipe, poses: [] }
        return withStyleIds(recipe, [])
      })
    },

    async toggleCatalogItem(item) {
      const state = get()
      if (isCatalogItemSelected(state.recipe, item)) {
        changeRecipe((recipe) => removeCatalogItem(recipe, item))
        return 'removed'
      }
      if (!canUseAsset(item)) return 'failed'

      if (item.category === 'style') {
        get().toggleStyle(item.id)
        return 'added'
      }

      const source = sourceOfItem(state.assetIndex, item)
      const ref = assetRefFromItem(item, source)
      if (item.category === 'pose') get().addPose({ asset: ref, description: '' })
      else if (item.category === 'portrait') get().addPortrait(ref)
      else get().addOutfit(ref)

      const assetKey = assetKeyOf(ref)
      set((s) => ({ fetchingKeys: [...s.fetchingKeys.filter((k) => k !== assetKey), assetKey] }))
      void fetchFullIntoRecipe(assetKey, item)
      return 'added'
    },

    async loadAssetIndex(force = false) {
      if (get().assetIndexLoading) return
      set({ assetIndexLoading: true, assetIndexError: null })
      try {
        const reply = await call<ShootAssetIndexResponse>(Ipc.shootAssetIndex, force ? { force: true } : undefined)
        const normalized = normalizeIndexReply(reply)
        set({
          assetIndex: normalized.index,
          assetIndexStale: normalized.stale,
          assetIndexStaleReason: normalized.stale ? (normalized.error ?? null) : null,
          assetIndexFallback: normalized.stale ? (normalized.fallback ?? null) : null,
          assetIndexFetchedAt: normalized.fetchedAt ?? null,
          assetIndexLoading: false,
          thumbFailed: {},
        })
      } catch (error) {
        set({
          assetIndexLoading: false,
          assetIndexError: error instanceof Error ? error.message : '素材库暂时不可用，请稍后再试',
        })
      }
    },

    clearAssetError() {
      set({ assetError: null })
    },

    requestThumbs(items) {
      const state = get()
      let added = false
      for (const item of items) {
        if (!item.sourceId || !item.id) continue
        const key = thumbKeyOf(item.sourceId, item.id)
        if (state.thumbUrls[key] || state.thumbFailed[key]) continue
        if (thumbQueued.has(key) || thumbInFlight.has(key)) continue
        thumbQueued.add(key)
        thumbQueue.push({ sourceId: item.sourceId, assetId: item.id, key })
        added = true
      }
      if (added) drainThumbQueue()
    },

    markThumbFailed(key) {
      set((state) => ({
        thumbFailed: { ...state.thumbFailed, [key]: true },
      }))
    },

    setDrawer(open, axis) {
      set((state) => ({
        drawerOpen: open,
        drawerAxis: axis ?? state.drawerAxis,
        ...(open ? { drawerSearch: '', drawerFacet: null } : {}),
      }))
    },

    setDrawerAxis(axis) {
      set({ drawerAxis: axis, drawerSearch: '', drawerFacet: null })
    },

    setDrawerSearch(search) {
      set({ drawerSearch: search })
    },

    setDrawerFacet(facet) {
      set({ drawerFacet: facet })
    },

    selectBatch(id) {
      set({ selectedBatchId: id })
    },

    addBatch(batch, options) {
      if (options?.alreadySaved) persistedIds.add(batch.id)
      set((state) => ({
        batches: [batch, ...state.batches.filter((item) => item.id !== batch.id)],
        selectedBatchId: batch.id,
      }))
      bumpRevision(batch.id)
      if (!options?.alreadySaved) scheduleSave(batch)
    },

    updateBatch(batchId, change) {
      const current = get().batches.find((batch) => batch.id === batchId)
      if (!current) return
      const next = change(current)
      if (next === current) return
      const stamped = { ...next, updatedAt: new Date().toISOString() }
      bumpRevision(batchId)
      set((state) => ({ batches: state.batches.map((batch) => (batch.id === batchId ? stamped : batch)) }))
      scheduleSave(stamped)
    },

    hydrateBatches(fromMain) {
      for (const batch of fromMain) persistedIds.add(batch.id)
      set((state) => {
        const mainIds = new Set(fromMain.map((batch) => batch.id))
        const localOnly = state.batches.filter((batch) => !mainIds.has(batch.id))
        return {
          batches: [...localOnly, ...fromMain].sort((a, b) => (b.updatedAt ?? b.createdAt).localeCompare(a.updatedAt ?? a.createdAt)),
          selectedBatchId:
            state.selectedBatchId && (localOnly.some((b) => b.id === state.selectedBatchId) || mainIds.has(state.selectedBatchId))
              ? state.selectedBatchId
              : (fromMain[0]?.id ?? state.batches[0]?.id ?? null),
          batchesLoaded: true,
        }
      })
    },

    toggleKept(batchId, taskId) {
      get().updateBatch(batchId, (batch) => updateTask(batch, taskId, (task) => ({ ...task, kept: !task.kept })))
    },

    retryBatchTask(batchId, taskId) {
      get().updateBatch(batchId, (batch) => resume(retryTask(batch, taskId)))
    },

    retryBatchFailed(batchId) {
      get().updateBatch(batchId, (batch) => resume(retryFailed(batch)))
    },

    pauseBatch(batchId) {
      get().updateBatch(batchId, pause)
    },

    resumeBatch(batchId) {
      get().updateBatch(batchId, resume)
    },

    async removeBatch(batchId) {
      set((state) => {
        const batches = state.batches.filter((batch) => batch.id !== batchId)
        return {
          batches,
          selectedBatchId: state.selectedBatchId === batchId ? (batches[0]?.id ?? null) : state.selectedBatchId,
        }
      })
      pendingSaves.delete(batchId)
      persistedIds.delete(batchId)
      try {
        await call(Ipc.shootDelete, { id: batchId })
      } catch (error) {
        // Deleting a batch main never saved is a no-op.
        if (!(error instanceof ApiError && error.code === 'E_NOT_FOUND')) throw error
      }
    },
  }
})

function scheduleSave(batch: ShootBatch): void {
  pendingSaves.set(batch.id, batch)
  if (saveTimer) return
  if (windowStartedAt === null) windowStartedAt = Date.now()
  const wait = Math.max(0, SHOOT_SAVE_THROTTLE_MS - (Date.now() - windowStartedAt))
  saveTimer = setTimeout(() => {
    void flushShootSaves()
  }, wait)
}

function remapBatchIdInStore(localId: string, saved: ShootBatch): void {
  if (localId !== saved.id) {
    revisions.set(saved.id, revisions.get(localId) ?? 0)
    revisions.delete(localId)
    const queued = pendingSaves.get(localId)
    if (queued) {
      pendingSaves.delete(localId)
      pendingSaves.set(saved.id, { ...queued, id: saved.id })
    }
  }
  persistedIds.add(saved.id)
  if (localId !== saved.id) persistedIds.delete(localId)
  useShootStore.setState((s) => ({
    batches: s.batches.map((item) =>
      item.id === localId ? { ...item, id: saved.id, createdAt: saved.createdAt, updatedAt: saved.updatedAt } : item,
    ),
    selectedBatchId: s.selectedBatchId === localId ? saved.id : s.selectedBatchId,
  }))
}

async function sendOneBatchSave(batch: ShootBatch): Promise<void> {
  let saved: ShootBatch
  try {
    saved = await call<ShootBatch>(Ipc.shootSave, toBatchSave(batch))
  } catch (error) {
    if (error instanceof ApiError && error.code === 'E_NOT_FOUND' && persistedIds.has(batch.id)) {
      persistedIds.delete(batch.id)
      saved = await call<ShootBatch>(Ipc.shootSave, toBatchSave(batch))
    } else {
      throw error
    }
  }
  const state = useShootStore.getState()
  if (!state.batches.some((item) => item.id === batch.id)) return
  remapBatchIdInStore(batch.id, saved)
}

/** Sends every throttled `shoot:save` now; exposed so tests and app shutdown can flush. */
export async function flushShootSaves(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  windowStartedAt = null
  if (!pendingSaves.size) return
  const batchItems = [...pendingSaves.values()]
  pendingSaves.clear()

  await Promise.all(
    batchItems.map(async (batch) => {
      try {
        await sendOneBatchSave(batch)
        useShootStore.setState({ saveError: null })
      } catch (error) {
        useShootStore.setState({
          saveError: error instanceof Error ? error.message : '出片进度暂时没有保存上',
        })
      }
    }),
  )
}

/** Total combinations of the live recipe (uncapped, so the combo bar can warn above 64). */
export function combinationTotal(recipe: ShootRecipe): number {
  const styles = new Set(recipe.styleIds.filter((id) => id.trim())).size
  const portraits = new Set(recipe.portraits.map(assetKeyOf)).size
  const outfits = new Set(recipe.outfits.map(assetKeyOf)).size
  const poses = new Set(recipe.poses.filter((pose) => pose.asset || pose.description.trim()).map(poseKeyOf)).size
  return portraits * (outfits || 1) * (poses || 1) * styles * recipe.copies
}
