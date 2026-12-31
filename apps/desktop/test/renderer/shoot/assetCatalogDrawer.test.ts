import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Ipc } from '@shared/channels'
import type { ShootAssetIndex, ShootAssetIndexItem } from '@shared/types'
import { createMockBackend, shootIndexFixture, type MockBackend } from '../../mocks/backend'
import { scenario } from '../../mocks/backend/scenarios'
import { AssetDrawer } from '@renderer/pages/shoot/AssetDrawer'
import { CATALOG_PAGE_SIZE } from '@renderer/pages/shoot/catalog'
import { useShootStore, whenShootThumbsIdle } from '@renderer/pages/shoot/shootStore'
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
  static triggerLoadMore(): boolean {
    for (const instance of FakeIntersectionObserver.instances) {
      const match = [...instance.targets].find((el) => el.hasAttribute('data-load-more'))
      if (!match) continue
      instance.callback(
        [{ isIntersecting: true, target: match } as unknown as IntersectionObserverEntry],
        instance as unknown as IntersectionObserver,
      )
      return true
    }
    return false
  }
}

function portraitItem(n: number): ShootAssetIndexItem {
  const id = `p-${String(n).padStart(3, '0')}`
  const hairLength = n % 2 === 0 ? '长发' : '短发'
  const section = n % 3 === 0 ? '造型氛围' : '正脸参考'
  const hairstyle = n % 5 === 0 ? '空气刘海' : '标准基础款'
  return {
    id,
    sourceId: 'anhao-portraits',
    name: `人像 ${n}`,
    category: 'portrait',
    thumb: `https://assets.shoot.test/portraits/${id}-thumb.jpg`,
    full: `https://assets.shoot.test/portraits/${id}-full.png`,
    author: 'ギア (@giaaibusi)',
    license: 'CC0-1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: `https://ai-pose-gallery.anhao.app/portraits#${id}`,
    rating: 'sfw',
    tags: ['人像', section, hairLength, hairstyle],
    nsfw: false,
    attribution: false,
    attributionNote: 'CC0',
    createdAt: '2026-12-31',
    facets: { hairLength: [hairLength], section: [section], hairstyle: [hairstyle] },
  }
}

function largeIndex(count: number): ShootAssetIndex {
  const base = shootIndexFixture()
  return {
    ...base,
    items: Array.from({ length: count }, (_, i) => portraitItem(i + 1)),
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
    drawerFacet: null,
    thumbUrls: {},
    thumbFailed: {},
    assetError: null,
    assetIndex: null,
    assetIndexStale: false,
    assetIndexStaleReason: null,
    assetIndexFallback: null,
  })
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

function countText(doc: Document): string {
  return doc.querySelector('[data-asset-count]')?.textContent ?? ''
}

