import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Ipc } from '@shared/channels'
import { startBatch, type ShootTask } from '@shared/shoot'
import type { ShootAssetFetchResult } from '@shared/types'
import { createMockBackend, type MockBackend } from '../../mocks/backend'
import { scenario } from '../../mocks/backend/scenarios'
import { AssetDrawer } from '@renderer/pages/shoot/AssetDrawer'
import { TaskCard } from '@renderer/pages/shoot/TaskCard'
import { retryCountdownSeconds } from '@renderer/pages/shoot/logic'
import { SHOOT_THUMB_CONCURRENCY, useShootStore, whenShootThumbsIdle } from '@renderer/pages/shoot/shootStore'
import { createShootQueueRunner, type ShootQueueRunner } from '@renderer/pages/shoot/useShootQueue'
import { thumbKeyOf } from '@renderer/pages/shoot/assets'
import { ToastProvider } from '@renderer/components/ui'
import { useApp } from '@renderer/store'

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
  triggerAssetGlobally(assetId: string): void {
    const match = [...this.targets].find((el) => el.getAttribute('data-thumb-for') === assetId)
    if (!match) return
    this.callback(
      [{ isIntersecting: true, target: match } as unknown as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    )
  }

  static triggerAsset(assetId: string): void {
    for (const instance of FakeIntersectionObserver.instances) instance.triggerAssetGlobally(assetId)
  }
}

let backend: MockBackend
let root: Root | null = null
let host: HTMLElement | null = null

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

