import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Ipc } from '@shared/channels'
import {
  DEFAULT_STYLE_PRESET_ID,
  expandRecipe,
  shootBatchSaveSchema,
  shootBatchSchema,
  startBatch,
  type ShootAssetRef,
} from '@shared/shoot'
import type { ShootAssetIndexItem } from '@shared/types'
import { createMockBackend, type MockBackend } from '../../mocks/backend'
import { scenario } from '../../mocks/backend/scenarios'
import { normalizeIndexReply } from '@renderer/pages/shoot/assets'
import {
  SHOOT_SAVE_THROTTLE_MS,
  combinationTotal,
  defaultShootRecipe,
  flushShootSaves,
  useShootStore,
} from '@renderer/pages/shoot/shootStore'
import { useApp } from '@renderer/store'

const portraitA: ShootAssetRef = { sourceId: 'anhao-portraits', assetId: 'p-extra', name: '林', rating: 'sfw' }
const outfitA: ShootAssetRef = { sourceId: 'curated-outfits', assetId: 'o-extra-a', name: '旗袍', rating: 'sfw' }
const outfitB: ShootAssetRef = { sourceId: 'curated-outfits', assetId: 'o-extra-b', name: '牛仔', rating: 'sfw' }

let backend: MockBackend

function resetStore(): void {
  useShootStore.setState({
    recipe: {
      projectId: 'project-shoot',
      portraits: [],
      outfits: [],
      poses: [],
      styleIds: [DEFAULT_STYLE_PRESET_ID],
      copies: 1,
      draft: true,
      size: { width: 832, height: 832 },
      portraitStrength: 1,
      extraPrompt: '',
    },
    projectId: 'project-shoot',
    batches: [],
    selectedBatchId: null,
    batchesLoaded: false,
    saveError: null,
    fetchingKeys: [],
    assetError: null,
    assetIndex: null,
    assetIndexStale: false,
  })
}

