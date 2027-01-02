import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Events, Ipc } from '@shared/channels'
import type { JobRecord, Settings } from '@shared/types'
import { cloverUrl } from '@renderer/lib/clover'
import { installWebBridge } from '@renderer/web/bridge'

interface Call {
  url: string
  init?: RequestInit
}

class FakeSocket {
  static sockets: FakeSocket[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  closed = false
  constructor(readonly url: string) {
    FakeSocket.sockets.push(this)
  }
  close(): void {
    this.closed = true
    this.onclose?.()
  }
}

function job(id: string, state: JobRecord['state'], percent: number, patch: Partial<JobRecord> = {}): JobRecord {
  return {
    id,
    instanceId: 'engine',
    instanceName: 'MossInfer',
    workspace: 'clover',
    kind: 'inference',
    mode: 'runner',
    engine: 'mossinfer',
    state,
    stage: state === 'running' ? 'denoise' : 'ready',
    params: { prompt: '猫', negativePrompt: '', width: 1024, height: 1024, steps: 20, cfg: 3, seed: 1 },
    progress: { stage: 'denoise', current: percent, total: 100, percent },
    startedAt: '2027-01-01T00:00:00.000Z',
    ...patch,
  } as unknown as JobRecord
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function mockFetch(responses: Array<{ status?: number; body: unknown } | (() => Response | Promise<Response>)>) {
  const calls: Call[] = []
  const tickets: Call[] = []
  const queue = [...responses]
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/api/ws-ticket')) {
      tickets.push({ url, init })
      return jsonResponse({ ticket: 'ticket-1' })
    }
    calls.push({ url, init })
    const next = queue.shift() ?? { status: 200, body: {} }
    return typeof next === 'function' ? next() : jsonResponse(next.body, next.status ?? 200)
  })
  vi.stubGlobal('fetch', fetchMock)
  return { calls, tickets }
}

const flush = async (): Promise<void> => {
  for (let index = 0; index < 24; index += 1) await Promise.resolve()
}

