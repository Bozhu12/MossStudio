import { Events, Ipc } from '@shared/channels'
import type { AuthSession } from '@shared/account'
import type { GallerySaveResult, IpcResult, JobRecord, Settings } from '@shared/types'
import type { UpdateRestartResult, UpdaterState } from '@shared/update'

export interface WebBridgeOptions {
  token: string
  origin: string
  onUnauthorized: () => void
}

const TOKEN_KEY = 'mossstudio.web.token'
const LORA_KEY = 'mossstudio.web.loraProfiles'
const IDLE_UPDATER: UpdaterState = {
  supported: false,
  unsupportedReason: '网页版不检查应用更新',
  current: 'web',
  channel: 'stable',
  autoDownload: false,
  phase: 'idle',
  checkedAt: null,
  available: null,
  progress: null,
  pending: null,
  readyAt: null,
  updatedFrom: null,
  previous: null,
  canRollback: false,
  minimumVersion: null,
  required: false,
  busy: [],
  restartWhenIdle: false,
  error: null,
  announcements: [],
  skippedVersion: null,
  failedVersion: null,
  failedNotice: false,
}
const STATE_RANK: Record<string, number> = { queued: 0, starting: 1, running: 2, succeeded: 3, failed: 3, canceled: 3 }
const STAGE_RANK: Record<string, number> = { idle: 0, ready: 1, load: 2, text: 3, denoise: 4, decode: 5, save: 6 }

