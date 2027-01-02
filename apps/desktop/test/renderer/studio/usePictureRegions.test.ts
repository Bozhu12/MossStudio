import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Ipc } from '@shared/channels'
import type { GbcParseResult } from '@shared/gbc'
import { canvas } from './fixtures'

const call = vi.hoisted(() => vi.fn())
const onEvent = vi.hoisted(() => vi.fn(() => () => undefined))
const toastPush = vi.hoisted(() => vi.fn())
const navigate = vi.hoisted(() => vi.fn())
const settingsState = { gbcEnabled: true, gbcVersionId: 'v1' }

vi.mock('@renderer/lib/api', () => ({ call, onEvent }))
vi.mock('@renderer/lib/gbc', () => ({ useGbcState: () => ({ blocker: null }) }))
vi.mock('@renderer/store', () => {
  const useApp = Object.assign((select: (state: { settings: typeof settingsState }) => unknown) => select({ settings: settingsState }), {
    getState: () => ({ settings: settingsState }),
  })
  return { useApp }
})
vi.mock('@renderer/components/ui', () => ({ useToast: () => ({ push: toastPush }) }))
vi.mock('@renderer/components/common/ProviderDialog', () => ({
  useModelGate: () => ({ require: (_options: unknown, run: () => void) => run(), dialog: null }),
}))
vi.mock('react-router-dom', () => ({ useNavigate: () => navigate }))

import { settingsFrom } from '@renderer/pages/studio/canvases'
import { usePictureRegions } from '@renderer/pages/studio/usePictureRegions'

type Access = Parameters<typeof usePictureRegions>[0]

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

let root: Root | null = null

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function mountAccess(initial: { sessionKey: number; copying: boolean; canvases: ReturnType<typeof canvas>[] }) {
  let current = { ...initial, canvasesRef: { current: initial.canvases } }
  const setCanvases = vi.fn((next: unknown) => {
    const resolved =
      typeof next === 'function' ? (next as (prev: unknown[]) => unknown[])(current.canvasesRef.current) : (next as unknown[])
    current = {
      ...current,
      canvases: resolved as ReturnType<typeof canvas>[],
      canvasesRef: { current: resolved as ReturnType<typeof canvas>[] },
    }
    return resolved
  })
  const updateCanvas = vi.fn()
  const select = vi.fn()
  const sessionRef = { current: initial.sessionKey }
  let api: ReturnType<typeof usePictureRegions> | null = null
  function Probe({ project }: { project: Access }): null {
    api = usePictureRegions(project, {
      latestSettings: () => settingsFrom(sourceCanvas),
      reveal: () => undefined,
    })
    return null
  }
  const sourceCanvas = canvas({
    id: 'image-1',
    kind: 'image',
    imagePath: '/img/source.png',
    imageSize: { width: 1024, height: 1024 },
  })
  const makeProject = (patch: Partial<{ sessionKey: number; copying: boolean; canvases: ReturnType<typeof canvas>[] }> = {}): Access => {
    if (patch.sessionKey !== undefined) sessionRef.current = patch.sessionKey
    return {
      sessionKey: patch.sessionKey ?? current.sessionKey,
      copying: patch.copying ?? current.copying,
      sessionRef,
      canvases: patch.canvases ?? current.canvasesRef.current,
      canvasesRef: { current: patch.canvases ?? current.canvasesRef.current },
      setCanvases,
      updateCanvas,
      select,
    } as unknown as Access
  }
  root = createRoot(document.createElement('div'))
  const render = async (project: Access): Promise<void> => {
    await act(async () => {
      root!.render(createElement(Probe, { project }))
    })
  }
  await render(makeProject())
  return {
    api: () => api!,
    get current() {
      return current
    },
    setCanvases,
    updateCanvas,
    select,
    makeProject,
    render,
    sourceCanvas,
    sessionRef,
  }
}

afterEach(() => {
  if (root) act(() => root!.unmount())
  root = null
  call.mockReset()
  toastPush.mockReset()
  navigate.mockReset()
})

