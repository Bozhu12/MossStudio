import { randomBytes } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { app, utilityProcess, type UtilityProcess } from 'electron'
import type { BackendInfo, WebAccessInfo } from '@shared/backend'
import { webEventPayload } from '@shared/webPolicy'
import { resolveSourcePolicy } from '../lib/localPath'
import { onEmit } from '../lib/events'
import { activeJobInputPaths, cancelJob, getJob, listJobs } from './supervisor'
import { errorCode } from '../lib/codedError'
import { accountService } from './account/service'
import { startRequestedEngineJob } from './engineJobStart'
import { importImageBytes, saveMask } from './studioAssets'
import { getCatalog } from './models'
import { listGallery, readGalleryFile, readStudioPicture } from './gallery'
import { deleteProject, getProject, listProjects } from './projects'
import { recordPassiveFailure } from './feedback'
import { getSettings } from './settings'
import { webIpcInvoke } from './webIpc'

let child: UtilityProcess | null = null
let info: BackendInfo = { ready: false, url: null, token: null }
let unsubscribe: (() => void) | null = null
let stopping = false

function handleRpc(source: UtilityProcess, message: Record<string, unknown>): void {
  if (source !== child) return
  const id = String(message['id'] ?? '')
  const method = String(message['method'] ?? '')
  const params = (message['params'] ?? {}) as Record<string, unknown>
  // Replies go only to the process that asked; a restarted backend can never receive an older request's answer.
  const respond = (result: unknown, error?: string, code?: string): void => {
    if (source !== child) return
    try {
      source.postMessage(error ? { type: 'rpc-result', id, error, ...(code ? { code } : {}) } : { type: 'rpc-result', id, result })
    } catch {
      // child gone
    }
  }
  void (async () => {
    try {
      if (method === 'startEngineJob') {
        // LoRA ids are resolved and image inputs validated (paths, limits, engine support).
        const input = (params['input'] ?? params) as Record<string, unknown>
        const startJob = startRequestedEngineJob as unknown as (
          raw: Record<string, unknown>,
          options: { web?: boolean },
        ) => Promise<unknown>
        respond(await startJob(input, { web: params['web'] === true }))
      } else if (method === 'importImage') {
        // The LAN web UI uploads the picture's bytes (it has no local path).
        respond(await importImageBytes(String(params['projectId'] ?? ''), Buffer.from(String(params['base64'] ?? ''), 'base64')))
      } else if (method === 'saveMask') {
        respond(
          await saveMask(
            String(params['projectId'] ?? ''),
            String(params['canvasId'] ?? ''),
            Buffer.from(String(params['base64'] ?? ''), 'base64'),
            { inUse: activeJobInputPaths() },
          ),
        )
      } else if (method === 'cancelJob') {
        respond(await cancelJob(String(params['id'] ?? '')))
      } else if (method === 'getJob') {
        respond(await getJob(String(params['id'] ?? '')))
      } else if (method === 'listJobs') {
        respond(await listJobs())
      } else if (method === 'listProjects') {
        respond(listProjects())
      } else if (method === 'getProject') {
        respond(getProject(String(params['id'] ?? '')))
      } else if (method === 'saveProject') {
        respond(await webIpcInvoke({ channel: 'projectSave', payload: params }))
      } else if (method === 'deleteProject') {
        deleteProject(String(params['id'] ?? ''))
        respond(true)
      } else if (method === 'listModels') {
        const listCatalog = getCatalog as unknown as (
          settings: ReturnType<typeof getSettings>,
          force: boolean,
          policy: ReturnType<typeof resolveSourcePolicy>,
        ) => Promise<unknown>
        respond(await listCatalog(getSettings(), false, resolveSourcePolicy(getSettings(), true)))
      } else if (method === 'listGallery') {
        respond(await listGallery(getSettings(), params as never))
      } else if (method === 'galleryFile') {
        respond(await readGalleryFile(String(params['path'] ?? '')))
      } else if (method === 'studioPicture') {
        respond(await readStudioPicture(String(params['path'] ?? '')))
      } else if (method === 'accountStatus') {
        respond(await accountService.status())
      } else if (method === 'accountStart') {
        respond(await accountService.startLogin({ email: String(params['email'] ?? '') }))
      } else if (method === 'accountVerify') {
        respond(await accountService.verifyLogin({ email: String(params['email'] ?? ''), code: String(params['code'] ?? '') }))
      } else if (method === 'accountLogout') {
        respond(await accountService.logout())
      } else if (method === 'accountGuide') {
        respond(await accountService.latestGuide())
      } else if (method === 'adminUsers') {
        respond(await accountService.adminListUsers())
      } else if (method === 'adminUserStatus') {
        respond(await accountService.adminSetUserStatus(params as never))
      } else if (method === 'adminAllowed') {
        respond(await accountService.adminListAllowed())
      } else if (method === 'adminAllowedAdd') {
        respond(await accountService.adminAddAllowed(params as never))
      } else if (method === 'adminAllowedUpdate') {
        respond(await accountService.adminUpdateAllowed(params as never))
      } else if (method === 'webIpc') {
        respond(await webIpcInvoke(params))
      } else if (method === 'adminAllowedDelete') {
        respond(await accountService.adminDeleteAllowed(params as never))
      } else {
        respond(null, `unknown backend method: ${method}`)
      }
    } catch (error) {
      respond(null, error instanceof Error ? error.message : String(error), errorCode(error))
    }
  })()
}