function ensureRandomUUID(): void {
  const source = globalThis.crypto as Crypto & { randomUUID?: () => string }
  if (!source || typeof source.randomUUID === 'function') return
  const make = (): string => {
    const bytes = new Uint8Array(16)
    source.getRandomValues(bytes)
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  try {
    Object.defineProperty(source, 'randomUUID', { value: make, configurable: true })
  } catch {
    try {
      Object.defineProperty(Object.getPrototypeOf(source), 'randomUUID', { value: make, configurable: true })
    } catch {
      // already defined or frozen
    }
  }
}
ensureRandomUUID()

function ownerLocalSession(loggedOut: boolean): AuthSession {
  return { authenticated: !loggedOut, email: null, isAdmin: false, owner: !loggedOut, projectId: null, machineCode: '', configError: null }
}

function webSettingsView(settings: Settings): Settings {
  if (settings.onboardingState === 'pending' || settings.onboardingState === 'active') {
    return { ...settings, onboardingState: 'completed' }
  }
  return settings
}

function jobProgressOf(job: JobRecord): number {
  if (typeof job.progress?.percent === 'number') return job.progress.percent
  return job.progress?.current ?? 0
}

function jobNewer(incoming: JobRecord, current: JobRecord | undefined): boolean {
  if (!current) return true
  const incomingRank = STATE_RANK[incoming.state] ?? 0
  const currentRank = STATE_RANK[current.state] ?? 0
  if (incomingRank !== currentRank) return incomingRank > currentRank
  if (incomingRank < 3) {
    const stage = (STAGE_RANK[incoming.stage] ?? 0) - (STAGE_RANK[current.stage] ?? 0)
    if (stage !== 0) return stage > 0
    if (incoming.state === 'queued' && current.state === 'queued') {
      const incomingQueue = incoming.queuePosition ?? Number.MAX_SAFE_INTEGER
      const currentQueue = current.queuePosition ?? Number.MAX_SAFE_INTEGER
      if (incomingQueue !== currentQueue) return incomingQueue < currentQueue
    }
    const incomingSeq = incoming.preview?.seq ?? -1
    const currentSeq = current.preview?.seq ?? -1
    if (incomingSeq !== currentSeq) return incomingSeq > currentSeq
    const progress = jobProgressOf(incoming) - jobProgressOf(current)
    if (progress !== 0) return progress > 0
    return incoming.error?.message !== current.error?.message
  }
  const incomingEnded = incoming.endedAt ?? ''
  const currentEnded = current.endedAt ?? ''
  if (incomingEnded !== currentEnded) return incomingEnded > currentEnded
  if (incoming.exitCode !== current.exitCode) return incoming.exitCode !== undefined && current.exitCode === undefined
  const incomingOutputs = incoming.outputs?.length ?? 0
  const currentOutputs = current.outputs?.length ?? 0
  if (incomingOutputs !== currentOutputs) return incomingOutputs > currentOutputs
  if (incoming.error?.message !== current.error?.message) return true
  const incomingSeq = incoming.preview?.seq ?? -1
  const currentSeq = current.preview?.seq ?? -1
  if (incomingSeq !== currentSeq) return incomingSeq === -1 || incomingSeq > currentSeq
  const progress = jobProgressOf(incoming) - jobProgressOf(current)
  return progress > 0
}

export function installWebBridge({ token, origin, onUnauthorized }: WebBridgeOptions): () => void {
  let stopped = false
  let unauthorized = false
  let loggedOut = false
  let resyncAttempted = false
  /** True only after a complete /api/jobs snapshot succeeded; events in the cache do not count. */
  let jobsSnapshotComplete = false
  let jobListFinished = false
  let jobListRetryTimer: number | null = null
  let activeResync: { buffer: Array<{ channel: string; payload: unknown }> } | null = null
  let connectGeneration = 0
  let reconnectTimer: number | null = null
  let handshakeTimer: number | null = null
  let resyncTimer: number | null = null
  let resyncRetries = 0
  const listeners = new Map<string, Set<(data: unknown) => void>>()
  const latestJobs = new Map<string, JobRecord>()
  const pickedFiles = new Map<string, { name: string; bytes: Uint8Array }>()
  let pickSeq = 0
  let socket: WebSocket | null = null

  const dispatchRaw = (channel: string, payload: unknown): void => {
    for (const listener of listeners.get(channel) ?? []) {
      try {
        listener(payload)
      } catch {
        // one bad listener must not stop the others
      }
    }
  }

  function mergeJob(job: JobRecord): JobRecord {
    const previous = latestJobs.get(job.id)
    if (!previous) {
      latestJobs.set(job.id, job)
      return job
    }
    if (jobNewer(job, previous)) {
      latestJobs.set(job.id, job)
      return job
    }
    return previous
  }

  function dispatchEvent(channel: string, payload: unknown): void {
    if (channel === Events.job) {
      const job = payload as JobRecord
      if (!job || typeof job.id !== 'string') return
      if (!jobNewer(job, latestJobs.get(job.id))) return
      latestJobs.set(job.id, job)
    }
    if (channel === Events.settingsChanged && payload && typeof payload === 'object') {
      dispatchRaw(channel, webSettingsView(payload as Settings))
      return
    }
    dispatchRaw(channel, payload)
  }

  function failUnauthorized(): void {
    if (unauthorized) return
    unauthorized = true
    onUnauthorized()
  }

  async function consume<T>(url: string, init: RequestInit, timeoutMs: number, read: (response: Response) => Promise<T>): Promise<T> {
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(url, { ...init, signal: controller.signal })
      if (response.status === 401) failUnauthorized()
      return await read(response)
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw new Error('与电脑的连接超时，请检查局域网')
      throw error
    } finally {
      window.clearTimeout(timer)
    }
  }

  async function parse<T>(response: Response): Promise<T> {
    const text = await response.text()
    let body: unknown = null
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      body = null
    }
    if (!response.ok) {
      const raw = body && typeof body === 'object' && 'error' in body ? (body as { error: unknown }).error : undefined
      const message =
        typeof raw === 'string'
          ? raw
          : raw && typeof raw === 'object' && 'message' in raw
            ? String((raw as { message: unknown }).message)
            : 'HTTP ' + response.status
      const code =
        body &&
        typeof body === 'object' &&
        typeof (body as { code?: unknown }).code === 'string' &&
        /^E_[A-Z0-9_]+$/.test((body as { code: string }).code)
          ? (body as { code: string }).code
          : undefined
      throw Object.assign(new Error(message), code ? { code } : {})
    }
    return body as T
  }

  async function request<T>(url: string, init: RequestInit, timeoutMs: number): Promise<T> {
    return consume(url, init, timeoutMs, async (response) => parse<T>(response))
  }
  const http = <T>(path: string, init?: RequestInit): Promise<T> =>
    request<T>(
      origin + path,
      { ...init, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...(init?.headers ?? {}) } },
      20_000,
    )
  const upload = <T>(path: string, bytes: Uint8Array): Promise<T> =>
    request<T>(origin + path, { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: bytes as unknown as BodyInit }, 60_000)
  const rpc = <T>(channel: string, payload?: unknown): Promise<T> =>
    http<T>('/api/ipc', { method: 'POST', body: JSON.stringify({ channel, payload }) })
  const pictureUrlBase = (path: string, seq?: number): string =>
    origin + '/api/studio/picture?path=' + encodeURIComponent(path) + (seq === undefined ? '' : '&seq=' + encodeURIComponent(String(seq)))
  const pictureCache = new Map<string, Promise<string>>()
  const PICTURE_CACHE_LIMIT = 256
  function pictureBlobUrl(file: string, seq?: number): Promise<string> {
    const key = file + '\0' + (seq ?? '')
    const cached = pictureCache.get(key)
    if (cached) return cached
    const pending = consume(pictureUrlBase(file, seq), { headers: { authorization: 'Bearer ' + token } }, 30_000, async (response) => {
      if (!response.ok)
        throw new Error(
          response.status === 404 || response.status === 403 ? '文件不在允许的图片目录中' : '图片读取失败（HTTP ' + response.status + '）',
        )
      return URL.createObjectURL(new Blob([(await response.arrayBuffer()) as unknown as BlobPart]))
    })
    pictureCache.set(key, pending)
    if (pictureCache.size > PICTURE_CACHE_LIMIT) {
      const oldest = pictureCache.keys().next().value
      if (oldest !== undefined && oldest !== key) {
        const old = pictureCache.get(oldest)
        pictureCache.delete(oldest)
        void old?.then((url) => window.setTimeout(() => URL.revokeObjectURL(url), 60_000)).catch(() => undefined)
      }
    }
    pending.catch(() => {
      if (pictureCache.get(key) === pending) pictureCache.delete(key)
    })
    return pending
  }
  async function pictureBytes(path: string): Promise<Uint8Array> {
    return consume(pictureUrlBase(path), { headers: { authorization: 'Bearer ' + token } }, 30_000, async (response) => {
      if (!response.ok)
        throw new Error(
          response.status === 404 || response.status === 403 ? '文件不在允许的图片目录中' : '图片读取失败（HTTP ' + response.status + '）',
        )
      return new Uint8Array(await response.arrayBuffer())
    })
  }

  function readLoraProfiles(): Record<string, unknown> {
    try {
      const raw = window.localStorage.getItem(LORA_KEY)
      const parsed = raw ? (JSON.parse(raw) as unknown) : {}
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }

  async function pickImages(): Promise<string[]> {
    pickedFiles.clear()
    if (typeof document === 'undefined') return []
    return new Promise<string[]>((resolvePick) => {
      const input = document.createElement('input')
      input.type = 'file'
      input.multiple = true
      input.accept = 'image/png,image/jpeg,image/webp'
      input.style.display = 'none'
      document.body.appendChild(input)
      const finish = (paths: string[]): void => {
        input.remove()
        resolvePick(paths)
      }
      input.addEventListener('change', () => {
        void (async () => {
          const paths: string[] = []
          for (const file of Array.from(input.files ?? [])) {
            const id = `web-file://${++pickSeq}/${encodeURIComponent(file.name)}`
            pickedFiles.set(id, { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) })
            paths.push(id)
          }
          finish(paths)
        })()
      })
      input.addEventListener('cancel', () => finish([]))
      input.click()
    })
  }

  function scheduleJobResync(): void {
    if (stopped || jobListRetryTimer !== null) return
    jobListRetryTimer = window.setTimeout(() => {
      jobListRetryTimer = null
      if (!stopped) void resyncJobs()
    }, 2000)
  }

  async function resyncJobs(retry = 0): Promise<void> {
    const session = { buffer: [] as Array<{ channel: string; payload: unknown }> }
    activeResync = session
    const release = (): Array<{ channel: string; payload: unknown }> => {
      if (activeResync === session) activeResync = null
      return session.buffer.splice(0)
    }
    try {
      const initial = !resyncAttempted
      resyncAttempted = true
      const list = await http<JobRecord[]>('/api/jobs')
      jobsSnapshotComplete = true
      for (const job of list) {
        const previous = latestJobs.get(job.id)
        if (!jobNewer(job, previous)) continue
        latestJobs.set(job.id, job)
        if (!initial || previous || jobListFinished) dispatchRaw(Events.job, job)
      }
      resyncRetries = 0
      for (const event of release()) dispatchEvent(event.channel, event.payload)
    } catch {
      for (const event of release()) dispatchEvent(event.channel, event.payload)
      if (stopped || retry >= 2) return
      if (resyncTimer !== null) window.clearTimeout(resyncTimer)
      resyncTimer = window.setTimeout(
        () => {
          resyncTimer = null
          if (!stopped) void resyncJobs(retry + 1)
        },
        2000 + resyncRetries++ * 2000,
      )
    }
  }

  const connect = (): void => {
    if (stopped || unauthorized) return
    const generation = ++connectGeneration
    void (async () => {
      try {
        const { ticket } = await http<{ ticket: string }>('/api/ws-ticket', { method: 'POST' })
        if (stopped || unauthorized || generation !== connectGeneration) return
        const url = origin.replace(/^http/, 'ws') + '/ws?ticket=' + encodeURIComponent(ticket)
        const ws = new WebSocket(url)
        socket = ws
        let opened = false
        const clearHandshake = (): void => {
          if (handshakeTimer !== null) window.clearTimeout(handshakeTimer)
          handshakeTimer = null
        }
        const scheduleReconnect = (): void => {
          if (stopped || generation !== connectGeneration || reconnectTimer !== null) return
          reconnectTimer = window.setTimeout(() => {
            reconnectTimer = null
            connect()
          }, 1500)
        }
        handshakeTimer = window.setTimeout(() => {
          handshakeTimer = null
          if (stopped || opened || generation !== connectGeneration) return
          try {
            ws.close()
          } catch {
            // already closed
          }
          scheduleReconnect()
        }, 10_000)
        ws.onopen = () => {
          opened = true
          clearHandshake()
          if (!stopped && generation === connectGeneration) void resyncJobs()
        }
        ws.onmessage = (event) => {
          try {
            const message = JSON.parse(String(event.data)) as { type?: string; channel?: string; payload?: unknown }
            if (message.type !== 'event' || !message.channel) return
            if (activeResync) activeResync.buffer.push({ channel: message.channel, payload: message.payload })
            else dispatchEvent(message.channel, message.payload)
          } catch {
            // ignore malformed frames
          }
        }
        ws.onclose = () => {
          clearHandshake()
          scheduleReconnect()
        }
      } catch {
        if (stopped || unauthorized) return
        if (reconnectTimer !== null) return
        reconnectTimer = window.setTimeout(() => {
          reconnectTimer = null
          connect()
        }, 1500)
      }
    })()
  }
  connect()

  async function handle(channel: string, payload: unknown): Promise<unknown> {
    const input = (payload ?? {}) as Record<string, unknown>
    switch (channel) {
      case Ipc.settingsGet:
        return webSettingsView((await rpc<Settings>('settingsGet')) as Settings)
      case Ipc.settingsUpdate:
        return webSettingsView((await rpc<Settings>('settingsUpdate', input)) as Settings)
      case Ipc.authStatus:
      case Ipc.authUseLocal:
        return ownerLocalSession(loggedOut)
      case Ipc.authLogout: {
        loggedOut = true
        stopBridge()
        window.sessionStorage.removeItem(TOKEN_KEY)
        onUnauthorized()
        return true
      }
      case Ipc.authStart:
      case Ipc.authVerify:
        throw new Error('网页端使用访问码进入本机主人模式，邮箱验证码登录请在桌面端进行')
      case Ipc.backendInfo:
        return { ready: true, url: origin, token }
      case Ipc.projectsList:
        return http('/api/projects')
      case Ipc.projectGet:
        return http('/api/projects/' + encodeURIComponent(String(input['id'] ?? '')))
      case Ipc.projectSave:
        return rpc('projectSave', input)
      case Ipc.projectDelete:
        await http('/api/projects/' + encodeURIComponent(String(input['id'] ?? '')), { method: 'DELETE' })
        return true
      case Ipc.modelsCatalog:
        return http('/api/models')
      case Ipc.jobList: {
        try {
          const list = await http<JobRecord[]>('/api/jobs')
          const merged = list.map(mergeJob)
          const known = new Set(merged.map((job) => job.id))
          for (const [id, job] of latestJobs) if (!known.has(id)) merged.push(job)
          jobsSnapshotComplete = true
          jobListFinished = true
          return merged
        } catch {
          jobListFinished = true
          scheduleJobResync()
          if (!jobsSnapshotComplete) throw new Error('任务列表暂不可用')
          return [...latestJobs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt))
        }
      }
      case Ipc.jobGet: {
        const job = await http<JobRecord | null>('/api/jobs/' + encodeURIComponent(String(input['id'] ?? '')))
        return job && typeof job.id === 'string' ? mergeJob(job) : job
      }
      case Ipc.jobCancel:
        return http('/api/jobs/' + encodeURIComponent(String(input['id'] ?? '')) + '/cancel', { method: 'POST' })
      case Ipc.engineStatus:
        return rpc('engineStatus')
      case Ipc.engineFeatures:
        return rpc('engineFeatures', input)
      case Ipc.gpuInventory:
        return rpc('gpuInventory')
      case Ipc.gpuInventoryRefresh:
        return rpc('gpuInventoryRefresh')
      case Ipc.devicesList:
        return rpc('devicesList')
      case Ipc.hostsList:
        return rpc('hostsList')
      case Ipc.controlAdaptersList:
        return rpc('controlAdaptersList')
      case Ipc.onboardingStatus:
        return rpc('onboardingStatus', input)
      case Ipc.mossInferDownloadState:
        return rpc('mossInferDownloadState')
      case Ipc.galleryList: {
        const query = new URLSearchParams()
        for (const key of ['cursor', 'limit', 'query', 'root']) {
          const value = input[key]
          if (value !== undefined && value !== null && value !== '') query.set(key, String(value))
        }
        const suffix = query.toString()
        return http('/api/gallery' + (suffix ? '?' + suffix : ''))
      }
      case Ipc.gallerySaveAs: {
        const path = String(input['path'] ?? '')
        const bytes = await pictureBytes(path)
        const url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart]))
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = path.split(/[\\/]/).pop() || 'image.png'
        document.body.appendChild(anchor)
        anchor.click()
        anchor.remove()
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
        return { path } satisfies GallerySaveResult
      }
      case Ipc.galleryCopyImage:
        throw new Error('网页版不支持复制图片到剪贴板，请在桌面端操作或使用「另存为」')
      case Ipc.galleryReveal:
      case Ipc.openPath:
      case Ipc.galleryStartDrag:
        throw new Error('网页版不能操作本机文件夹，请在桌面端操作')
      case Ipc.galleryItem:
        throw new Error('网页版暂不支持查看图片详情，请在桌面端操作')
      case Ipc.loraProfilesList:
        return readLoraProfiles()
      case Ipc.loraProfilesSave: {
        const loraId = String(input['loraId'] ?? '')
        if (!loraId) throw new Error('缺少 LoRA 标识')
        const all = readLoraProfiles()
        const record = { ...input, updatedAt: new Date().toISOString() }
        all[loraId] = record
        window.localStorage.setItem(LORA_KEY, JSON.stringify(all))
        return record
      }
      case Ipc.loraProfilesInspect:
        return null
      case Ipc.pickImages:
        return pickImages()
      case Ipc.studioImportImage: {
        const projectId = encodeURIComponent(String(input['projectId'] ?? ''))
        let bytes: Uint8Array | null = null
        if (input['bytes'] instanceof Uint8Array && input['bytes'].length) bytes = input['bytes']
        else if (typeof input['path'] === 'string' && input['path']) {
          const path = input['path']
          const picked = pickedFiles.get(path)
          if (picked) {
            bytes = picked.bytes
            pickedFiles.delete(path)
          } else {
            bytes = await pictureBytes(path)
          }
        }
        if (!bytes) throw new Error('请选择一张本地图片')
        return upload('/api/studio/import-image?projectId=' + projectId, bytes)
      }
      case Ipc.studioSaveMask: {
        const png = input['png']
        let bytes: Uint8Array | null = null
        if (png instanceof Uint8Array) bytes = png
        else if (typeof png === 'string') {
          const base64 = png.includes(',') ? png.slice(png.indexOf(',') + 1) : png
          bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
        }
        if (!bytes) throw new Error('遮罩数据无效')
        const query =
          'projectId=' +
          encodeURIComponent(String(input['projectId'] ?? '')) +
          '&canvasId=' +
          encodeURIComponent(String(input['canvasId'] ?? ''))
        return upload('/api/studio/save-mask?' + query, bytes)
      }
      case Ipc.windowControl:
        return { maximized: false }
      case Ipc.openExternal: {
        const url = String(input['url'] ?? '')
        if (/^https?:\/\//.test(url)) window.open(url, '_blank', 'noopener')
        return true
      }
      case Ipc.pickDialog:
        return null
      case Ipc.updateState:
      case Ipc.updateCheck:
      case Ipc.updateDownload:
      case Ipc.updateCancel:
      case Ipc.updateRollback:
      case Ipc.updateSetChannel:
      case Ipc.updateSetAutoDownload:
      case Ipc.updateUnskip:
      case Ipc.updateRetryFailed:
      case Ipc.updateDismissFailed:
        return IDLE_UPDATER
      case Ipc.updateRestart:
      case Ipc.updateRestartWhenIdle:
        return { status: 'unsupported', reason: '网页版不支持应用更新' } satisfies UpdateRestartResult
      case Ipc.diagnosticsList:
      case Ipc.downloadsList:
      case Ipc.launchQueueList:
        return []
      case Ipc.launchQueueUpsert:
        return input
      case Ipc.feedbackReportRendererError:
        return { recorded: false }
      case Ipc.announcementsDismiss:
      case Ipc.diagnosticsDismiss:
      case Ipc.diagnosticsClear:
      case Ipc.launchQueueRemove:
        return true
      default:
        throw new Error('网页版暂不支持该操作：' + channel)
    }
  }

  const api = {
    web: true,
    pictureUrl: pictureBlobUrl,
    platform: 'win32',
    version: 'web',
    acrylic: false,
    windowKind: 'creator' as const,
    channel: 'web',
    pathForFile: (): string => '',
    async invoke<T = unknown>(channel: string, payload?: unknown): Promise<IpcResult<T>> {
      try {
        return { ok: true, data: (await handle(channel, payload)) as T }
      } catch (error) {
        const code =
          error instanceof Error && typeof (error as unknown as { code?: unknown }).code === 'string'
            ? (error as unknown as { code: string }).code
            : 'E_WEB'
        return { ok: false, error: { code, message: error instanceof Error ? error.message : String(error) } }
      }
    },
    on(channel: string, callback: (data: unknown) => void): () => void {
      const set = listeners.get(channel) ?? new Set()
      set.add(callback)
      listeners.set(channel, set)
      return () => {
        set.delete(callback)
      }
    },
  }
  ;(window as unknown as { clover: typeof api }).clover = api
  window.sessionStorage.setItem(TOKEN_KEY, token)
  window.localStorage.removeItem(TOKEN_KEY)

  function stopBridge(): void {
    stopped = true
    connectGeneration += 1
    if (reconnectTimer !== null) window.clearTimeout(reconnectTimer)
    if (handshakeTimer !== null) window.clearTimeout(handshakeTimer)
    if (resyncTimer !== null) window.clearTimeout(resyncTimer)
    if (jobListRetryTimer !== null) window.clearTimeout(jobListRetryTimer)
    socket?.close()
    for (const pending of pictureCache.values()) void pending.then((url) => URL.revokeObjectURL(url)).catch(() => undefined)
    pictureCache.clear()
  }
  return stopBridge
}