beforeEach(() => {
  FakeSocket.sockets = []
  window.localStorage.clear()
  window.sessionStorage.clear()
  vi.stubGlobal('WebSocket', FakeSocket as never)
  Object.defineProperty(URL, 'createObjectURL', { value: vi.fn(() => 'blob:mock-picture'), configurable: true })
  Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('web clover bridge', () => {
  it('maps data channels to the LAN backend, keeps owner-local mode, and never pretends to be an admin login', async () => {
    const { calls, tickets } = mockFetch([
      { body: [{ id: 'p1' }] },
      { body: { id: 'p1', name: '项目' } },
      { body: { id: 'p1', name: '保存', updatedAt: '2027-01-01T00:00:00.000Z' } },
      { body: true },
      { body: { state: 'ready' } },
      { body: [{ id: 'job-1', state: 'running' }] },
      { body: { items: [] } },
      { body: { ...({} as Settings), theme: 'dark', onboardingState: 'pending' } },
      { body: { ...({} as Settings), theme: 'light', onboardingState: 'active' } },
    ])
    const onUnauthorized = vi.fn()
    const stop = installWebBridge({ token: 'tok', origin: 'http://pc:24218', onUnauthorized })
    const clover = window.clover
    expect(clover.web).toBe(true)
    await flush()
    expect(FakeSocket.sockets[0]!.url).toBe('ws://pc:24218/ws?ticket=ticket-1')
    expect(FakeSocket.sockets[0]!.url).not.toContain('tok')
    expect(tickets[0]!.url).toBe('http://pc:24218/api/ws-ticket')
    expect((tickets[0]!.init?.headers as Record<string, string>)['authorization']).toBe('Bearer tok')
    expect(window.sessionStorage.getItem('mossstudio.web.token')).toBe('tok')
    expect(window.localStorage.getItem('mossstudio.web.token')).toBeNull()
    expect(await clover.invoke(Ipc.projectsList)).toEqual({ ok: true, data: [{ id: 'p1' }] })
    expect(calls[0]!.url).toBe('http://pc:24218/api/projects')
    expect((calls[0]!.init?.headers as Record<string, string>)['authorization']).toBe('Bearer tok')
    expect(await clover.invoke(Ipc.projectGet, { id: 'p 1' })).toMatchObject({ ok: true })
    expect(calls[1]!.url).toBe('http://pc:24218/api/projects/p%201')
    expect(await clover.invoke(Ipc.projectSave, { id: 'p1', name: '保存', keepMasks: ['m'], expectedUpdatedAt: 'v1' })).toMatchObject({
      ok: true,
    })
    expect(calls[2]!.url).toBe('http://pc:24218/api/ipc')
    expect(JSON.parse(String(calls[2]!.init?.body))).toEqual({
      channel: 'projectSave',
      payload: { id: 'p1', name: '保存', keepMasks: ['m'], expectedUpdatedAt: 'v1' },
    })
    expect(await clover.invoke(Ipc.projectDelete, { id: 'p1' })).toEqual({ ok: true, data: true })
    expect(calls[3]!.init?.method).toBe('DELETE')
    expect(await clover.invoke(Ipc.engineStatus)).toEqual({ ok: true, data: { state: 'ready' } })
    expect(JSON.parse(String(calls[4]!.init?.body))).toEqual({ channel: 'engineStatus' })
    expect(await clover.invoke(Ipc.jobList)).toMatchObject({ ok: true, data: [{ id: 'job-1' }] })
    expect(await clover.invoke(Ipc.galleryList, { limit: 12, query: '猫' })).toEqual({ ok: true, data: { items: [] } })
    expect(calls[6]!.url).toBe('http://pc:24218/api/gallery?limit=12&query=%E7%8C%AB')
    const auth = await clover.invoke<{ authenticated: boolean; owner: boolean; isAdmin: boolean; email: null }>(Ipc.authStatus)
    expect(auth).toEqual({
      ok: true,
      data: { authenticated: true, email: null, isAdmin: false, owner: true, projectId: null, machineCode: '', configError: null },
    })
    expect(await clover.invoke(Ipc.backendInfo)).toEqual({ ok: true, data: { ready: true, url: 'http://pc:24218', token: 'tok' } })
    const settings = await clover.invoke<Settings>(Ipc.settingsGet)
    expect(settings).toMatchObject({ ok: true, data: { theme: 'dark', onboardingState: 'completed' } })
    const updated = await clover.invoke<Settings>(Ipc.settingsUpdate, { theme: 'light' })
    expect(updated).toMatchObject({ ok: true, data: { theme: 'light', onboardingState: 'completed' } })
    expect(await clover.invoke('unknown:channel')).toMatchObject({ ok: false, error: { code: 'E_WEB' } })
    stop()
    expect(FakeSocket.sockets[0]!.closed).toBe(true)
  })

  it('rejects admin/account channels and clears the browser token on logout', async () => {
    mockFetch([])
    const onUnauthorized = vi.fn()
    installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized })
    expect(await window.clover.invoke(Ipc.adminAllowed)).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('网页版暂不支持') },
    })
    expect(await window.clover.invoke(Ipc.authStart, { email: 'a@b.co' })).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('桌面端') },
    })
    expect(window.sessionStorage.getItem('mossstudio.web.token')).toBe('tok')
    expect(await window.clover.invoke(Ipc.authLogout)).toEqual({ ok: true, data: true })
    expect(window.sessionStorage.getItem('mossstudio.web.token')).toBeNull()
    expect(window.localStorage.getItem('mossstudio.web.token')).toBeNull()
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
    expect(await window.clover.invoke(Ipc.authStatus)).toMatchObject({ ok: true, data: { authenticated: false, owner: false } })
  })

  it('returns the backend job record on cancel instead of a boolean', async () => {
    const canceled = { ...job('job-1', 'canceled', 0) }
    const { calls } = mockFetch([{ body: canceled }])
    installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized: vi.fn() })
    expect(await window.clover.invoke(Ipc.jobCancel, { id: 'job-1' })).toEqual({ ok: true, data: canceled })
    expect(calls[0]!.url).toBe('http://pc/api/jobs/job-1/cancel')
    expect(calls[0]!.init?.method).toBe('POST')
  })

  it('serves pictures, imports bytes or studio paths, and refuses fake gallery actions', async () => {
    const calls: Call[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('/api/ws-ticket')) return jsonResponse({ ticket: 'ticket-1' })
        calls.push({ url, init })
        if (url.includes('/api/studio/picture')) return new Response(new Uint8Array([9, 8, 7]), { status: 200 })
        if (url.includes('/api/studio/import-image'))
          return jsonResponse(
            calls.length === 1 ? { path: '/p/a.png', width: 64, height: 64 } : { path: '/p/from-gallery.png', width: 10, height: 10 },
          )
        if (url.includes('/api/studio/save-mask')) return jsonResponse({ path: '/p/mask.png' })
        return jsonResponse({ path: '/p/a.png', width: 64, height: 64 })
      }),
    )
    installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized: vi.fn() })
    const bytes = new Uint8Array([1, 2, 3])
    expect(await window.clover.invoke(Ipc.studioImportImage, { projectId: 'p1', bytes })).toEqual({
      ok: true,
      data: { path: '/p/a.png', width: 64, height: 64 },
    })
    expect(calls[0]!.url).toBe('http://pc/api/studio/import-image?projectId=p1')
    expect(calls[0]!.init?.body).toBe(bytes)
    expect(await window.clover.invoke(Ipc.studioSaveMask, { projectId: 'p1', canvasId: 'c1', png: btoa('mask') })).toEqual({
      ok: true,
      data: { path: '/p/mask.png' },
    })
    expect(calls[1]!.url).toBe('http://pc/api/studio/save-mask?projectId=p1&canvasId=c1')
    expect(Array.from(calls[1]!.init?.body as Uint8Array)).toEqual(Array.from('mask', (char) => char.charCodeAt(0)))
    expect(await window.clover.invoke(Ipc.studioImportImage, { projectId: 'p1', path: '/gallery/photo.png' })).toEqual({
      ok: true,
      data: { path: '/p/from-gallery.png', width: 10, height: 10 },
    })
    expect(calls[2]!.url).toBe('http://pc/api/studio/picture?path=%2Fgallery%2Fphoto.png')
    expect(calls[2]!.url).not.toContain('token')
    expect((calls[2]!.init?.headers as Record<string, string>)['authorization']).toBe('Bearer tok')
    expect(Array.from(calls[3]!.init?.body as Uint8Array)).toEqual([9, 8, 7])
    expect(await window.clover.pictureUrl!('/gallery/photo.png', 7)).toBe('blob:mock-picture')
    expect(calls[4]!.url).toBe('http://pc/api/studio/picture?path=%2Fgallery%2Fphoto.png&seq=7')
    expect((calls[4]!.init?.headers as Record<string, string>)['authorization']).toBe('Bearer tok')
    expect(await window.clover.pictureUrl!('/gallery/photo.png', 7)).toBe('blob:mock-picture')
    expect(calls).toHaveLength(5)
    expect(await window.clover.invoke(Ipc.galleryCopyImage, { path: '/gallery/photo.png' })).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('不支持复制图片') },
    })
    expect(await window.clover.invoke(Ipc.galleryReveal, { path: '/gallery/photo.png' })).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('不能操作本机文件夹') },
    })
  })

  it('persists LoRA profiles in the browser across reads', async () => {
    mockFetch([])
    installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized: vi.fn() })
    expect(await window.clover.invoke(Ipc.loraProfilesList)).toEqual({ ok: true, data: {} })
    const saved = await window.clover.invoke<{ loraId: string; triggers: string[] }>(Ipc.loraProfilesSave, {
      loraId: 'lora-1',
      triggers: ['sks'],
    })
    expect(saved).toMatchObject({ ok: true, data: { loraId: 'lora-1', triggers: ['sks'] } })
    expect(await window.clover.invoke(Ipc.loraProfilesList)).toMatchObject({ ok: true, data: { 'lora-1': { triggers: ['sks'] } } })
  })

  it('turns a 401 into one session-expired callback and times out stalled requests', async () => {
    mockFetch([
      { status: 401, body: { error: '访问码无效' } },
      { status: 401, body: { error: '访问码无效' } },
    ])
    const onUnauthorized = vi.fn()
    const stop = installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized })
    expect(await window.clover.invoke(Ipc.projectsList)).toMatchObject({ ok: false, error: { message: '访问码无效' } })
    expect(await window.clover.invoke(Ipc.projectsList)).toMatchObject({ ok: false })
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
    stop()

    vi.useFakeTimers()
    const stalled = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      })
    })
    vi.stubGlobal('fetch', stalled)
    installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized: vi.fn() })
    const pending = window.clover.invoke(Ipc.projectsList)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await pending).toMatchObject({ ok: false, error: { message: '与电脑的连接超时，请检查局域网' } })
  })

  it('uses the same timeout and 401 handling for pictures', async () => {
    mockFetch([{ status: 401, body: { error: '访问码无效' } }])
    const onUnauthorized = vi.fn()
    installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized })
    await expect(window.clover.pictureUrl!('/gallery/photo.png')).rejects.toThrow(/HTTP 401/)
    expect(onUnauthorized).toHaveBeenCalledTimes(1)

    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith('/api/ws-ticket')) return Promise.resolve(jsonResponse({ ticket: 't' }))
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        })
      }),
    )
    installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized: vi.fn() })
    const pending = window.clover.pictureUrl!('/gallery/slow.png')
    await vi.advanceTimersByTimeAsync(30_000)
    await expect(pending).rejects.toThrow(/连接超时/)
  })

  it('re-fetches jobs after a websocket reconnect and never lets a stale buffered event win', async () => {
    vi.useFakeTimers()
    let resolveSnapshot: ((response: Response) => void) | null = null
    const { calls } = mockFetch([
      { body: [job('j1', 'running', 10)] },
      () =>
        new Promise<Response>((resolve) => {
          resolveSnapshot = resolve
        }),
    ])
    const stop = installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized: vi.fn() })
    const listener = vi.fn()
    window.clover.on(Events.job, listener)
    await flush()
    const first = FakeSocket.sockets[0]!
    first.onopen?.()
    await flush()
    expect(calls.filter((call) => call.url === 'http://pc/api/jobs').length).toBe(1)
    expect(listener).not.toHaveBeenCalled()

    first.onclose?.()
    await vi.advanceTimersByTimeAsync(1500)
    await flush()
    const second = FakeSocket.sockets[1]!
    expect(second).not.toBe(first)
    expect(second.url).not.toContain('tok')
    second.onopen?.()
    await flush()
    second.onmessage?.({ data: JSON.stringify({ type: 'event', channel: Events.job, payload: job('j1', 'running', 20) }) })
    ;(resolveSnapshot as ((response: Response) => void) | null)?.(jsonResponse([job('j1', 'succeeded', 100)]))
    await flush()
    await vi.advanceTimersByTimeAsync(0)
    const events = listener.mock.calls.map((call) => call[0] as JobRecord)
    expect(events.map((item) => item.state)).toEqual(['succeeded'])
    expect(calls.filter((call) => call.url === 'http://pc/api/jobs').length).toBe(2)
    stop()
  })

  it('announces jobs first seen in a reconnect snapshot and ranks preview frames by seq', async () => {
    vi.useFakeTimers()
    const { calls } = mockFetch([{ body: [] }, { body: [job('j-new', 'succeeded', 100)] }])
    const stop = installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized: vi.fn() })
    const listener = vi.fn()
    window.clover.on(Events.job, listener)
    await flush()
    const first = FakeSocket.sockets[0]!
    first.onopen?.()
    await flush()
    expect(listener).not.toHaveBeenCalled()

    first.onclose?.()
    await vi.advanceTimersByTimeAsync(1500)
    await flush()
    const second = FakeSocket.sockets[1]!
    second.onopen?.()
    await flush()
    expect(listener).toHaveBeenCalledTimes(1)
    expect((listener.mock.calls[0]![0] as JobRecord).id).toBe('j-new')
    expect((listener.mock.calls[0]![0] as JobRecord).state).toBe('succeeded')

    listener.mockClear()
    const frame = (seq: number): JobRecord => job('j1', 'running', 40, { preview: { path: '/previews/a.png', step: seq, total: 20, seq } })
    second.onmessage?.({ data: JSON.stringify({ type: 'event', channel: Events.job, payload: frame(2) }) })
    second.onmessage?.({ data: JSON.stringify({ type: 'event', channel: Events.job, payload: frame(1) }) })
    second.onmessage?.({ data: JSON.stringify({ type: 'event', channel: Events.job, payload: frame(3) }) })
    expect(listener.mock.calls.map((call) => (call[0] as JobRecord).preview!.seq)).toEqual([2, 3])
    expect(calls.filter((call) => call.url === 'http://pc/api/jobs').length).toBe(2)
    stop()
  })

  it('keeps each resync buffer separate so overlapping reconnects cannot drop events', async () => {
    vi.useFakeTimers()
    let resolveSecond: ((response: Response) => void) | null = null
    mockFetch([
      { body: [] },
      () =>
        new Promise<Response>((resolve) => {
          resolveSecond = resolve
        }),
      { body: [] },
    ])
    const stop = installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized: vi.fn() })
    const listener = vi.fn()
    window.clover.on(Events.job, listener)
    await flush()
    const first = FakeSocket.sockets[0]!
    first.onopen?.()
    await flush()

    first.onclose?.()
    await vi.advanceTimersByTimeAsync(1500)
    await flush()
    const second = FakeSocket.sockets[1]!
    second.onopen?.()
    await flush()
    second.onmessage?.({ data: JSON.stringify({ type: 'event', channel: Events.job, payload: job('buffered', 'running', 15) }) })
    expect(listener).not.toHaveBeenCalled()

    second.onclose?.()
    await vi.advanceTimersByTimeAsync(1500)
    await flush()
    const third = FakeSocket.sockets[2]!
    third.onopen?.()
    await flush()
    ;(resolveSecond as ((response: Response) => void) | null)?.(jsonResponse([]))
    await flush()
    await vi.advanceTimersByTimeAsync(0)
    expect(listener.mock.calls.map((call) => (call[0] as JobRecord).id)).toContain('buffered')
    stop()
  })

  it('ranks ready below real progress stages so denoise events after ready are not dropped', async () => {
    vi.useFakeTimers()
    mockFetch([{ body: [] }])
    const stop = installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized: vi.fn() })
    const listener = vi.fn()
    window.clover.on(Events.job, listener)
    await flush()
    const socket = FakeSocket.sockets[0]!
    socket.onopen?.()
    await flush()
    const running = (stage: JobRecord['stage']): JobRecord =>
      job('stage-job', 'running', 0, { stage, progress: { stage, current: 0, total: 20, percent: 0 } })
    socket.onmessage?.({ data: JSON.stringify({ type: 'event', channel: Events.job, payload: running('ready') }) })
    socket.onmessage?.({ data: JSON.stringify({ type: 'event', channel: Events.job, payload: running('denoise') }) })
    socket.onmessage?.({ data: JSON.stringify({ type: 'event', channel: Events.job, payload: running('ready') }) })
    expect(listener.mock.calls.map((call) => (call[0] as JobRecord).stage)).toEqual(['ready', 'denoise'])
    stop()
  })

  it('preserves the backend conflict error code and times out a stalled response body', async () => {
    mockFetch([{ status: 409, body: { error: '项目已在其他窗口被修改，请重新载入后再保存', code: 'E_PROJECT_CONFLICT' } }])
    const stop = installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized: vi.fn() })
    expect(await window.clover.invoke(Ipc.projectSave, { id: 'p1', name: 'x', canvases: [], expectedUpdatedAt: 'old' })).toEqual({
      ok: false,
      error: { code: 'E_PROJECT_CONFLICT', message: '项目已在其他窗口被修改，请重新载入后再保存' },
    })
    stop()

    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith('/api/ws-ticket')) return Promise.resolve(jsonResponse({ ticket: 't' }))
        const stalled = {
          ok: true,
          status: 200,
          text: () =>
            new Promise<string>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
            }),
        }
        return Promise.resolve(stalled as unknown as Response)
      }),
    )
    installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized: vi.fn() })
    const pending = window.clover.invoke(Ipc.projectsList)
    await vi.advanceTimersByTimeAsync(20_000)
    await expect(pending).resolves.toMatchObject({ ok: false, error: { message: '与电脑的连接超时，请检查局域网' } })
  })

  it('merges stale jobList/jobGet snapshots with completed events instead of showing a stuck running job', async () => {
    const finished = job('j1', 'succeeded', 100, { endedAt: '2027-01-01T00:00:02.000Z', exitCode: 0 })
    const { calls } = mockFetch([{ body: [finished] }, { body: [job('j1', 'running', 50)] }, { body: job('j1', 'running', 60) }])
    const stop = installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized: vi.fn() })
    await flush()
    const socket = FakeSocket.sockets[0]!
    socket.onopen?.()
    await flush()
    const list = await window.clover.invoke<{ ok: boolean; data?: JobRecord[]; error?: { message: string } }>(Ipc.jobList)
    expect(list.ok).toBe(true)
    if (list.ok) expect(list.data?.[0]).toMatchObject({ id: 'j1', state: 'succeeded', endedAt: '2027-01-01T00:00:02.000Z' })
    const one = await window.clover.invoke<{ ok: boolean; data?: JobRecord | null; error?: { message: string } }>(Ipc.jobGet, { id: 'j1' })
    expect(one.ok).toBe(true)
    if (one.ok) expect(one.data).toMatchObject({ id: 'j1', state: 'succeeded' })
    expect(calls.filter((call) => call.url.includes('/api/jobs')).length).toBe(3)
    stop()
  })

  it('includes socket-snapshot jobs in jobList and announces a first snapshot job when jobList already finished', async () => {
    const finished = job('j-seed', 'succeeded', 100, { endedAt: '2027-01-01T00:00:02.000Z', exitCode: 0 })
    mockFetch([{ body: [] }, { body: [finished] }])
    const stop = installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized: vi.fn() })
    await flush()
    const early = await window.clover.invoke<{ ok: boolean; data?: JobRecord[] }>(Ipc.jobList)
    expect(early).toMatchObject({ ok: true, data: [] })
    const listener = vi.fn()
    window.clover.on(Events.job, listener)
    const socket = FakeSocket.sockets[0]!
    socket.onopen?.()
    await flush()
    expect(listener.mock.calls.map((call) => (call[0] as JobRecord).id)).toEqual(['j-seed'])
    stop()

    mockFetch([{ body: [finished] }, { body: [] }])
    const stop2 = installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized: vi.fn() })
    await flush()
    const socket2 = FakeSocket.sockets.at(-1)!
    socket2.onopen?.()
    await flush()
    const list = await window.clover.invoke<{ ok: boolean; data?: JobRecord[] }>(Ipc.jobList)
    expect(list).toMatchObject({ ok: true, data: [expect.objectContaining({ id: 'j-seed', state: 'succeeded' })] })
    stop2()
  })

  it('fails the initial jobList without cached jobs and resynchronizes to bring the snapshot in', async () => {
    vi.useFakeTimers()
    const finished = job('j-late', 'succeeded', 100, { endedAt: '2027-01-01T00:00:02.000Z', exitCode: 0 })
    mockFetch([{ status: 500, body: { error: 'list failed' } }, { body: [finished] }])
    const stop = installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized: vi.fn() })
    await flush()
    const listener = vi.fn()
    window.clover.on(Events.job, listener)
    const list = await window.clover.invoke<{ ok: boolean; data?: JobRecord[]; error?: { message: string } }>(Ipc.jobList)
    expect(list).toMatchObject({ ok: false, error: { message: '任务列表暂不可用' } })
    expect(listener).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2000)
    await flush()
    expect(listener.mock.calls.map((call) => (call[0] as JobRecord).id)).toEqual(['j-late'])
    stop()
  })

  it('does not treat an event-filled cache as a complete job snapshot when jobList keeps failing', async () => {
    mockFetch([
      { status: 500, body: { error: 'list failed' } },
      { status: 500, body: { error: 'list failed' } },
      { status: 500, body: { error: 'list failed' } },
    ])
    const stop = installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized: vi.fn() })
    await flush()
    const socket = FakeSocket.sockets[0]!
    socket.onopen?.()
    await flush()
    socket.onmessage?.({
      data: JSON.stringify({ type: 'event', channel: Events.job, payload: job('j-event', 'running', 50) }),
    })
    await flush()
    const list = await window.clover.invoke<{ ok: boolean; data?: JobRecord[]; error?: { message: string } }>(Ipc.jobList)
    expect(list).toMatchObject({ ok: false, error: { message: '任务列表暂不可用' } })
    stop()
  })

  it('accepts the terminal completion update (endedAt/exitCode, cleared preview) after the result event', async () => {
    mockFetch([{ body: [] }])
    const stop = installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized: vi.fn() })
    const listener = vi.fn()
    window.clover.on(Events.job, listener)
    await flush()
    const socket = FakeSocket.sockets[0]!
    socket.onopen?.()
    await flush()
    const result = job('j1', 'succeeded', 100, {
      stage: 'save',
      outputs: [{ path: '/outputs/a.png', width: 512, height: 512, seed: 1 }],
      preview: { path: '/previews/a.png', step: 10, total: 20, seq: 5 },
    })
    socket.onmessage?.({ data: JSON.stringify({ type: 'event', channel: Events.job, payload: result }) })
    const finished = { ...result, endedAt: '2027-01-01T00:00:02.000Z', exitCode: 0, preview: undefined }
    socket.onmessage?.({ data: JSON.stringify({ type: 'event', channel: Events.job, payload: finished }) })
    socket.onmessage?.({ data: JSON.stringify({ type: 'event', channel: Events.job, payload: result }) })
    const events = listener.mock.calls.map((call) => call[0] as JobRecord)
    expect(events).toHaveLength(2)
    expect(events[1]).toMatchObject({ state: 'succeeded', endedAt: '2027-01-01T00:00:02.000Z', exitCode: 0 })
    expect(events[1]?.preview).toBeUndefined()
    stop()
  })

  it('closes a websocket whose handshake stalls and tries the next connection', async () => {
    vi.useFakeTimers()
    mockFetch([{ body: [] }, { body: [] }])
    const stop = installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized: vi.fn() })
    await flush()
    const first = FakeSocket.sockets[0]!
    expect(first.closed).toBe(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(first.closed).toBe(true)
    await vi.advanceTimersByTimeAsync(1500)
    await flush()
    expect(FakeSocket.sockets.length).toBeGreaterThanOrEqual(2)
    stop()
  })

  it('builds web clover URLs without the access code', () => {
    mockFetch([])
    installWebBridge({ token: 'tok', origin: 'http://pc', onUnauthorized: vi.fn() })
    expect(cloverUrl('C:/pics/猫 1.png', 7)).toBe('/api/studio/picture?path=C%3A%2Fpics%2F%E7%8C%AB%201.png&seq=7')
  })
})
