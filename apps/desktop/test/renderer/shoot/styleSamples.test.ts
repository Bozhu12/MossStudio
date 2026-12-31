import { beforeEach, describe, expect, it } from 'vitest'
import type { ShootStyleSample } from '@shared/types'
import { createMockBackend, shootIndexFixture, type MockBackend } from '../../mocks/backend'
import {
  mergeStyleSamples,
  remoteStyleItemsForPreset,
  reanchorStyleSampleIndex,
  stepStyleSampleIndex,
  styleSampleThumbSrc,
} from '@renderer/pages/shoot/styleSamples'
import { useShootStore } from '@renderer/pages/shoot/shootStore'

function localSample(id: string): ShootStyleSample {
  return {
    id,
    file: `images/${id}.png`,
    source: 'generated',
    author: 'engine',
    license: 'CC0-1.0',
    createdAt: '2026-12-31',
    path: `/data/shoot/styles/realistic/images/${id}.png`,
    url: `clover://local?path=${encodeURIComponent(`/data/shoot/styles/realistic/images/${id}.png`)}`,
  }
}

let backend: MockBackend

beforeEach(() => {
  backend = createMockBackend('ready')
  backend.install()
  useShootStore.setState({
    styleSamples: {},
    styleSamplesLoaded: {},
    styleSamplesLoading: {},
    assetIndex: null,
    thumbUrls: {},
    thumbFailed: {},
  })
})

describe('style sample view helpers', () => {
  it('merges local manifest samples first and remote style index entries with attribution', () => {
    const index = shootIndexFixture()
    index.items.push({
      id: 'realistic',
      sourceId: 'anhao-portraits',
      name: '写实参考',
      category: 'style',
      thumb: 'https://assets.shoot.test/style/realistic-thumb.jpg',
      full: 'https://assets.shoot.test/style/realistic-full.png',
      author: 'anhao',
      license: 'CC0-1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      sourceUrl: 'https://ai-pose-gallery.anhao.app/style/realistic',
      rating: 'sfw',
      tags: ['style'],
      nsfw: false,
      attribution: false,
      attributionNote: ' courtesy credit',
      createdAt: '2026-12-31',
    })
    const views = mergeStyleSamples([localSample('img-0001')], remoteStyleItemsForPreset(index, 'realistic', '写实人像写真', true), index)
    expect(views.map((view) => view.key)).toEqual(['local:img-0001', 'remote:anhao-portraits:realistic'])
    expect(styleSampleThumbSrc(views[0]!, {})).toContain('clover://')
    expect(styleSampleThumbSrc(views[1]!, {})).toBeUndefined()
    const cached = { 'anhao-portraits/realistic': 'clover://local?path=thumb.png' }
    expect(styleSampleThumbSrc(views[1]!, cached)).toBe('clover://local?path=thumb.png')
    expect(views[1]).toMatchObject({ author: 'anhao', license: 'CC0-1.0' })
  })

  it('hides r18 remote style entries while safe mode applies', () => {
    const index = shootIndexFixture()
    const base = { ...index.items[0]!, category: 'style' as const, tags: ['realistic'] }
    index.items = [
      { ...base, id: 'realistic-sfw', rating: 'sfw', nsfw: false },
      { ...base, id: 'realistic-r18', rating: 'r18', nsfw: true },
    ]
    expect(remoteStyleItemsForPreset(index, 'realistic', '写实人像写真', false).map((item) => item.id)).toEqual(['realistic-sfw'])
    expect(remoteStyleItemsForPreset(index, 'realistic', '写实人像写真', true)).toHaveLength(2)
  })

  it('wraps lightbox index steps and re-anchors the current image after edits', () => {
    expect(stepStyleSampleIndex(19, 1, 20)).toBe(0)
    expect(stepStyleSampleIndex(0, -1, 20)).toBe(19)
    expect(stepStyleSampleIndex(0, 1, 0)).toBe(0)
    const items = mergeStyleSamples([localSample('a'), localSample('b'), localSample('c')], [], null)
    expect(reanchorStyleSampleIndex(items, 'local:c', 0)).toBe(2)
    expect(reanchorStyleSampleIndex(items.slice(0, 2), 'local:c', 2)).toBe(1)
  })
})

describe('shootStore style sample actions', () => {
  it('loads once, uploads (immediately visible), sets cover, reorders and deletes', async () => {
    backend.state.shootStyles.realistic = [localSample('img-0001'), localSample('img-0002')]
    const store = useShootStore.getState()

    await store.loadStyleSamples('realistic')
    await store.loadStyleSamples('realistic')
    expect(backend.callsTo('shoot:styles-list')).toHaveLength(1)
    expect(useShootStore.getState().styleSamples.realistic?.map((s) => s.id)).toEqual(['img-0001', 'img-0002'])

    backend.state.pickedImages = ['/fixture/uploads/new-photo.png']
    const uploaded = await useShootStore.getState().uploadStyleSamples('realistic', [])
    expect(uploaded.images).toHaveLength(3)
    expect(useShootStore.getState().styleSamples.realistic).toHaveLength(3)

    const lastId = uploaded.images.at(-1)!.id
    await useShootStore.getState().setStyleSampleCover('realistic', lastId)
    expect(useShootStore.getState().styleSamples.realistic?.[0]?.id).toBe(lastId)

    await useShootStore.getState().moveStyleSample('realistic', lastId, 'down')
    expect(useShootStore.getState().styleSamples.realistic?.[1]?.id).toBe(lastId)

    await useShootStore.getState().deleteStyleSample('realistic', lastId)
    expect(useShootStore.getState().styleSamples.realistic?.some((s) => s.id === lastId)).toBe(false)
    expect(backend.state.shootStyles.realistic?.some((s) => s.id === lastId)).toBe(false)
  })
})
