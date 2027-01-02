import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { JobRecord, ProjectCanvas, ProjectDocument, ProjectSummary } from '@shared/types'
import type { StudioClient, StudioProjectInput } from '@renderer/lib/studioClient'
import { useStudioProject, type StudioProject } from '@renderer/pages/studio/useStudioProject'
import { dropRunCanvases } from '@renderer/pages/studio/runs'
import { canvas } from './fixtures'

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

function doc(id: string, canvases: ProjectCanvas[], name = id): ProjectDocument {
  return {
    schemaVersion: 3,
    id,
    name,
    canvases,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  }
}

function sourceCanvases(): ProjectCanvas[] {
  const done = canvas({
    id: 'done',
    kind: 'result',
    title: '画面 1 · 结果',
    sourceCanvasId: 'layout-1',
    outputs: [{ path: '/img/done.png' } as never],
  })
  const placeholder = canvas({
    id: 'task-1',
    kind: 'result',
    title: '画面 1 · 结果',
    sourceCanvasId: 'layout-1',
    jobId: 'job-1',
    jobState: 'running',
    outputs: [],
  })
  return [canvas({ id: 'layout-1', prompt: 'a cat' }), done, placeholder]
}

function fakeClient(initial: ProjectDocument[]) {
  const projects = new Map(initial.map((item) => [item.id, item]))
  const sent: StudioProjectInput[] = []
  let listCalls = 0
  let next = 1
  let hold: Promise<void> | null = null
  const client: StudioClient = {
    listProjects: async () => {
      listCalls += 1
      return [...projects.values()].map((item): ProjectSummary => ({
        id: item.id,
        name: item.name,
        width: 1024,
        height: 1024,
        layerCount: 0,
        updatedAt: item.updatedAt,
      }))
    },
    getProject: async (id) => projects.get(id) ?? null,
    saveProject: async (input: StudioProjectInput) => {
      sent.push(input)
      if (hold) await hold
      const id = input.id && projects.has(input.id) ? input.id : `copy-${next++}`
      const saved = doc(id, input.canvases, input.name)
      projects.set(id, saved)
      return saved
    },
    deleteProject: async (id) => {
      projects.delete(id)
    },
    backendInfo: async () => ({ ready: true, url: 'http://x', token: 't' }),
  }
  return {
    client,
    sent,
    projects,
    listCalls: () => listCalls,
    setHold: (value: Promise<void> | null) => {
      hold = value
    },
  }
}

let root: Root | null = null
const NO_JOBS: JobRecord[] = []