beforeEach(() => {
  vi.useRealTimers()
  backend = createMockBackend('ready')
  backend.install()
  useApp.setState({ settings: { ...scenario('ready').settings, shootSfwOnly: true } })
  useShootStore.getState().setProjectId('project-shoot')
  resetStore()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('shootStore', () => {
  it('defaults to the standard recipe: 20 steps / CFG 3 / 832x1216 portrait, draft off', () => {
    const recipe = defaultShootRecipe()
    expect(recipe.draft).toBe(false)
    expect(recipe.size).toEqual({ width: 832, height: 1216 })
    const expanded = expandRecipe({ ...recipe, portraits: [portraitA] })
    expect(expanded.tasks[0]!.request.steps).toBe(20)
    expect(expanded.tasks[0]!.request.cfg).toBe(3)
    expect(expanded.tasks[0]!.request.width).toBe(832)
    expect(expanded.tasks[0]!.request.height).toBe(1216)
  })

  it('expands 1 portrait x 2 outfits x 2 styles into 4 tasks and defaults to the first style preset', () => {
    expect(useShootStore.getState().recipe.styleIds).toEqual([DEFAULT_STYLE_PRESET_ID])
    const store = useShootStore.getState()
    store.addPortrait(portraitA)
    store.addPortrait(portraitA)
    store.addOutfit(outfitA)
    store.addOutfit(outfitB)
    store.toggleStyle('anime')
    store.toggleStyle('cyberpunk')
    store.toggleStyle('cyberpunk')

    const recipe = useShootStore.getState().recipe
    expect(recipe.portraits).toHaveLength(1)
    expect(combinationTotal(recipe)).toBe(4)
    const expanded = expandRecipe(recipe)
    expect(expanded.tasks).toHaveLength(4)
    expect(expanded.problems).toEqual([])
  })

  it('throttles shoot:save, omits id on the first save and reuses the main-assigned id on later saves', async () => {
    vi.useFakeTimers()
    const draft = useShootStore.getState().recipe
    const batch = startBatch({ ...draft, portraits: [portraitA] }, { id: 'local-draft-id' })
    useShootStore.getState().addBatch(batch)
    expect(backend.callsTo(Ipc.shootSave)).toHaveLength(0)

    for (let i = 0; i < 4; i += 1) {
      useShootStore.getState().updateBatch('local-draft-id', (current) => ({ ...current, title: `第 ${i} 次修改` }))
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(backend.callsTo(Ipc.shootSave)).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(SHOOT_SAVE_THROTTLE_MS)
    const firstCall = backend.callsTo(Ipc.shootSave)[0] as Record<string, unknown>
    expect('id' in firstCall).toBe(false)
    expect(shootBatchSaveSchema.safeParse(firstCall).success).toBe(true)

    const mainId = useShootStore.getState().batches[0]!.id
    expect(mainId).toBe(backend.state.shoot[0]!.id)

    useShootStore.getState().toggleKept(mainId, batch.tasks[0]!.id)
    await flushShootSaves()
    const laterCalls = backend.callsTo(Ipc.shootSave)
    expect((laterCalls.at(-1) as Record<string, unknown>)['id']).toBe(mainId)
    expect(backend.state.shoot).toHaveLength(1)
    expect(backend.state.shoot[0]!.tasks.find((task) => task.id === batch.tasks[0]!.id)?.kept).toBe(true)
    expect(shootBatchSchema.safeParse(backend.state.shoot[0]).success).toBe(true)
  })

  it('fetches full pictures on remote pick, records localPath and credit, and reverts failed downloads', async () => {
    await useShootStore.getState().loadAssetIndex()
    const index = useShootStore.getState().assetIndex!
    expect(index.sources.length).toBeGreaterThanOrEqual(2)
    const item = index.items.find((entry) => entry.id === 'anhao-portrait-001')!

    await expect(useShootStore.getState().toggleCatalogItem(item)).resolves.toBe('added')
    await vi.waitFor(() => {
      expect(useShootStore.getState().recipe.portraits[0]?.localPath).toContain('/fixture/projects/project-shoot/assets/')
    })
    expect(useShootStore.getState().recipe.portraits[0]!.credit).toMatchObject({ source: 'anhao 人像库' })
    expect(useShootStore.getState().fetchingKeys).toEqual([])

    await expect(useShootStore.getState().toggleCatalogItem(item)).resolves.toBe('removed')
    expect(useShootStore.getState().recipe.portraits).toHaveLength(0)

    // An item main cannot find fails shoot:asset-fetch and is removed again.
    const missingItem: ShootAssetIndexItem = { ...item, id: 'missing-from-index', name: '下架素材' }
    await expect(useShootStore.getState().toggleCatalogItem(missingItem)).resolves.toBe('added')
    await vi.waitFor(() => {
      expect(useShootStore.getState().assetError).toBe('素材下载失败，请检查网络')
      expect(useShootStore.getState().recipe.portraits).toHaveLength(0)
    })

    // r18 items stay out while 安全模式 is on and can be picked once it is off.
    const r18Item: ShootAssetIndexItem = { ...item, id: 'r18-demo', rating: 'r18', nsfw: true }
    await expect(useShootStore.getState().toggleCatalogItem(r18Item)).resolves.toBe('failed')
    expect(useShootStore.getState().recipe.portraits).toHaveLength(0)
  })

  it('unwraps ShootAssetIndexResponse and marks stale offline copies', () => {
    const index = backend.state.shootIndex
    const okReply = normalizeIndexReply({ index, stale: false, fetchedAt: index.updatedAt })
    expect(okReply.stale).toBe(false)
    expect(okReply.fetchedAt).toBe(index.updatedAt)
    expect(okReply.index.items[0]!.category).toBe('portrait')

    const staleReply = normalizeIndexReply({ index, stale: true, fetchedAt: index.updatedAt, error: '网络不可用' })
    expect(staleReply.stale).toBe(true)
    expect(staleReply.error).toBe('网络不可用')
    expect(staleReply.fetchedAt).toBe(index.updatedAt)

    // A bare index (tests, older main) has no wrapper: nothing to show as time or reason.
    expect(normalizeIndexReply(index).fetchedAt).toBeUndefined()
  })
})
