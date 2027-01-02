import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Ipc } from '@shared/channels'
import type { ProjectCanvas } from '@shared/types'
import { createMockBackend } from '@test/mocks/backend'
import { useBoardAssets } from '@renderer/pages/studio/useBoardAssets'
import type { StudioProject } from '@renderer/pages/studio/useStudioProject'
import { canvas } from './fixtures'

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

let root: Root | null = null
let uninstall: (() => void) | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  uninstall?.()
  uninstall = null
})

function mount() {
  const backend = createMockBackend('ready')
  uninstall = backend.install()
  const board = { current: [canvas({ id: 'c1', inputs: { init: { link: { canvasId: 'img' }, strength: 0.5 } } })] as ProjectCanvas[] }
  const sessionRef = { current: 1 }
  const copyingRef = { current: false }
  const notify = vi.fn()
  const project = {
    projectId: 'proj',
    sessionRef,
    copyingRef,
    saveNow: async () => ({ id: 'proj' }),
    canvasesRef: board,
    setCanvases: () => undefined,
    select: () => undefined,
    updateCanvas: vi.fn(),
  } as unknown as StudioProject
  let api: ReturnType<typeof useBoardAssets> | null = null
  function Probe(): null {
    api = useBoardAssets({ project, notify })
    return null
  }
  root = createRoot(document.createElement('div'))
  act(() => root!.render(createElement(Probe)))
  return { api: () => api!, backend, board, sessionRef, copyingRef, project }
}

describe('studio/useBoardAssets', () => {
  it('refuses imports and masks while another project copy is being saved', async () => {
    const { api, backend, copyingRef, board } = mount()
    copyingRef.current = true
    expect(await api().importImages([new File(['x'], 'a.png')], { x: 0, y: 0 })).toEqual([])
    await api().saveMask('c1', new Uint8Array([1, 2, 3]))
    expect(backend.callsTo(Ipc.studioImportImage)).toEqual([])
    expect(backend.callsTo(Ipc.studioSaveMask)).toEqual([])
    expect(board.current).toHaveLength(1)
  })

  it('drops a mask save bound to an old project session after the session switches', async () => {
    const { api, backend, sessionRef, project } = mount()
    sessionRef.current = 2
    await api().saveMask('c1', new Uint8Array([1, 2, 3]), 1)
    expect(backend.callsTo(Ipc.studioSaveMask)).toEqual([])
    expect(project.updateCanvas).not.toHaveBeenCalled()
  })
})