export async function startBackend(): Promise<BackendInfo> {
  stopping = false
  const token = randomBytes(24).toString('hex')
  const desktopKey = randomBytes(16).toString('hex')
  const ready = new Promise<BackendInfo>((resolve) => {
    const timer = setTimeout(() => resolve({ ready: false, url: null, token: null, error: 'backend startup timeout' }), 8000)
    try {
      child = utilityProcess.fork(join(__dirname, 'backend.js'), [], {
        env: {
          ...process.env,
          CLOVER_BACKEND_TOKEN: token,
          CLOVER_DESKTOP_KEY: desktopKey,
          CLOVER_BACKEND_HOST: getSettings().lanWebEnabled ? '0.0.0.0' : '127.0.0.1',
          CLOVER_WEB_ROOT: join(app.getAppPath(), 'out', 'renderer'),
          CLOVER_BACKEND_PORT: String(getSettings().lanWebPort ?? 0),
        },
        stdio: 'pipe',
      })
    } catch (error) {
      clearTimeout(timer)
      resolve({ ready: false, url: null, token: null, error: error instanceof Error ? error.message : String(error) })
      return
    }
    const started = child
    started.on('message', (message: unknown) => {
      if (started !== child) return
      const payload = message as Record<string, unknown>
      if (payload?.['type'] === 'ready') {
        clearTimeout(timer)
        const port = Number(payload['port'] ?? 0)
        resolve({ ready: true, url: `http://127.0.0.1:${port}`, token, desktopKey } as BackendInfo)
        return
      }
      if (payload?.['type'] === 'rpc') handleRpc(started, payload)
    })
    started.on('exit', (code) => {
      if (started !== child) return
      const unexpected = !stopping && code !== 0
      info = { ready: false, url: null, token: null, error: `backend exited (${code})` }
      if (unexpected) {
        recordPassiveFailure({
          id: 'backend_exit',
          label: '本地生成服务异常退出',
          kind: 'backend_exit',
          summary: `Local backend utility process exited (code ${code ?? 'unknown'})`,
          operation: 'recover',
          stage: 'recovery',
          outcome: 'failed',
          scene: 'backend',
          flow: 'app',
          step: 'local_backend',
          reason: 'unknown',
        })
      }
      if (!info.ready) {
        clearTimeout(timer)
        resolve(info)
      }
    })
    started.stderr?.on('data', (chunk: Buffer) => {
      const line = chunk.toString().trim()
      if (line) console.error(`[backend] ${line}`)
    })
  })
  info = await ready
  if (info.ready) {
    unsubscribe = onEmit((channel, payload) => {
      const event = webEventPayload(channel, payload)
      if (!event.forward) return
      try {
        child?.postMessage({ type: 'event', channel, payload: event.payload })
      } catch {
        // child gone
      }
    })
    console.log(`[backend] ${info.url}`)
  } else if (info.error) {
    console.error(`[backend] ${info.error}`)
  }
  return info
}

export function getBackendInfo(): BackendInfo {
  return info
}

export function stopBackend(): void {
  stopping = true
  unsubscribe?.()
  unsubscribe = null
  try {
    child?.kill()
  } catch {
    // ignore
  }
  child = null
  info = { ready: false, url: null, token: null }
}

export function getWebAccessInfo(): WebAccessInfo {
  if (!info.ready || !info.url || !info.token) {
    return { ready: false, urls: [], token: null, port: null, instanceId: null, error: info.error ?? '后端尚未就绪' }
  }
  const port = Number(new URL(info.url).port)
  const token = encodeURIComponent(info.token)
  const instanceId = getSettings().lanWebInstanceId
  const suffix = instanceId ? `&instance=${encodeURIComponent(instanceId)}` : ''
  const hosts: Array<{ host: string; score: number }> = [{ host: '127.0.0.1', score: 100 }]
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family !== 'IPv4' || address.internal) continue
      if (address.address.startsWith('169.254.')) continue
      const virtual = /^(bridge|utun|docker|vbox|vmnet|veth|virbr|vEthernet|VirtualBox|VMware|Tailscale|ZeroTier)/i.test(name)
      const wired = /^(en0|en1|eth0|wlan|wi-?fi|ethernet)/i.test(name)
      hosts.push({ host: address.address, score: virtual ? 50 : wired ? 10 : 20 })
    }
  }
  const unique = [...new Map(hosts.map((item) => [item.host, item])).values()].sort((a, b) => a.score - b.score).map((item) => item.host)
  return {
    ready: true,
    token: info.token,
    port,
    instanceId,
    urls: unique.map((host) => `http://${host}:${port}/#token=${token}${suffix}`),
  }
}
