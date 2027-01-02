import { Events } from './channels'
import type {
  AdapterEntry,
  Catalog,
  ControlAdapterEntry,
  JobParams,
  JobRecord,
  EngineReadiness,
  ModelEntry,
  MossInferDownloadState,
  Settings,
} from './types'
import { UI_SCALES } from './uiScale'

/** Settings the LAN web page may change: look and feel only, never paths, engines, network or hosts. */
export const WEB_SETTINGS_KEYS = ['theme', 'uiAnimation', 'uiScale', 'language', 'sidebarCollapsed'] as const
export type WebSettingsKey = (typeof WEB_SETTINGS_KEYS)[number]
export type WebSettingsPatch = Partial<Pick<Settings, WebSettingsKey>>

const THEMES = new Set(['system', 'light', 'dark'])
const ANIMATIONS = new Set(['system', 'on', 'off'])
const LANGUAGES = new Set(['zh-CN', 'en'])
const SCALES = new Set<string>(UI_SCALES)

export function webSettingsPatch(input: unknown): WebSettingsPatch {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('设置格式无效')
  const record = input as Record<string, unknown>
  const blocked = Object.keys(record).filter((key) => !(WEB_SETTINGS_KEYS as readonly string[]).includes(key))
  if (blocked.length) throw new Error(`网页端不能修改这些设置：${blocked.join('、')}；请在桌面端操作`)
  const patch: WebSettingsPatch = {}
  for (const key of WEB_SETTINGS_KEYS) {
    if (!(key in record) || record[key] === undefined) continue
    const value = record[key]
    if (key === 'theme' && typeof value === 'string' && THEMES.has(value)) patch.theme = value as Settings['theme']
    else if (key === 'uiAnimation' && typeof value === 'string' && ANIMATIONS.has(value))
      patch.uiAnimation = value as Settings['uiAnimation']
    else if (key === 'language' && typeof value === 'string' && LANGUAGES.has(value)) patch.language = value as Settings['language']
    else if (key === 'uiScale' && typeof value === 'string' && SCALES.has(value)) patch.uiScale = value as Settings['uiScale']
    else if (key === 'sidebarCollapsed' && typeof value === 'boolean') patch.sidebarCollapsed = value
    else throw new Error(`网页端设置项 ${key} 的值无效`)
  }
  return patch
}

/**
 * The settings fields the creation page and app shell need. Everything else — engine/model paths,
 * git/pip/HF mirrors and endpoints (which may carry credentials), LAN/update settings, bot/agent
 * settings — stays on the desktop.
 */
