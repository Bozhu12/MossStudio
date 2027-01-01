import { Events } from './channels'
import type { Settings } from './types'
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

/** What the backend may forward to browser clients: deny by default, project settingsChanged. */
export function webEventPayload(channel: string, payload: unknown): { forward: false } | { forward: true; payload: unknown } {
  if (!WEB_EVENT_SET.has(channel)) return { forward: false }
  if (channel === Events.settingsChanged && payload && typeof payload === 'object') {
    return { forward: true, payload: webSettingsView(payload as Settings) }
  }
  return { forward: true, payload }
}

/** Account administration stays on the desktop; the LAN token only enters owner-local creation mode. */
export const WEB_CORS_ALLOW_HEADERS = 'authorization, content-type, x-clover-desktop'

export function isWebBlockedApiRoute(method: string, pathname: string): boolean {
  if (pathname.startsWith('/api/admin/')) return true
  return method !== 'GET' && ['/api/account/start', '/api/account/verify', '/api/account/logout'].includes(pathname)
}