describe('usePictureRegions session isolation', () => {
  it('drops a parse result that arrives after the project session changed', async () => {
    const pending = deferred<GbcParseResult | null>()
    call.mockImplementation((channel: string) => {
      if (channel === Ipc.gbcParse) return pending.promise
      return Promise.resolve(null)
    })
    const harness = await mountAccess({
      sessionKey: 1,
      copying: false,
      canvases: [canvas({ id: 'image-1', kind: 'image', imagePath: '/img/source.png' })],
    })
    await act(async () => {
      harness.api().parse('image-1')
    })
    const createdId = harness.current.canvases.find((item) => item.id !== 'image-1')!.id
    harness.setCanvases.mockClear()
    harness.updateCanvas.mockClear()
    // Switching to the copy keeps the layout id, but changes the session.
    await harness.render(harness.makeProject({ sessionKey: 2 }))
    await act(async () => {
      pending.resolve({ summary: 'a cat', regions: [{ caption: 'cat', bbox: { x: 0, y: 0, w: 10, h: 10 } }] } as GbcParseResult)
      await pending.promise
    })
    expect(harness.updateCanvas).not.toHaveBeenCalled()
    expect(harness.setCanvases).not.toHaveBeenCalled()
    expect(toastPush).not.toHaveBeenCalled()
    expect(call).toHaveBeenCalledWith(Ipc.gbcCancel, expect.objectContaining({ runId: expect.any(String) }))
    expect(createdId).toBeTruthy()
  })

  it('drops a parse result when the session ref moved without a React re-render', async () => {
    const pending = deferred<GbcParseResult | null>()
    call.mockImplementation((channel: string) => {
      if (channel === Ipc.gbcParse) return pending.promise
      return Promise.resolve(null)
    })
    const harness = await mountAccess({
      sessionKey: 1,
      copying: false,
      canvases: [canvas({ id: 'image-1', kind: 'image', imagePath: '/img/source.png' })],
    })
    await act(async () => {
      harness.api().parse('image-1')
    })
    harness.setCanvases.mockClear()
    harness.updateCanvas.mockClear()
    // The synchronous session counter moves before React re-renders the hook.
    harness.sessionRef.current = 2
    await act(async () => {
      pending.resolve({ summary: 'a cat', regions: [{ caption: 'cat', bbox: { x: 0, y: 0, w: 10, h: 10 } }] } as GbcParseResult)
      await pending.promise
    })
    expect(harness.updateCanvas).not.toHaveBeenCalled()
    expect(harness.setCanvases).not.toHaveBeenCalled()
    expect(toastPush).not.toHaveBeenCalled()
  })

  it('does not remove a canvas when a parse fails while a copy is being written', async () => {
    const pending = deferred<GbcParseResult | null>()
    call.mockImplementation((channel: string) => {
      if (channel === Ipc.gbcParse) return pending.promise
      return Promise.resolve(null)
    })
    const harness = await mountAccess({
      sessionKey: 1,
      copying: true,
      canvases: [canvas({ id: 'image-1', kind: 'image', imagePath: '/img/source.png' })],
    })
    await act(async () => {
      harness.api().parse('image-1')
    })
    harness.setCanvases.mockClear()
    await act(async () => {
      pending.reject(new Error('parse failed'))
      await pending.promise.catch(() => undefined)
    })
    expect(harness.setCanvases).not.toHaveBeenCalled()
    expect(toastPush).toHaveBeenCalledWith(expect.stringContaining('没拆成'), 'error')
  })

  it('writes the regions in the same session as before (positive control)', async () => {
    const pending = deferred<GbcParseResult | null>()
    call.mockImplementation((channel: string) => {
      if (channel === Ipc.gbcParse) return pending.promise
      return Promise.resolve(null)
    })
    const harness = await mountAccess({
      sessionKey: 1,
      copying: false,
      canvases: [canvas({ id: 'image-1', kind: 'image', imagePath: '/img/source.png' })],
    })
    await act(async () => {
      harness.api().parse('image-1')
    })
    const created = harness.current.canvases.find((item) => item.id !== 'image-1')!
    await act(async () => {
      pending.resolve({ summary: 'a cat', regions: [{ caption: 'cat', bbox: { x: 0, y: 0, w: 10, h: 10 } }] } as GbcParseResult)
      await pending.promise
    })
    expect(harness.updateCanvas).toHaveBeenCalledWith(created.id, expect.any(Function))
    const updater = harness.updateCanvas.mock.calls[0]![1] as (item: typeof created) => typeof created
    expect(updater(created).layers.length).toBe(1)
    expect(toastPush).toHaveBeenCalledWith('已拆出 1 个区域', 'success')
  })
})