export const WEB_SETTINGS_VIEW_KEYS = [
  'theme',
  'uiAnimation',
  'uiScale',
  'language',
  'sidebarCollapsed',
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
export type WebSettingsView = Pick<Settings, (typeof WEB_SETTINGS_VIEW_KEYS)[number]>

export function webSettingsView(settings: Settings): WebSettingsView {
  const view: Record<string, unknown> = {}
  for (const key of WEB_SETTINGS_VIEW_KEYS) {
    const value = settings[key]
    if (value !== undefined) view[key] = value
  }
  return view as WebSettingsView
}

/** Event channels the web page's creation view actually uses; everything else is denied by default. */
export const WEB_EVENT_CHANNELS = [
  Events.job,
  Events.settingsChanged,
  Events.galleryChanged,
  Events.modelsChanged,
  Events.hostsChanged,
  Events.gpuInventory,
  Events.gpuTelemetry,
  Events.mossInferDownload,
] as const
const WEB_EVENT_SET = new Set<string>(WEB_EVENT_CHANNELS)

export function isWebEventChannel(channel: string): boolean {
  return WEB_EVENT_SET.has(channel)
}

const LOCAL_PATH_LIKE = /^(?:[A-Za-z]:[\\/]|\\\\|\/\/|\/|file:\/\/|~\/)/i

function looksLikeLocalPath(value: string | undefined): boolean {
  if (!value) return false
  if (/^(?:https?|wss?):\/\//i.test(value)) return false
  return LOCAL_PATH_LIKE.test(value)
}

/** A path-shaped substring inside free text: drive/UNC, file URL, POSIX home/mount/system paths (spaces included). */
const PATH_TEXT_TOKEN =
  /(?:file:\/\/[^\r\n'"，。；;、（）()【】\[\]]+|(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\r\n'"，。；;、（）()【】\[\]]+|\\\\[^\r\n'"，。；;、（）()【】\[\]]+|\/\/[^\r\n'"，。；;、（）()【】\[\]]+|~\/[^\r\n'"，。；;、（）()【】\[\]]+|(?<![\w])\/(?:Users|home|mnt|media|run|Volumes|var|opt|private|tmp|data|srv|root)(?:\/[^\r\n'"，。；;、（）()【】\[\]]*)?)/gi

/** Legitimate network URLs must survive path scrubbing untouched. */
const URL_TEXT_TOKEN = /(?:https?|wss?):\/\/[^\s'"“”‘’，。；;、（）()【】\[\]]+/gi

/** Removes local/UNC path fragments from a free-text note without touching http(s)/ws(s) links. */
export function stripPathLikeText(text: string): string {
  const urls: string[] = []
  const protectedText = text.replace(URL_TEXT_TOKEN, (url) => {
    const token = `@@WEBURL${urls.length}@@`
    urls.push(url)
    return token
  })
  let cleaned = protectedText
    .replace(PATH_TEXT_TOKEN, '')
    .replace(/\s+([，。；、])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
  for (let index = 0; index < urls.length; index += 1) cleaned = cleaned.replace(`@@WEBURL${index}@@`, urls[index]!)
  return cleaned === text ? text : cleaned
}

function safeMissingFile(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  if (!value.includes('\\') && !value.includes('/')) return value
  return value.split(/[\\/]/).filter(Boolean).pop() ?? value
}

/** Notes shown to the web page: fixed local-file copy when the entry uses a local path, otherwise path-free text. */
function webModelNotes(model: ModelEntry): string | undefined {
  if (model.notes === undefined) return undefined
  if (model.localPath !== undefined) {
    const folder = model.tags.includes('local-folder') || model.notes.includes('文件夹')
    return folder ? '使用电脑上的本地文件夹，不复制、不移动。' : '使用电脑上的本地文件，不复制、不移动。'
  }
  const cleaned = stripPathLikeText(model.notes)
  return cleaned ? cleaned : undefined
}

/** Drops every local/UNC path string inside a job's model snapshot, keeping names and ids. */
function webModelSnapshotView(value: unknown): unknown {
  if (typeof value === 'string') return looksLikeLocalPath(value) ? undefined : value
  if (Array.isArray(value)) {
    const items = value.map(webModelSnapshotView).filter((item) => item !== undefined)
    return items
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      if (['path', 'file', 'files', 'repo', 'model', 'ditFile', 'textEncoderFile', 'vaeFile'].includes(key) && typeof item === 'string') continue
      const cleaned = webModelSnapshotView(item)
      if (cleaned !== undefined) out[key] = cleaned
    }
    return out
  }
  return value
}

/** A model entry without local disk paths: the web page only needs ids, names and install state. */
export function webModelEntryView(model: ModelEntry): ModelEntry {
  const { localPath: _localPath, ...rest } = model
  const view: Record<string, unknown> = { ...rest }
  if (looksLikeLocalPath(rest.repo)) delete view['repo']
  const notes = webModelNotes(model)
  if (notes === undefined) delete view['notes']
  else view['notes'] = notes
  if (view['missingFile'] !== undefined) {
    const safe = safeMissingFile(view['missingFile'])
    if (safe === undefined) delete view['missingFile']
    else view['missingFile'] = safe
  }
  return view as unknown as ModelEntry
}

/** A LoRA entry without its local file path in repo and with path-free notes; it stays listed and selectable by id. */
export function webAdapterEntryView(adapter: AdapterEntry): AdapterEntry {
  const repo = looksLikeLocalPath(adapter.repo) ? adapter.name || adapter.id : adapter.repo
  const notes = adapter.notes === undefined ? undefined : stripPathLikeText(adapter.notes)
  const nextNotes = notes === undefined || notes === '' ? undefined : notes
  if (repo === adapter.repo && nextNotes === adapter.notes) return adapter
  const view = { ...adapter, repo }
  if (nextNotes === undefined) delete view.notes
  else view.notes = nextNotes
  return view
}

/** Only non-path engine install progress fields reach the browser; serverPath and free-text paths never do. */
export function webMossInferDownloadView(state: MossInferDownloadState): MossInferDownloadState {
  return {
    channel: state.channel,
    phase: state.phase,
    bytes: state.bytes,
    totalBytes: state.totalBytes,
    percent: state.percent,
    speedBps: state.speedBps,
    ...(state.version !== undefined ? { version: state.version } : {}),
    ...(state.releaseTag !== undefined ? { releaseTag: state.releaseTag } : {}),
    ...(state.recommendedFlavour !== undefined ? { recommendedFlavour: state.recommendedFlavour } : {}),
    ...(state.variant !== undefined ? { variant: state.variant } : {}),
    ...(state.architecture !== undefined ? { architecture: state.architecture } : {}),
    ...(state.packages !== undefined ? { packages: state.packages } : {}),
    ...(state.step !== undefined ? { step: state.step } : {}),
    // Raw filesystem errors (EACCES/ENOENT, custom engine folders) are replaced, never regex-scrubbed through.
    ...(state.note !== undefined && state.note !== ''
      ? {
          note:
            stripPathLikeText(state.note) === state.note
              ? state.note
              : '引擎下载或安装进行中，请在桌面端查看详情',
        }
      : {}),
    ...(state.error !== undefined && state.error !== ''
      ? { error: '引擎下载或安装未完成，请在桌面端查看详情' }
      : {}),
    ...(state.failedPhase !== undefined ? { failedPhase: state.failedPhase } : {}),
    updatedAt: state.updatedAt,
  }
}

/**
 * Engine readiness for the web page: state, device identities, packages and install progress stay;
 * the engine binary paths and raw historic install error paths are removed.
 */
export function webEngineReadinessView(state: EngineReadiness): EngineReadiness {
  return {
    ...state,
    path: null,
    ...(state.devices !== undefined
      ? { devices: state.devices.map((device) => ({ ...device, path: null })) }
      : {}),
    ...(state.lastAttempt !== undefined
      ? {
          lastAttempt: {
            ...state.lastAttempt,
            ...(state.lastAttempt.error
              ? { error: '引擎安装未完成，请在桌面端查看安装详情' }
              : {}),
          },
        }
      : {}),
  }
}

export function webModelsView(models: readonly ModelEntry[]): ModelEntry[]
export function webModelsView(catalog: Catalog): Catalog
export function webModelsView(input: Catalog | readonly ModelEntry[]): Catalog | ModelEntry[] {
  if (Array.isArray(input)) return input.map(webModelEntryView)
  const catalog = input as Catalog
  return {
    ...catalog,
    models: catalog.models.map(webModelEntryView),
    // Keep every adapter the source policy already allowed (unsafe network ones were dropped in getCatalog);
    // only replace a local/UNC repo with the display name so no path string reaches the web page.
    adapters: catalog.adapters.map(webAdapterEntryView),
  }
}

/** Control adapters without their local file path: id, name and controlKinds are enough to pick and submit by id. */
export function webControlAdaptersView(adapters: readonly ControlAdapterEntry[]): ControlAdapterEntry[] {
  return adapters.map(({ path: _path, ...rest }) => rest as ControlAdapterEntry)
}

function cleanParamPaths(params: JobParams): JobParams {
  const next = { ...params } as JobParams & Record<string, unknown>
  if (next.adapters) next.adapters = next.adapters.map((adapter) => ({ strength: adapter.strength }) as NonNullable<JobParams['adapters']>[number])
  if (next.initImage) next.initImage = { ...next.initImage, path: undefined as unknown as string }
  if (next.mask) next.mask = { ...next.mask, path: undefined as unknown as string }
  if (next.control) {
    next.control = {
      ...next.control,
      adapter: undefined as unknown as string,
      images: (next.control.images ?? []).map((image) => ({ ...image, path: undefined as unknown as string })),
    }
  }
  if (next.references) {
    const { paths: _paths, ...rest } = next.references
    next.references = rest as JobParams['references']
  }
  if (next.visionReferences) {
    const { paths: _paths, ...rest } = next.visionReferences
    next.visionReferences = rest as JobParams['visionReferences']
  }
  return next
}

/**
 * What the web page may see of a job: business state, progress, preview and output paths stay;
 * desktop-only file paths (model snapshot, LoRA/control files, logs, trainer weights) are removed.
 */
export function webJobView(job: JobRecord): JobRecord {
  const raw = job as JobRecord & Record<string, unknown>
  const { modelSnapshot, logPath: _logPath, trainerWeights: _weights, controlModelPath: _controlModelPath, ...rest } = raw
  const view = { ...rest } as JobRecord & Record<string, unknown>
  if (modelSnapshot !== undefined) view.modelSnapshot = webModelSnapshotView(modelSnapshot)
  if (view.params && typeof view.params === 'object') view.params = cleanParamPaths(view.params as JobParams)
  return view as JobRecord
}

/** What the backend may forward to browser clients: deny by default, project settingsChanged and jobs. */
export function webEventPayload(channel: string, payload: unknown): { forward: false } | { forward: true; payload: unknown } {
  if (!WEB_EVENT_SET.has(channel)) return { forward: false }
  if (channel === Events.settingsChanged && payload && typeof payload === 'object') {
    return { forward: true, payload: webSettingsView(payload as Settings) }
  }
  if (channel === Events.mossInferDownload && payload && typeof payload === 'object') {
    return { forward: true, payload: webMossInferDownloadView(payload as MossInferDownloadState) }
  }
  if (channel === Events.modelsChanged && payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of ['reason', 'id', 'added', 'updated', 'removed'] as const) if (record[key] !== undefined) out[key] = record[key]
    // missing entries are raw local paths from the scanner: report only how many, never the paths.
    if (Array.isArray(record['missing'])) out['missingCount'] = record['missing'].length
    return { forward: true, payload: out }
  }
  if (channel === Events.job && payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>
    if ('job' in record && record['job'] && typeof record['job'] === 'object') {
      return { forward: true, payload: { ...record, job: webJobView(record['job'] as JobRecord) } }
    }
    if (typeof record['id'] === 'string') return { forward: true, payload: webJobView(payload as JobRecord) }
  }
  return { forward: true, payload }
}

/** Account administration stays on the desktop; the LAN token only enters owner-local creation mode. */
export const WEB_CORS_ALLOW_HEADERS = 'authorization, content-type, x-clover-desktop'

/**
 * Every account and admin route is refused before its handler except GET /api/account/status.
 * That one public status route answers a constant synthetic owner-local session (no account data,
 * accountService is not called); the browser bridge answers authStatus/authUseLocal locally and
 * never requests it, but older pages and self-tests still read it, so it stays allowed.
 */
export function isWebBlockedApiRoute(method: string, pathname: string): boolean {
  if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) return true
  if (pathname === '/api/account/status') return method !== 'GET'
  return pathname === '/api/account' || pathname.startsWith('/api/account/')
}
