import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { existsSync, statSync } from 'node:fs'
import { WebSocketServer, type WebSocket } from 'ws'
import { Events } from '@shared/channels'
import {
  engineFeaturesFixture,
  engineReadyFixture,
  gpuInventoryFixture,
  gpuTelemetryFixture,
  settingsFixture,
} from '../../test/mocks/backend/fixtures'
import { extname, join, normalize, resolve, sep } from 'node:path'
import type { Catalog, GalleryItem, JobRecord, ModelEntry, ProjectCanvas, ProjectDocument, ProjectSummary, Settings } from '@shared/types'

const WEB_SETTINGS_KEYS = ['theme', 'uiAnimation', 'uiScale', 'language', 'sidebarCollapsed'] as const
const WEB_SETTINGS_VIEW_KEYS = [
  ...WEB_SETTINGS_KEYS,
  'onboardingState',
  'onboardingModelId',
  'onboardingHostId',
  'inferenceBackend',
  'mossInferTier',
  'mossInferMemoryMode',
  'mossInferRefreshEvery',
  'mossInferChannel',
  'gpuSelection',
  'gpuProfileMode',
  'gpuProfileOverrides',
  'disabledDevices',
  'engineDeviceOverrides',
  'remoteHostsEnabled',
  'workerHostsEnabled',
  'trainingEnabled',
  'shootEnabled',
  'gbcEnabled',
  'gbcVersionId',
  'gbcProviderId',
  'gbcDetector',
  'gbcLanguage',
  'toolHubEnabled',
  'externalAgentsEnabled',
  'externalImageEditEnabled',
  'mossBotEnabled',
  'languageProviderId',
  'shootSfwOnly',
  'shootAdultConfirmed',
] as const
function webSettingsPatch(input: unknown): Partial<Settings> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('设置格式无效')
  const record = input as Record<string, unknown>
  const blocked = Object.keys(record).filter((key) => !(WEB_SETTINGS_KEYS as readonly string[]).includes(key))
  if (blocked.length) throw new Error(`网页端不能修改这些设置：${blocked.join('、')}；请在桌面端操作`)
  const patch: Record<string, unknown> = {}
  for (const key of WEB_SETTINGS_KEYS) {
    if (!(key in record) || record[key] === undefined) continue
    const value = record[key]
    if (key === 'theme' && !['system', 'light', 'dark'].includes(String(value))) throw new Error('网页端设置项 theme 的值无效')
    if (key === 'uiAnimation' && !['system', 'on', 'off'].includes(String(value))) throw new Error('网页端设置项 uiAnimation 的值无效')
    if (key === 'language' && !['zh-CN', 'en'].includes(String(value))) throw new Error('网页端设置项 language 的值无效')
    if (key === 'sidebarCollapsed' && typeof value !== 'boolean') throw new Error('网页端设置项 sidebarCollapsed 的值无效')
    patch[key] = value
  }
  return patch as Partial<Settings>
}
function webSettingsView(settings: Settings): Record<string, unknown> {
  const view: Record<string, unknown> = {}
  for (const key of WEB_SETTINGS_VIEW_KEYS) {
    const value = settings[key]
    if (value !== undefined) view[key] = value
  }
  return view
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
}
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64')

function model(id: string, role: ModelEntry['role']): ModelEntry {
  return {
    id,
    name: id,
    provider: 'hf',
    repo: 'org/repo',
    revision: 'main',
    role,
    precision: 'int8',
    sizeBytes: 1,
    files: [],
    license: 'Apache-2.0',
    tags: [],
    installed: true,
    installedBytes: 1,
  }
}

export function webCatalog(): Catalog {
  return {
    updatedAt: '',
    source: 'builtin',
    adapters: [],
    bundles: [
      {
        id: 'moss-sft-int8',
        name: 'MOSS-Image SFT INT8',
        description: 'test engine',
        components: { dit: 'dit-int8', textEncoder: 'te-int8', vae: 'vae-int8' },
        support: 'support-int8',
      },
    ],
    models: [model('dit-int8', 'dit'), model('te-int8', 'text_encoder'), model('vae-int8', 'vae'), model('support-int8', 'support')],
  }
}

function layoutCanvas(id = 'layout-1', patch: Partial<ProjectCanvas> = {}): ProjectCanvas {
  return {
    id,
    kind: 'layout',
    title: '画面 1',
    x: 0,
    y: 0,
    width: 1024,
    height: 1024,
    summary: { caption: '', meta: [], canvas: 'single' },
    layers: [],
    prompt: '',
    negative: '',
    seed: 0,
    steps: 20,
    cfg: 3,
    modelBundleId: 'moss-sft-int8',
    ...patch,
  }
}

