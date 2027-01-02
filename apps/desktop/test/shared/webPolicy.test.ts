import { describe, expect, it } from 'vitest'
import { Events } from '@shared/channels'
import type { Settings } from '@shared/types'
import {
  WEB_CORS_ALLOW_HEADERS,
  isWebBlockedApiRoute,
  isWebEventChannel,
  webEventPayload,
  webSettingsPatch,
  webSettingsView,
} from '@shared/webPolicy'

const settings = {
  theme: 'dark',
  uiAnimation: 'on',
  uiScale: '100',
  language: 'zh-CN',
  sidebarCollapsed: true,
  onboardingState: 'pending',
  onboardingModelId: 'moss-sft-int8',
  gbcEnabled: true,
  gbcVersionId: 'v1',
  gpuSelection: { uuid: 'GPU-1' },
  gpuProfileOverrides: {},
  inferenceBackend: 'mossinfer',
  mossInferTier: 'high',
  remoteHostsEnabled: false,
  trainingEnabled: true,
  shootEnabled: true,
  shootAdultConfirmed: true,
  languageProviderId: 'p1',
  // sensitive / desktop-only fields below
  gitMirror: 'https://user:secret@git.example',
  pipIndex: 'https://user:secret@pypi.example/simple',
  hfEndpoint: 'https://user:secret@hf.example',
  hasHfToken: true,
  modelsRoot: 'C:/models',
  modelDirectories: { dit: 'C:/dit' },
  modelSources: [],
  pythonPath: 'C:/Python/python.exe',
  torchIndex: 'https://secret@torch',
  lanWebEnabled: true,
  lanWebPort: 24218,
  engineRoot: 'C:/engine',
  mossInferServerPath: 'C:/moss-server.exe',
  galleryRoots: ['C:/gallery'],
  homeBackground: 'C:/bg.png',
  hasGithubToken: true,
  shootMirrorLimitMb: 512,
  diagnosticsConsentAsked: true,
  externalAgentsEnabled: true,
} as unknown as Settings

describe('web settings policy', () => {
  it('allows the desktop source header in CORS preflights', () => {
    const headers = WEB_CORS_ALLOW_HEADERS.split(',').map((header) => header.trim().toLowerCase())
    expect(headers).toEqual(expect.arrayContaining(['authorization', 'content-type', 'x-clover-desktop']))
  })

  it('accepts only the UI preference whitelist with valid values', () => {
    expect(webSettingsPatch({ theme: 'dark', uiAnimation: 'off', uiScale: '125', language: 'en', sidebarCollapsed: true })).toEqual({
      theme: 'dark',
      uiAnimation: 'off',
      uiScale: '125',
      language: 'en',
      sidebarCollapsed: true,
    })
    expect(webSettingsPatch({})).toEqual({})
    expect(() => webSettingsPatch({ theme: 'neon' })).toThrow(/值无效/)
    expect(() => webSettingsPatch(null)).toThrow(/格式无效/)
    expect(() => webSettingsPatch([])).toThrow(/格式无效/)
  })

  it('rejects the whole patch when any engine, directory, network or host key is present', () => {
    for (const key of [
      'modelsRoot',
      'modelDirectories',
      'galleryRoots',
      'engineRoot',
      'networkMode',
      'remoteHostsEnabled',
      'lanWebEnabled',
      'mossInferServerPath',
      'gpuSelection',
      'hfToken',
    ]) {
      expect(() => webSettingsPatch({ theme: 'dark', [key]: 'x' })).toThrow(new RegExp(key))
    }
  })

  it('projects settingsGet/settingsChanged to creation fields and drops mirrors, paths and credentials', () => {
    const view = webSettingsView(settings) as unknown as Record<string, unknown>
    expect(view).toMatchObject({
      theme: 'dark',
      uiAnimation: 'on',
      sidebarCollapsed: true,
      onboardingState: 'pending',
      onboardingModelId: 'moss-sft-int8',
      gbcEnabled: true,
      gbcVersionId: 'v1',
      gpuSelection: { uuid: 'GPU-1' },
      inferenceBackend: 'mossinfer',
      mossInferTier: 'high',
      shootEnabled: true,
      languageProviderId: 'p1',
    })
    for (const secret of [
      'gitMirror',
      'pipIndex',
      'hfEndpoint',
      'hasHfToken',
      'modelsRoot',
      'modelDirectories',
      'modelSources',
      'pythonPath',
      'torchIndex',
      'lanWebEnabled',
      'lanWebPort',
      'engineRoot',
      'mossInferServerPath',
      'galleryRoots',
      'homeBackground',
      'hasGithubToken',
      'diagnosticsConsentAsked',
    ]) {
      expect(view).not.toHaveProperty(secret)
    }
    expect(JSON.stringify(view)).not.toContain('secret')
  })

  it('forwards only allowlisted events by default and projects settingsChanged payloads', () => {
    for (const channel of [
      Events.agentHubEvent,
      Events.mossBotEvent,
      Events.capabilityApproval,
      Events.terminalData,
      Events.aiProviders,
      Events.diagnostic,
      Events.updateState,
      Events.jobLog,
    ]) {
      expect(isWebEventChannel(channel)).toBe(false)
      expect(webEventPayload(channel, { text: 'secret' })).toEqual({ forward: false })
    }
    expect(webEventPayload(Events.job, { id: 'j1' })).toEqual({ forward: true, payload: { id: 'j1' } })
    expect(webEventPayload(Events.gpuTelemetry, { load: 1 })).toEqual({ forward: true, payload: { load: 1 } })
    const settingsEvent = webEventPayload(Events.settingsChanged, settings)
    expect(settingsEvent.forward).toBe(true)
    if (settingsEvent.forward) {
      const payload = settingsEvent.payload as Record<string, unknown>
      expect(payload['theme']).toBe('dark')
      expect(JSON.stringify(payload)).not.toContain('secret')
      for (const secret of ['gitMirror', 'pipIndex', 'modelsRoot', 'lanWebPort', 'pythonPath']) expect(payload).not.toHaveProperty(secret)
    }
  })

  it('keeps account administration and account login on the desktop', () => {
    expect(isWebBlockedApiRoute('GET', '/api/admin/users')).toBe(true)
    expect(isWebBlockedApiRoute('POST', '/api/admin/allowed')).toBe(true)
    expect(isWebBlockedApiRoute('POST', '/api/account/start')).toBe(true)
    expect(isWebBlockedApiRoute('POST', '/api/account/verify')).toBe(true)
    expect(isWebBlockedApiRoute('POST', '/api/account/logout')).toBe(true)
    expect(isWebBlockedApiRoute('GET', '/api/account/guide')).toBe(true)
    expect(isWebBlockedApiRoute('POST', '/api/account/guide')).toBe(true)
    expect(isWebBlockedApiRoute('GET', '/api/account/unknown')).toBe(true)
    expect(isWebBlockedApiRoute('POST', '/api/account/status')).toBe(true)
    expect(isWebBlockedApiRoute('GET', '/api/account/status')).toBe(false)
    expect(isWebBlockedApiRoute('GET', '/api/projects')).toBe(false)
    expect(isWebBlockedApiRoute('POST', '/api/engine-jobs')).toBe(false)
  })
})