async function mount(client: StudioClient): Promise<{ get: () => StudioProject; notices: string[]; errors: string[] }> {
  const notices: string[] = []
  const errors: string[] = []
  let current: StudioProject | null = null
  function Probe(): null {
    current = useStudioProject({
      jobs: NO_JOBS,
      onError: (message) => errors.push(message),
      onNotice: (message) => notices.push(message),
      client,
    })
    return null
  }
  root = createRoot(document.createElement('div'))
  await act(async () => {
    root!.render(createElement(Probe))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  return { get: () => current!, notices, errors }
}

afterEach(() => {
  if (root) act(() => root!.unmount())
  root = null
})

describe('saveAsCopy with an unfinished run placeholder', () => {
  it('leaves unfinished placeholders out of the copy, keeps completed results, and keeps old-session cleanup guarded', async () => {
    const orig = doc('orig', sourceCanvases())
    const fake = fakeClient([orig])
    const { get } = await mount(fake.client)
    expect(get().projectId).toBe('orig')
    const originalSession = get().sessionRef.current

    let copied: ProjectDocument | null = null
    await act(async () => {
      copied = await get().saveAsCopy()
    })
    const copySave = fake.sent.find((input) => input.copyAssetsFrom === 'orig')
    expect(copySave).toBeDefined()
    // 1. The copy snapshot carries no unfinished placeholder; 2. completed results and the layout stay.
    expect(copySave!.canvases.map((item) => item.id)).toEqual(['layout-1', 'done'])
    expect(copySave!.canvases.find((item) => item.id === 'done')?.outputs?.length).toBe(1)
    // The adopted copy has no placeholder card either.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(copied).not.toBeNull()
    expect(get().canvases.map((item) => item.id)).toEqual(['layout-1', 'done'])

    // 3. The old session's task cleanup must not delete anything in the new copy session and leaves no ghost.
    await act(async () => {
      get().removeRunCanvas('task-1', originalSession)
    })
    expect(get().canvases.map((item) => item.id)).toEqual(['layout-1', 'done'])
    await act(async () => {
      await get().saveNow()
    })
    const lastCopySave = fake.sent.at(-1)!
    expect(lastCopySave.canvases.some((item) => item.id === 'task-1')).toBe(false)

    // 4. Switching back to the original project keeps its normal task cleanup working.
    await act(async () => {
      await get().openProject('orig')
    })
    expect(get().projectId).toBe('orig')
    expect(get().canvases.some((item) => item.id === 'task-1')).toBe(true)
    const backSession = get().sessionRef.current
    await act(async () => {
      get().removeRunCanvas('task-1', backSession)
    })
    expect(get().canvases.map((item) => item.id)).toEqual(['layout-1', 'done'])
  })

  it('refreshes the project list and shows a light notice when the copy was made but the session had switched', async () => {
    const orig = doc('orig', sourceCanvases())
    const other = doc('other', [canvas({ id: 'other-c', prompt: 'other' })])
    const fake = fakeClient([orig, other])
    const { get, notices } = await mount(fake.client)
    let release!: () => void
    fake.setHold(new Promise<void>((resolve) => (release = resolve)))
    let pending: Promise<ProjectDocument | null> | null = null
    await act(async () => {
      pending = get().saveAsCopy()
    })
    const before = fake.listCalls()
    let deleting: Promise<void> | null = null
    await act(async () => {
      // Deleting the open project during the copy shifts the session (copy is not adopted); the copy was still made.
      deleting = get().deleteProject('orig')
    })
    await act(async () => {
      release()
      expect(await pending).toBeNull()
      await deleting
    })
    expect(fake.listCalls()).toBeGreaterThan(before)
    expect(notices.some((message) => message.includes('副本'))).toBe(true)
    expect(fake.projects.has('copy-1')).toBe(true)
  })

  it('dropRunCanvases removes the given ids even when they now have outputs and clears shownOutput', () => {
    const layout = canvas({
      id: 'layout-1',
      shownOutput: { canvasId: 'task-1', output: 0 },
    })
    const finished = canvas({ id: 'task-1', kind: 'result', outputs: [{ path: '/late.png' } as never] })
    const done = canvas({ id: 'done', kind: 'result', outputs: [{ path: '/done.png' } as never] })
    const out = dropRunCanvases([layout, finished, done], new Set(['task-1']))
    expect(out.map((item) => item.id)).toEqual(['layout-1', 'done'])
    expect(out[0]!.shownOutput).toBeUndefined()
  })

  it('refuses to switch projects while saveAsCopy is pending so edits made during the copy survive', async () => {
    const orig = doc('orig', [canvas({ id: 'layout-1', prompt: 'a cat' })])
    const other = doc('other', [canvas({ id: 'other-c', prompt: 'other' })])
    const fake = fakeClient([orig, other])
    const { get, notices } = await mount(fake.client)
    let release!: () => void
    fake.setHold(new Promise<void>((resolve) => (release = resolve)))
    let pending: Promise<ProjectDocument | null> | null = null
    await act(async () => {
      pending = get().saveAsCopy()
    })
    await act(async () => {
      get().updateCanvas('layout-1', { prompt: 'during copy edit' })
    })
    await act(async () => {
      await get().openProject('other')
    })
    expect(get().projectId).toBe('orig')
    expect(get().canvases.find((item) => item.id === 'layout-1')?.prompt).toBe('during copy edit')
    expect(notices.some((message) => message.includes('另存副本'))).toBe(true)
    await act(async () => {
      release()
      await pending
    })
    expect(get().canvases.find((item) => item.id === 'layout-1')?.prompt).toBe('during copy edit')
  })

  it('allows leaving when a queued save is voided by a session switch outside copying (R4 regression)', async () => {
    const a = doc('a', [canvas({ id: 'a-c', prompt: 'a' })])
    const b = doc('b', [canvas({ id: 'b-c', prompt: 'b' })])
    const fake = fakeClient([a, b])
    const { get, errors } = await mount(fake.client)
    await act(async () => {
      get().updateCanvas('a-c', { prompt: 'dirty edit' })
    })
    let release!: () => void
    fake.setHold(new Promise<void>((resolve) => (release = resolve)))
    let first!: Promise<unknown>
    let leaving!: Promise<void>
    let deleting!: Promise<void>
    await act(async () => {
      first = get().saveNow()
    })
    await act(async () => {
      leaving = get().openProject('b')
    })
    await act(async () => {
      // deleteProject moves the session marker immediately while the save queue drains behind it.
      deleting = get().deleteProject('a')
    })
    await act(async () => {
      release()
      await Promise.allSettled([first, leaving, deleting])
    })
    // A voided queued save is not reported as an unsaved failure; the switch was allowed.
    expect(errors.some((message) => message.includes('还没保存'))).toBe(false)
    expect(get().projectId).not.toBe('a')
  })

  it('keeps a run that finishes while the copy is in flight out of the copy', async () => {
    const running = canvas({
      id: 'task-1',
      kind: 'result',
      title: '画面 1 · 结果',
      sourceCanvasId: 'layout-1',
      jobState: 'running',
      outputs: [],
    })
    const orig = doc('orig', [canvas({ id: 'layout-1', prompt: 'a cat' }), running])
    const fake = fakeClient([orig])
    const { get } = await mount(fake.client)
    let release!: () => void
    fake.setHold(new Promise<void>((resolve) => (release = resolve)))
    let pending: Promise<ProjectDocument | null> | null = null
    await act(async () => {
      pending = get().saveAsCopy()
    })
    // The original job completes while the copy request is still being written.
    await act(async () => {
      get().setRunCanvases((previous) =>
        previous.map((item) =>
          item.id === 'task-1' ? { ...item, jobState: 'succeeded', outputs: [{ path: '/late.png' } as never] } : item,
        ),
      )
    })
    await act(async () => {
      release()
      await pending
    })
    expect(get().canvases.some((item) => item.id === 'task-1')).toBe(false)
    await act(async () => {
      await get().saveNow()
    })
    expect(fake.sent.at(-1)!.canvases.some((item) => item.id === 'task-1')).toBe(false)
  })
})