function projectDoc(id: string, name: string, canvas = layoutCanvas()): ProjectDocument {
  const now = new Date().toISOString()
  return { schemaVersion: 3, id, name, canvases: [canvas], selectedCanvasId: canvas.id, createdAt: now, updatedAt: now }
}

export interface WebFixture {
  url: string
  token: string
  saves: Array<Record<string, unknown>>
  engineJobs: Array<Record<string, unknown>>
  cancels: string[]
  projects: Map<string, ProjectDocument>
  jobs: Array<Record<string, unknown>>
  holdNextSave(): void
  releaseSave(): void
  holdNextEngineJob(): void
  releaseEngineJob(): void
  completeJob(id: string): void
  failPollsWith(status: number): void
  clearPollFailure(): void
  expire(): void
  close(): Promise<void>
}

export async function startWebFixture(webDir: string, options: { projects?: ProjectDocument[]; token?: string } = {}): Promise<WebFixture> {
  const token = options.token ?? 'web-test-token'
  const projects = new Map<string, ProjectDocument>()
  for (const project of options.projects ?? []) projects.set(project.id, project)
  const saves: Array<Record<string, unknown>> = []
  const engineJobs: Array<Record<string, unknown>> = []
  const cancels: string[] = []
  const jobs: Array<Record<string, unknown>> = []
  let nextProject = 1
  let nextJob = 1
  let saveHold: Promise<void> | null = null
  let saveRelease: (() => void) | null = null
  let engineHold: Promise<void> | null = null
  let engineRelease: (() => void) | null = null
  let pollFailure: number | null = null
  let expired = false
  let gallery: GalleryItem[] = []
  let settings = settingsFixture({
    onboardingState: 'completed',
    shootEnabled: true,
    lanWebEnabled: true,
    diagnosticsConsentAsked: false,
    shootAdultConfirmed: true,
  })
  const sockets = new Set<WebSocket>()
  const wsTickets = new Set<string>()
  let nextTicket = 0
  const wss = new WebSocketServer({ noServer: true })
  const broadcast = (channel: string, payload: unknown): void => {
    const frame = JSON.stringify({ type: 'event', channel, payload })
    for (const client of sockets) if (client.readyState === 1) client.send(frame)
  }

  const summary = (project: ProjectDocument): ProjectSummary => ({
    id: project.id,
    name: project.name,
    width: project.canvases[0]?.width ?? 1024,
    height: project.canvases[0]?.height ?? 1024,
    layerCount: project.canvases.reduce((count, canvas) => count + canvas.layers.length, 0),
    seriesId: project.seriesId,
    page: project.page ?? 1,
    updatedAt: project.updatedAt,
  })

  function send(res: ServerResponse, status: number, body: unknown): void {
    const data = JSON.stringify(body)
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(data) })
    res.end(data)
  }
  async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
    let text = ''
    for await (const chunk of req) text += String(chunk)
    return text ? (JSON.parse(text) as Record<string, unknown>) : {}
  }
  function authorized(req: IncomingMessage, url: URL): boolean {
    if (expired) return false
    if (pollFailure === 401 && url.pathname.startsWith('/api/jobs/')) return false
    return req.headers.authorization === `Bearer ${token}`
  }

  function saveProjectRequest(res: ServerResponse, payload: Record<string, unknown>): void {
    saves.push(payload)
    if (saveHold) {
      const wait = saveHold
      saveHold = null
      void wait.then(() => finishSaveProject(res, payload))
      return
    }
    finishSaveProject(res, payload)
  }
  function finishSaveProject(res: ServerResponse, payload: Record<string, unknown>): void {
    const wantedId = typeof payload['id'] === 'string' && payload['id'] ? payload['id'] : null
    const existing = wantedId ? projects.get(wantedId) : undefined
    const expected = typeof payload['expectedUpdatedAt'] === 'string' ? payload['expectedUpdatedAt'] : undefined
    if (wantedId && expected === undefined) {
      send(res, 409, { error: '保存已有项目必须携带版本，请重新载入后再保存' })
      return
    }
    if (wantedId && expected !== undefined && (!existing || existing.updatedAt !== expected)) {
      send(res, 409, { error: '项目已在其他窗口被修改，请重新载入后再保存' })
      return
    }
    const id = wantedId ?? `project-${nextProject++}`
    const nowMs = existing ? Math.max(Date.now(), Date.parse(existing.updatedAt) + 1) : Date.now()
    const now = new Date(nowMs).toISOString()
    const project: ProjectDocument = {
      schemaVersion: 3,
      id,
      name: typeof payload['name'] === 'string' ? payload['name'] : '未命名',
      canvases: (payload['canvases'] as ProjectCanvas[]) ?? [],
      selectedCanvasId: payload['selectedCanvasId'] as string | undefined,
      seriesId: typeof payload['seriesId'] === 'string' ? payload['seriesId'] : existing?.seriesId,
      page: typeof payload['page'] === 'number' ? payload['page'] : (existing?.page ?? 1),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    projects.set(id, project)
    send(res, 200, project)
  }
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const pathname = url.pathname
      if (!pathname.startsWith('/api/')) {
        const requested = pathname === '/' || pathname === '/web.html' ? '/web.html' : pathname
        const root = resolve(webDir)
        const target = resolve(join(root, normalize(requested).replace(/^\.(?:\.|$)/, '')))
        if (target !== root && !target.startsWith(root + sep)) {
          send(res, 403, { error: 'forbidden' })
          return
        }
        try {
          if (!existsSync(target) || !statSync(target).isFile()) throw new Error('missing')
          const data = await import('node:fs/promises').then((fs) => fs.readFile(target))
          res.writeHead(200, {
            'content-type': MIME[extname(target).toLowerCase()] ?? 'application/octet-stream',
            'content-length': data.byteLength,
          })
          res.end(data)
        } catch {
          send(res, 404, { error: 'not found' })
        }
        return
      }
      if (!authorized(req, url)) {
        send(res, 401, { error: '访问码无效或已过期' })
        return
      }
      const method = req.method ?? 'GET'
      if (method === 'POST' && pathname === '/api/ws-ticket') {
        const ticket = `ws-ticket-${++nextTicket}`
        wsTickets.add(ticket)
        send(res, 200, { ticket })
        return
      }
      if (method === 'POST' && pathname === '/api/ipc') {
        const request = await body(req)
        const channel = String(request['channel'] ?? '')
        const input = (request['payload'] ?? {}) as Record<string, unknown>
        if (channel === 'settingsGet') return send(res, 200, webSettingsView(settings))
        if (channel === 'settingsUpdate') {
          try {
            const patch = webSettingsPatch(input)
            if (!Object.keys(patch).length) throw new Error('设置格式无效')
            settings = { ...settings, ...patch }
            return send(res, 200, webSettingsView(settings))
          } catch (error) {
            return send(res, 400, { error: error instanceof Error ? error.message : String(error) })
          }
        }
        if (channel === 'projectSave') return saveProjectRequest(res, input)
        if (channel === 'engineStatus') return send(res, 200, engineReadyFixture())
        if (channel === 'engineFeatures') return send(res, 200, engineFeaturesFixture())
        if (channel === 'gpuInventory' || channel === 'gpuInventoryRefresh') return send(res, 200, gpuInventoryFixture())
        if (channel === 'hostsList' || channel === 'controlAdaptersList' || channel === 'devicesList') return send(res, 200, [])
        if (channel === 'onboardingStatus') return send(res, 200, { ready: true, steps: [], checkedAt: '' })
        if (channel === 'mossInferDownloadState') return send(res, 200, null)
        send(res, 500, { error: 'web ipc channel not available: ' + channel })
        return
      }
      if (method === 'GET' && pathname === '/api/studio/bootstrap') {
        send(res, 200, {
          projects: [...projects.values()].map(summary),
          instances: [],
          models: webCatalog(),
          gallery: { items: gallery },
        })
        return
      }
      if (method === 'GET' && pathname === '/api/models') {
        send(res, 200, webCatalog())
        return
      }
      if (method === 'GET' && pathname === '/api/projects') {
        send(res, 200, [...projects.values()].map(summary))
        return
      }
      if (method === 'POST' && pathname === '/api/projects') {
        return saveProjectRequest(res, await body(req))
      }
      if (pathname.startsWith('/api/projects/')) {
        const id = decodeURIComponent(pathname.slice('/api/projects/'.length))
        if (method === 'GET') {
          send(res, 200, projects.get(id) ?? null)
          return
        }
        if (method === 'DELETE') {
          projects.delete(id)
          send(res, 200, true)
          return
        }
      }
      if (method === 'GET' && pathname === '/api/jobs') {
        send(res, 200, jobs)
        return
      }
      if (method === 'GET' && pathname.startsWith('/api/jobs/')) {
        if (pollFailure && pathname.split('/').length === 4) {
          send(res, pollFailure, { error: pollFailure === 401 ? '访问码无效或已过期' : '读取进度失败' })
          return
        }
        const id = decodeURIComponent(pathname.slice('/api/jobs/'.length))
        const job = jobs.find((item) => item['id'] === id)
        if (!job) {
          send(res, 404, { error: 'no job' })
          return
        }
        send(res, 200, job)
        return
      }
      if (method === 'POST' && pathname === '/api/engine-jobs') {
        const payload = await body(req)
        engineJobs.push(payload)
        if (engineHold) {
          const wait = engineHold
          engineHold = null
          await wait
        }
        const id = `job-${nextJob++}`
        const job: Record<string, unknown> = {
          id,
          instanceId: 'engine',
          instanceName: payload['modelName'] ?? 'MossInfer',
          workspace: 'clover',
          projectId: payload['projectId'],
          canvasId: payload['canvasId'],
          canvasTitle: payload['canvasTitle'],
          canvasLineage: payload['canvasLineage'],
          kind: 'inference',
          mode: 'runner',
          engine: 'mossinfer',
          state: 'queued',
          stage: 'idle',
          params: payload,
          steps: payload['steps'],
          progress: { stage: 'idle', current: 0, total: Number(payload['steps'] ?? 20), percent: 0 },
          startedAt: new Date().toISOString(),
        }
        jobs.unshift(job)
        send(res, 200, job as unknown as JobRecord)
        broadcast(Events.job, job)
        return
      }
      if (method === 'POST' && pathname.startsWith('/api/jobs/') && pathname.endsWith('/cancel')) {
        const id = decodeURIComponent(pathname.slice('/api/jobs/'.length, -'/cancel'.length))
        cancels.push(id)
        const job = jobs.find((item) => item['id'] === id) ?? null
        if (job) {
          job['state'] = 'canceled'
          broadcast(Events.job, job)
        }
        send(res, 200, job)
        return
      }
      if (method === 'GET' && pathname === '/api/gallery') {
        send(res, 200, { items: gallery })
        return
      }
      if (method === 'GET' && pathname === '/api/studio/picture') {
        res.writeHead(200, { 'content-type': 'image/png', 'content-length': PIXEL.byteLength })
        res.end(PIXEL)
        return
      }
      if (method === 'GET' && pathname === '/api/gallery/file') {
        res.writeHead(200, { 'content-type': 'image/png', 'content-length': PIXEL.byteLength })
        res.end(PIXEL)
        return
      }
      send(res, 404, { error: 'not found' })
    })().catch((cause: unknown) => send(res, 500, { error: String(cause) }))
  })
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const ticket = url.searchParams.get('ticket') ?? ''
    const byTicket = ticket !== '' && wsTickets.delete(ticket)
    const given = req.headers.authorization === `Bearer ${token}` || byTicket
    if (url.pathname !== '/ws' || !given || expired) {
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (client) => {
      sockets.add(client)
      client.on('close', () => sockets.delete(client))
      client.send(JSON.stringify({ type: 'hello', service: 'clover-backend', version: 1 }))
      client.send(JSON.stringify({ type: 'event', channel: Events.gpuTelemetry, payload: gpuTelemetryFixture() }))
    })
  })
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0

  return {
    url: `http://127.0.0.1:${port}/#token=${token}`,
    token,
    saves,
    engineJobs,
    cancels,
    projects,
    jobs,
    holdNextSave() {
      saveHold = new Promise((resolveHold) => {
        saveRelease = resolveHold
      })
    },
    releaseSave() {
      saveRelease?.()
      saveRelease = null
    },
    holdNextEngineJob() {
      engineHold = new Promise((resolveHold) => {
        engineRelease = resolveHold
      })
    },
    releaseEngineJob() {
      engineRelease?.()
      engineRelease = null
    },
    completeJob(id: string) {
      const job = jobs.find((item) => item['id'] === id)
      if (!job) return
      job['state'] = 'succeeded'
      job['stage'] = 'save'
      job['progress'] = { stage: 'save', current: Number(job['steps'] ?? 20), total: Number(job['steps'] ?? 20), percent: 100 }
      job['outputs'] = [{ path: `/outputs/${id}.png`, width: 1024, height: 1024, seed: 1 }]
      job['preview'] = { path: `/previews/${id}.png`, step: 20, total: 20, seq: 5 }
      broadcast(Events.job, job)
      job['endedAt'] = new Date().toISOString()
      job['exitCode'] = 0
      delete job['preview']
      broadcast(Events.job, job)
      gallery = [
        {
          id: `g-${id}`,
          name: `${id}.png`,
          path: `/outputs/${id}.png`,
          width: 1024,
          height: 1024,
          createdAt: new Date().toISOString(),
        } as unknown as GalleryItem,
      ]
    },
    failPollsWith(status: number) {
      pollFailure = status
    },
    clearPollFailure() {
      pollFailure = null
    },
    expire() {
      expired = true
    },
    close: () => {
      for (const client of sockets) client.terminate()
      wss.close()
      server.closeAllConnections()
      return new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    },
  }
}

export function seededProjects(): ProjectDocument[] {
  return [
    projectDoc(
      'pa',
      '项目 A',
      layoutCanvas('layout-1', { prompt: '旧项目', summary: { caption: '', meta: [], canvas: 'single' }, seed: 0 }),
    ),
    projectDoc(
      'pb',
      '项目 B',
      layoutCanvas('layout-1', { prompt: 'B 项目', summary: { caption: '', meta: [], canvas: 'single' }, seed: 0 }),
    ),
  ]
}