describe('AssetDrawer full catalog facets, paging and fallback notice', () => {
  it('renders 60 cards first, shows total/shown counts and loads the next batch on scroll sentinel', async () => {
    backend.state.shootIndex = largeIndex(130)
    await useShootStore.getState().loadAssetIndex()
    const doc = mountDrawer()

    expect(doc.querySelectorAll('[data-asset-card]')).toHaveLength(CATALOG_PAGE_SIZE)
    expect(countText(doc)).toBe('共 130 条 / 已显示 60 条')
    expect(doc.querySelector('[data-asset-card="p-130"]')).toBeNull()
    expect(doc.querySelector('[data-load-more]')).not.toBeNull()

    // Secondary-category chips come from real facet fields and carry counts.
    const shortChip = doc.querySelector<HTMLButtonElement>('[data-facet-dim="hairLength"][data-facet-value="短发"]')!
    expect(shortChip).not.toBeNull()
    expect(shortChip.textContent).toContain('短发')
    expect(shortChip.textContent).toContain('65')

    act(() => {
      FakeIntersectionObserver.triggerLoadMore()
    })
    await act(async () => flush())
    expect(doc.querySelectorAll('[data-asset-card]')).toHaveLength(120)
    expect(countText(doc)).toBe('共 130 条 / 已显示 120 条')

    act(() => {
      FakeIntersectionObserver.triggerLoadMore()
    })
    await act(async () => flush())
    expect(doc.querySelectorAll('[data-asset-card]')).toHaveLength(130)
    expect(countText(doc)).toBe('共 130 条 / 已显示 130 条')
    expect(doc.querySelector('[data-load-more]')).toBeNull()
  })

  it('applies a secondary-category chip together with the search query and resets paging', async () => {
    backend.state.shootIndex = largeIndex(130)
    await useShootStore.getState().loadAssetIndex()
    const doc = mountDrawer()

    act(() => {
      FakeIntersectionObserver.triggerLoadMore()
    })
    await act(async () => flush())
    expect(doc.querySelectorAll('[data-asset-card]')).toHaveLength(120)

    // Clicking a facet resets to the first page and narrows the total count.
    act(() => {
      doc.querySelector<HTMLButtonElement>('[data-facet-dim="hairLength"][data-facet-value="短发"]')!.click()
    })
    await act(async () => flush())
    expect(doc.querySelectorAll('[data-asset-card]')).toHaveLength(CATALOG_PAGE_SIZE)
    expect(countText(doc)).toBe('共 65 条 / 已显示 60 条')
    expect(doc.querySelector('[data-asset-card="p-001"]')).not.toBeNull()
    expect(doc.querySelector('[data-asset-card="p-002"]')).toBeNull()

    // Search query stacks on top of the facet.
    act(() => {
      useShootStore.getState().setDrawerSearch('空气刘海')
    })
    await act(async () => flush())
    const cards = [...doc.querySelectorAll('[data-asset-card]')].map((el) => el.getAttribute('data-asset-card'))
    expect(cards.length).toBeGreaterThan(0)
    expect(cards.every((id) => Number(id!.slice(2)) % 5 === 0 && Number(id!.slice(2)) % 2 === 1)).toBe(true)
    expect(countText(doc)).toMatch(/^共 \d+ 条 \/ 已显示 \d+ 条$/)

    // Clearing the facet keeps the search result.
    act(() => {
      doc.querySelector<HTMLButtonElement>('[data-facet-all]')!.click()
    })
    await act(async () => flush())
    expect(countText(doc)).toBe('共 26 条 / 已显示 26 条')
  })

  it('explains the bundled 26-entry offline fallback with a retry that calls main with force', async () => {
    backend.state.shootIndex = { ...shootIndexFixture(), items: [portraitItem(1), portraitItem(2)] }
    backend.state.shootIndexStale = true
    backend.state.shootIndexFallback = 'bundled'
    await useShootStore.getState().loadAssetIndex()
    const doc = mountDrawer()

    const notice = doc.querySelector<HTMLElement>('[data-bundled-notice]')!
    expect(notice).not.toBeNull()
    expect(notice.textContent).toContain('随包自带的 26 条兜底素材')
    expect(notice.textContent).toContain('不代表素材库只有这么多')
    expect(notice.textContent).toContain('素材列表可能过期')
    // Never a blank grid: the bundled entries still render.
    expect(doc.querySelectorAll('[data-asset-card]').length).toBe(2)

    const retry = [...notice.querySelectorAll('button')].find((button) => button.textContent === '重试')!
    expect(retry).toBeTruthy()
    backend.state.shootIndexStale = false
    backend.state.shootIndexFallback = undefined
    const callsBefore = backend.callsTo(Ipc.shootAssetIndex).length
    await act(async () => {
      retry.click()
      await flush()
    })
    expect(backend.callsTo(Ipc.shootAssetIndex).length).toBe(callsBefore + 1)
    expect(backend.callsTo(Ipc.shootAssetIndex).at(-1)).toEqual({ force: true })
    expect(doc.querySelector('[data-bundled-notice]')).toBeNull()
    expect(useShootStore.getState().assetIndexStale).toBe(false)
    expect(useShootStore.getState().assetIndexFallback).toBeNull()
  })
})
