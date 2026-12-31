import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Ipc } from '@shared/channels'
import type { ShootAssetFetchResult } from '@shared/types'
import { createMockBackend, type MockBackend } from '../../mocks/backend'
import { scenario } from '../../mocks/backend/scenarios'
import { AssetDrawer } from '@renderer/pages/shoot/AssetDrawer'
import { thumbKeyOf } from '@renderer/pages/shoot/assets'
import { useShootStore, whenShootThumbsIdle } from '@renderer/pages/shoot/shootStore'
import { ToastProvider } from '@renderer/components/ui'
import { useApp } from '@renderer/store'

/**
 * A stale index (ADR-0021 offline fallback) is a list whose picture addresses may
 * no longer exist. The drawer must say so, say why, mark failed thumbs as dead
 * addresses instead of "offline", and offer a reload — never silently show
 * placeholder cards as if the catalog were healthy.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = []
  private readonly callback: IntersectionObserverCallback
  private readonly targets = new Set<Element>()
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback
    FakeIntersectionObserver.instances.push(this)
  }
  observe(target: Element): void {
    this.targets.add(target)
  }
  unobserve(target: Element): void {
    this.targets.delete(target)
  }
  disconnect(): void {
    this.targets.clear()
  }
  takeRecords(): IntersectionObserverEntry[] {
    return []
  }
  static triggerAsset(assetId: string): void {
    for (const instance of FakeIntersectionObserver.instances) {
      const match = [...instance.targets].find((el) => el.getAttribute('data-thumb-for') === assetId)
      if (!match) continue
      instance.callback(
        [{ isIntersecting: true, target: match } as unknown as IntersectionObserverEntry],
        instance as unknown as IntersectionObserver,
      )
    }
  }
}

const STALE_ERROR = '素材列表可能过期'
const MOCK_FETCHED_AT = '2026-11-01T00:00:00.000Z'

let backend: MockBackend
let root: Root | null = null
let host: HTMLElement | null = null

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

beforeEach(async () => {
  document.documentElement.dataset.uiAnimation = 'off'
  FakeIntersectionObserver.instances = []
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
  backend = createMockBackend('ready')
  backend.install()
  backend.state.shootIndexStale = true
  backend.state.shootThumbFailIds = ['anhao-portrait-002']
  const settings = { ...scenario('ready').settings, shootSfwOnly: true, shootEnabled: true }
  useApp.setState({ settings, catalog: { ...backend.state.catalog }, jobs: [], ready: true })
  useShootStore.getState().setProjectId('project-shoot')
  useShootStore.setState({
    drawerOpen: true,
    drawerAxis: 'portrait',
    drawerSearch: '',
    thumbUrls: {},
    thumbFailed: {},
    assetError: null,
    assetIndexStaleReason: null,
    assetIndexFetchedAt: null,
  })
  await useShootStore.getState().loadAssetIndex()
})

afterEach(async () => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
  await whenShootThumbsIdle()
  document.documentElement.dataset.uiAnimation = 'system'
})

function mountDrawer(): Document {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => {
    root!.render(createElement(ToastProvider, null, createElement(MemoryRouter, null, createElement(AssetDrawer))))
  })
  return document
}

describe('AssetDrawer stale index notice', () => {
  it('says the list is stale and why, keeps healthy cached thumbs, and marks a failed thumb as a dead address', async () => {
    const store = useShootStore.getState()
    expect(store.assetIndexStale).toBe(true)
    expect(store.assetIndexStaleReason).toBe(STALE_ERROR)
    expect(store.assetIndexFetchedAt).toBe(MOCK_FETCHED_AT)

    const doc = mountDrawer()
    const notice = doc.querySelector<HTMLElement>('[data-stale-notice]')!
    expect(notice).not.toBeNull()
    expect(notice.textContent).toContain('素材列表已过期')
    expect(notice.textContent).toContain(`（${STALE_ERROR}）`)
    // The cached time is shown with the shared date formatter, so the user can tell how old the list is.
    expect(notice.textContent).toMatch(/\d{4} 年 \d{1,2} 月 \d{1,2} 日 \d{2}:\d{2}缓存到本机的旧列表/)
    expect(notice.textContent).toContain('部分图片地址可能已经失效')

    // A picture that is still reachable keeps rendering from the cache: stale is a warning, not a blackout.
    act(() => FakeIntersectionObserver.triggerAsset('anhao-portrait-001'))
    act(() => FakeIntersectionObserver.triggerAsset('anhao-portrait-002'))
    await act(async () => {
      await flush()
      await whenShootThumbsIdle()
    })
    const healthy = doc.querySelector('[data-asset-card="anhao-portrait-001"]')!
    expect(healthy.querySelector('img')).not.toBeNull()
    expect(healthy.textContent).not.toContain('地址可能已失效')

    const dead = doc.querySelector('[data-asset-card="anhao-portrait-002"]')!
    expect(dead.querySelector('img')).toBeNull()
    expect(dead.textContent).toContain('地址可能已失效')
    expect(dead.textContent).not.toContain('离线或未加载')
    expect(useShootStore.getState().thumbUrls[thumbKeyOf('anhao-portraits', 'anhao-portrait-002')]).toBeUndefined()
  })

  it('reloads the index on request and lets a dead thumb recover once main answers a fresh copy', async () => {
    const doc = mountDrawer()
    expect(doc.querySelector('[data-stale-notice]')).not.toBeNull()
    act(() => FakeIntersectionObserver.triggerAsset('anhao-portrait-002'))
    await act(async () => {
      await flush()
      await whenShootThumbsIdle()
    })
    expect(doc.querySelector('[data-asset-card="anhao-portrait-002"]')!.textContent).toContain('地址可能已失效')

    const indexCalls = backend.callsTo(Ipc.shootAssetIndex).length
    const reload = [...doc.querySelectorAll<HTMLButtonElement>('[data-stale-notice] button')].find(
      (button) => button.textContent === '重新加载',
    )!
    expect(reload).toBeTruthy()
    backend.state.shootIndexStale = false
    backend.state.shootThumbFailIds = []
    await act(async () => {
      reload.click()
      await flush()
      await whenShootThumbsIdle()
    })

    expect(backend.callsTo(Ipc.shootAssetIndex).length).toBe(indexCalls + 1)
    expect(doc.querySelector('[data-stale-notice]')).toBeNull()
    expect(useShootStore.getState().assetIndexStale).toBe(false)
    expect(useShootStore.getState().assetIndexStaleReason).toBeNull()
    expect(useShootStore.getState().assetIndexFetchedAt).toBe(MOCK_FETCHED_AT)

    // The card asked again after the reload instead of staying a dead placeholder for the session.
    const recovered = doc.querySelector('[data-asset-card="anhao-portrait-002"]')!
    expect(recovered.querySelector('img')).not.toBeNull()
    expect(recovered.textContent).not.toContain('地址可能已失效')
    expect(useShootStore.getState().thumbFailed[thumbKeyOf('anhao-portraits', 'anhao-portrait-002')]).toBeUndefined()
  })

  it('blames the dead address, not the network, when a full download fails under a stale index', async () => {
    backend.handle(Ipc.shootAssetFetch, async (payload) => {
      const { sourceId, assetId, kind } = payload as { sourceId: string; assetId: string; projectId: string; kind?: 'thumb' | 'full' }
      if ((kind ?? 'thumb') === 'full') throw new Error('HTTP 404')
      const path = `/fixture/data/cache/shoot-assets/thumbs/${sourceId}/${assetId}.jpg`
      return { kind: 'thumb', path, url: `clover://local?path=${encodeURIComponent(path)}`, cached: true } satisfies ShootAssetFetchResult
    })
    const item = backend.state.shootIndex.items.find((entry) => entry.id === 'anhao-portrait-001')!
    expect(await useShootStore.getState().toggleCatalogItem(item)).toBe('added')
    await act(async () => {
      await vi.waitFor(() => expect(useShootStore.getState().fetchingKeys).toHaveLength(0))
    })
    expect(useShootStore.getState().assetError).toBe('素材下载失败：素材列表已过期，这张图的地址可能已失效')
    expect(useShootStore.getState().recipe.portraits).toHaveLength(0)
  })
})