beforeEach(async () => {
  vi.useRealTimers()
  document.documentElement.dataset.uiAnimation = 'off'
  FakeIntersectionObserver.instances = []
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
  backend = createMockBackend('ready')
  backend.install()
  const settings = { ...scenario('ready').settings, shootSfwOnly: true, shootEnabled: true }
  useApp.setState({ settings, catalog: { ...backend.state.catalog }, jobs: [], ready: true })
  useShootStore.getState().setProjectId('project-shoot')
  useShootStore.setState({
    recipe: {
      projectId: 'project-shoot',
      portraits: [],
      outfits: [],
      poses: [],
      styleIds: ['realistic'],
      copies: 1,
      draft: true,
      size: { width: 832, height: 832 },
      extraPrompt: '',
    },
    projectId: 'project-shoot',
    drawerOpen: true,
    drawerAxis: 'portrait',
    drawerSearch: '',
    thumbUrls: {},
    thumbFailed: {},
    assetError: null,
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

function mountTaskCard(batchTask: Partial<ShootTask>, runner: ShootQueueRunner): HTMLElement {
  const batch = startBatch(
    {
      projectId: 'project-shoot',
      portraits: [{ sourceId: 's', assetId: 'p', name: '人像', localPath: '/a.png', rating: 'sfw' }],
      outfits: [],
      poses: [],
      styleIds: ['realistic'],
      copies: 1,
      draft: true,
      size: { width: 832, height: 832 },
      extraPrompt: '',
    },
    { id: 'batch-ui' },
  )
  const task = { ...batch.tasks[0]!, ...batchTask, id: batch.tasks[0]!.id }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => {
    root!.render(
      createElement(ToastProvider, null, createElement(MemoryRouter, null, createElement(TaskCard, { batch, task, gallery: [], runner }))),
    )
  })
  return host
}

describe('AssetDrawer cached thumbnails via main', () => {
  it('fetches thumbs lazily through kind:thumb and renders only clover:// URLs, never item.thumb', async () => {
    const doc = mountDrawer()
    // Nothing fetches until a card enters the viewport.
    expect(backend.callsTo(Ipc.shootAssetFetch).filter((payload) => (payload as { kind?: string }).kind === 'thumb')).toEqual([])
    // Several portrait cards are registered with IntersectionObserver (offscreen items exist).
    const portraitIds = backend.state.shootIndex.items.filter((item) => item.category === 'portrait').map((item) => item.id)
    expect(portraitIds.length).toBeGreaterThan(0)

    // Make only the first two cards intersect.
    act(() => {
      FakeIntersectionObserver.triggerAsset(portraitIds[0]!)
      if (portraitIds[1]) FakeIntersectionObserver.triggerAsset(portraitIds[1])
    })
    await act(async () => {
      await flush()
      await whenShootThumbsIdle()
    })

    const thumbCalls = backend.callsTo(Ipc.shootAssetFetch).filter((payload) => (payload as { kind?: string }).kind === 'thumb') as Array<{
      sourceId: string
      assetId: string
      kind: string
    }>
    expect(thumbCalls.map((call) => call.assetId).sort()).toEqual([portraitIds[0], ...(portraitIds[1] ? [portraitIds[1]] : [])].sort())

    const card1 = doc.querySelector(`[data-asset-card="${portraitIds[0]}"]`)!
    const img = card1.querySelector('img')
    expect(img).not.toBeNull()
    expect(img!.getAttribute('src')!.startsWith('clover://local')).toBe(true)
    expect(card1.innerHTML).not.toContain('https://assets.shoot.test')

    // Every rendered drawer <img> is a local cached URL, and repeated visibility never refetches.
    const allImgs = [...doc.querySelectorAll('dialog img')]
    expect(allImgs.length).toBeGreaterThanOrEqual(1)
    for (const image of allImgs) expect(image.getAttribute('src')!).not.toMatch(/^https?:/)
    const callsBefore = thumbCalls.length
    act(() => useShootStore.getState().requestThumbs([{ sourceId: 'anhao-portraits', id: portraitIds[0]! }]))
    await act(async () => whenShootThumbsIdle())
    expect(backend.callsTo(Ipc.shootAssetFetch).filter((payload) => (payload as { kind?: string }).kind === 'thumb').length).toBe(
      callsBefore,
    )
  })

  it('limits concurrent thumb fetches and renders a placeholder (no remote fallback) on failure', async () => {
    let active = 0
    let maxActive = 0
    const failIds = new Set<string>(['anhao-portrait-002'])
    backend.handle(Ipc.shootAssetFetch, async (payload) => {
      const { sourceId, assetId } = payload as { sourceId: string; assetId: string; kind: string }
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 20))
      active -= 1
      if (failIds.has(assetId)) throw new Error('host is not in allowedHosts')
      return {
        kind: 'thumb',
        path: `/fixture/data/cache/shoot-assets/${sourceId}-${assetId}.jpg`,
        url: `clover://local?path=${encodeURIComponent(`/fixture/data/cache/shoot-assets/${sourceId}-${assetId}.jpg`)}`,
        cached: false,
      } satisfies ShootAssetFetchResult
    })

    // Request eight thumbs through the store queue directly to measure concurrency cap.
    const extraIds = Array.from({ length: 8 }, (_, i) => `extra-${i}`)
    act(() => useShootStore.getState().requestThumbs(extraIds.map((id) => ({ sourceId: 'anhao-portraits', id }))))
    await act(async () => whenShootThumbsIdle())
    expect(maxActive).toBeGreaterThan(1)
    expect(maxActive).toBeLessThanOrEqual(SHOOT_THUMB_CONCURRENCY)

    // Drawer fetch for a rejected item shows placeholder and never renders item.thumb.
    useShootStore.setState({
      assetIndex: {
        ...useShootStore.getState().assetIndex!,
        items: [
          {
            id: 'anhao-portrait-002',
            sourceId: 'anhao-portraits',
            name: '被拒人像',
            category: 'portrait',
            thumb: 'https://evil-not-allowed.test/2.jpg',
            full: 'https://evil-not-allowed.test/2-full.jpg',
            author: 'x',
            license: 'CC0-1.0',
            licenseUrl: 'https://example.test',
            sourceUrl: 'https://example.test',
            rating: 'sfw',
            tags: [],
            nsfw: false,
            attribution: false,
            attributionNote: '',
            createdAt: '2026-12-31',
          },
        ],
      },
    })
    const doc = mountDrawer()
    act(() => {
      FakeIntersectionObserver.triggerAsset('anhao-portrait-002')
    })
    await act(async () => {
      await flush()
      await whenShootThumbsIdle()
    })
    const card = doc.querySelector('[data-asset-card="anhao-portrait-002"]')!
    expect(card.querySelector('img')).toBeNull()
    expect(card.textContent).toContain('离线或未加载')
    expect(useShootStore.getState().thumbUrls[thumbKeyOf('anhao-portraits', 'anhao-portrait-002')]).toBeUndefined()
  })
})

describe('TaskCard retry countdown and portraitStrength request', () => {
  it('computes retry seconds clamped to the batchPolicy backoff interval', () => {
    const now = Date.parse('2026-12-31T03:00:00.000Z')
    expect(retryCountdownSeconds({ attempts: 1, retryAt: new Date(now + 15_000).toISOString() }, now)).toBe(15)
    // Stale baseline or far-off retryAt can never exceed the scheduled 15s backoff.
    expect(retryCountdownSeconds({ attempts: 1, retryAt: new Date(now + 15_000).toISOString() }, now - 64_000)).toBe(15)
    expect(retryCountdownSeconds({ attempts: 1, retryAt: new Date(now + 79_000).toISOString() }, now)).toBe(15)
    // Attempt 2 uses retryDelay(2) = 30 s; elapsed countdown never dips below 1.
    expect(retryCountdownSeconds({ attempts: 2, retryAt: new Date(now + 79_000).toISOString() }, now)).toBe(30)
    expect(retryCountdownSeconds({ attempts: 1, retryAt: new Date(now - 5_000).toISOString() }, now)).toBe(1)
  })

  it('paints the exact countdown on the first render after switching into waiting', () => {
    const t0 = Date.parse('2026-12-31T03:00:00.000Z')
    const spy = vi.spyOn(Date, 'now').mockReturnValue(t0)
    const runner = createShootQueueRunner()
    // Mount as running at t0 (old code captured nowMs here); 64 seconds later it enters waiting.
    mountTaskCard({ state: 'running', jobId: 'job-1', attempts: 0 }, runner)
    spy.mockReturnValue(t0 + 64_000)
    const batch = startBatch(
      {
        projectId: 'project-shoot',
        portraits: [{ sourceId: 's', assetId: 'p', name: '人像', localPath: '/a.png', rating: 'sfw' }],
        outfits: [],
        poses: [],
        styleIds: ['realistic'],
        copies: 1,
        draft: true,
        size: { width: 832, height: 832 },
        extraPrompt: '',
      },
      { id: 'batch-ui' },
    )
    const waitingTask: ShootTask = {
      ...batch.tasks[0]!,
      state: 'waiting',
      attempts: 1,
      jobId: undefined,
      retryAt: new Date(t0 + 64_000 + 15_000).toISOString(),
    }
    act(() => {
      root!.render(
        createElement(
          ToastProvider,
          null,
          createElement(MemoryRouter, null, createElement(TaskCard, { batch, task: waitingTask, gallery: [], runner })),
        ),
      )
    })
    const text = host!.textContent ?? ''
    expect(text).toContain('15 秒后重试')
    expect(text).not.toContain('79 秒后重试')
  })
})
