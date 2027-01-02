import { describe, expect, it } from 'vitest'
import { Events } from '@shared/channels'
import type { Catalog, Settings } from '@shared/types'
import {
  WEB_CORS_ALLOW_HEADERS,
  isWebBlockedApiRoute,
  isWebEventChannel,
  webControlAdaptersView,
  webEngineReadinessView,
  webEventPayload,
  webJobView,
  webModelsView,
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

  it('keeps safe local LoRAs in the catalog and projects only their repo path away', () => {
    const catalogView = webModelsView({
      updatedAt: '',
      source: 'builtin',
      bundles: [],
      models: [],
      adapters: [
        {
          id: 'lora-local',
          name: 'Local LoRA',
          provider: 'local',
          repo: 'D:\\models\\local.safetensors',
          revision: 'local',
          kind: 'lora',
          license: 'local',
          files: [],
          sizeBytes: 1,
          tags: [],
          installed: true,
          installedBytes: 1,
        },
        {
          id: 'lora-net',
          name: 'Network LoRA',
          provider: 'local',
          repo: '\\\\nas\\share\\lora.safetensors',
          revision: 'local',
          kind: 'lora',
          license: 'local',
          files: [],
          sizeBytes: 1,
          tags: [],
          installed: true,
          installedBytes: 1,
        },
      ],
    } as Catalog)
    // Entries stay (the web page resolves LoRAs by id); only the path-like repo is replaced with the display name.
    expect(catalogView.adapters.map((item) => item.id)).toEqual(['lora-local', 'lora-net'])
    expect(catalogView.adapters[0]!.repo).toBe('Local LoRA')
    expect(catalogView.adapters[1]!.repo).toBe('Network LoRA')
    expect(catalogView.adapters[0]!.installed).toBe(true)
    expect(JSON.stringify(catalogView)).not.toMatch(/D:\\|\\\\nas/)
    const models = webModelsView([
      { id: 'm1', name: 'Base', provider: 'local', repo: 'org/repo', localPath: 'D:\\models\\base' } as never,
    ])
    expect(models[0]).toMatchObject({ id: 'm1', name: 'Base' })
    expect(models[0]!.localPath).toBeUndefined()
    expect(JSON.stringify(models)).not.toContain('D:\\')
  })

  it('keeps control adapter entries with their metadata and removes every path field', () => {
    const adapters = webControlAdaptersView([
      { id: 'a', name: 'Depth', path: '\\\\nas\\ctrl\\x.safetensors', controlKinds: ['depth'], sizeBytes: 3, addedAt: '' },
      { id: 'b', name: 'Canny', path: 'C:\\models\\y.safetensors', controlKinds: ['canny'], sizeBytes: 4, addedAt: '' },
      { id: 'c', name: 'Pose', path: 'z.safetensors', controlKinds: ['pose'], sizeBytes: 5, addedAt: '' },
    ] as never)
    expect(adapters.map((item) => item.id)).toEqual(['a', 'b', 'c'])
    expect(adapters.map((item) => item.name)).toEqual(['Depth', 'Canny', 'Pose'])
    expect(adapters.map((item) => item.controlKinds)).toEqual([['depth'], ['canny'], ['pose']])
    for (const entry of adapters) expect('path' in entry).toBe(false)
    expect(JSON.stringify(adapters)).not.toMatch(/\\\\nas|C:\\|z\.safetensors/)
  })

  it('scrubs local paths from model notes, missingFile and file URLs while keeping per-model metadata', () => {
    const localModel = {
      id: 'own-model',
      name: 'Own Model',
      provider: 'local',
      repo: 'D:\\models\\own.safetensors',
      revision: 'local',
      role: 'full',
      precision: '',
      sizeBytes: 1,
      license: '',
      tags: ['local-file'],
      notes: '使用电脑上的文件 D:\\models\\foo.safetensors，不复制、不移动。',
      localPath: '/Users/me/models/own.safetensors',
      missingFile: 'D:\\models\\missing\\own.safetensors',
      installed: false,
      installedBytes: 0,
    }
    const folderModel = {
      ...localModel,
      id: 'folder-model',
      name: 'Folder Model',
      tags: ['local-folder'],
      notes: '使用本地文件夹 /home/me/models/folder 里的文件，不复制、不移动。',
      missingFile: undefined,
    }
    const urlModel = {
      ...localModel,
      id: 'url-model',
      name: 'URL Model',
      tags: [],
      localPath: undefined,
      missingFile: undefined,
      repo: 'file:///C:/models/url.safetensors',
      notes: '来自 file:///C:/models/url.safetensors',
    }
    const view = webModelsView([localModel, folderModel, urlModel] as never)
    expect(view.map((item) => item.id)).toEqual(['own-model', 'folder-model', 'url-model'])
    expect(view[0]!.notes).toBe('使用电脑上的本地文件，不复制、不移动。')
    expect(view[1]!.notes).toBe('使用电脑上的本地文件夹，不复制、不移动。')
    expect(view[0]!.missingFile).toBe('own.safetensors')
    expect(view[0]!.localPath).toBeUndefined()
    expect(view[2]!.repo).toBeUndefined()
    expect(view[2]!.notes).not.toContain('file:///')
    const text = JSON.stringify(view)
    expect(text).not.toMatch(/D:\\|\/Users\/|\\\\nas|file:\/\/\//i)
    expect(text).not.toContain('foo.safetensors')
    expect(text).not.toContain('/home/me')
  })

  it('omits free-text notes for local LoRAs entirely and keeps public HF notes', () => {
    const samples = [
      '训练输出：/work/alice/My SSD/model.safetensors',
      '训练输出：/storage/alice/model.safetensors',
      'LoRA /media/alice/SSD/Work/custom.safetensors',
      'C:\\Users\\Jane Doe\\Private\\x.safetensors',
    ]
    const catalogView = webModelsView({
      updatedAt: '',
      source: 'builtin',
      bundles: [],
      models: [],
      adapters: [
        ...samples.map((notes, index) => ({
          id: `lora-local-${index}`,
          name: `Local LoRA ${index}`,
          provider: 'local',
          repo: 'D:\\loras\\local.safetensors',
          revision: 'local',
          kind: 'lora',
          license: 'local',
          files: ['lora-weight'],
          sizeBytes: 1,
          tags: ['local-file'],
          notes,
          installed: true,
          installedBytes: 1,
        })),
        {
          id: 'lora-hf',
          name: 'HF LoRA',
          provider: 'hf',
          repo: 'org/lora',
          revision: 'main',
          kind: 'lora',
          license: 'apache-2.0',
          files: ['adapter-weight'],
          sizeBytes: 1,
          tags: [],
          notes: 'Official repository notes',
          installed: true,
          installedBytes: 1,
        },
      ],
    } as Catalog)
    const locals = catalogView.adapters.filter((item) => item.provider === 'local')
    expect(locals.map((item) => item.id)).toEqual(['lora-local-0', 'lora-local-1', 'lora-local-2', 'lora-local-3'])
    for (const item of locals) {
      expect('notes' in item).toBe(false)
      expect(item).toMatchObject({
        name: expect.stringContaining('Local LoRA'),
        provider: 'local',
        installed: true,
        tags: ['local-file'],
        repo: expect.stringContaining('Local LoRA'),
      })
    }
    const text = JSON.stringify(catalogView)
    expect(text).not.toContain('alice')
    expect(text).not.toContain('/work/')
    expect(text).not.toContain('/storage/')
    expect(text).not.toContain('Doe')
    expect(text).not.toContain('safetensors')
    const hf = catalogView.adapters.find((item) => item.id === 'lora-hf')!
    expect(hf.notes).toBe('Official repository notes')
    expect(hf.repo).toBe('org/lora')
  })

  it('never forwards free-text notes of local models (fixed copy instead) and keeps public HF notes', () => {
    const samples = [
      '训练输出：/work/alice/My SSD/model.safetensors',
      '训练输出：/storage/alice/model.safetensors',
      'LoRA /media/alice/SSD/Work/custom.safetensors',
      'C:\\Users\\Jane Doe\\Private\\x.safetensors',
    ]
    const models = samples.map((notes, index) => ({
      id: `local-model-${index}`,
      name: `Local Model ${index}`,
      provider: 'local',
      repo: 'D:\\models\\local',
      revision: 'local',
      role: 'full',
      precision: '',
      sizeBytes: 1,
      license: 'local',
      tags: ['local-file'],
      notes,
      localPath: '/work/alice/My SSD/model.safetensors',
      installed: true,
      installedBytes: 1,
    }))
    const view = webModelsView([
      ...models,
      {
        id: 'hf-model',
        name: 'HF Model',
        provider: 'hf',
        repo: 'org/hf-model',
        revision: 'main',
        role: 'dit',
        precision: 'bf16',
        sizeBytes: 1,
        license: 'apache-2.0',
        tags: [],
        notes: 'Public repository notes',
        installed: true,
        installedBytes: 1,
      },
    ] as never)
    for (const item of view.filter((model) => model.provider === 'local')) {
      expect(item.notes).toBe('使用电脑上的本地文件，不复制、不移动。')
      expect(item.localPath).toBeUndefined()
      expect(item.repo).toBeUndefined()
      expect(item).toMatchObject({ installed: true, tags: ['local-file'] })
    }
    const text = JSON.stringify(view)
    expect(text).not.toContain('alice')
    expect(text).not.toContain('/work/')
    expect(text).not.toContain('/storage/')
    expect(text).not.toContain('Doe')
    expect(text).not.toContain('safetensors')
    expect(view.find((model) => model.id === 'hf-model')!.notes).toBe('Public repository notes')
  })

  it('projects engine readiness without engine binary paths or raw install errors', () => {
    const state = {
      state: 'ready',
      path: 'D:\\engines\\mossinfer\\moss-server.exe',
      devices: [
        { deviceUuid: 'gpu-0', name: 'RTX 4060', packageId: 'cu13', path: 'D:\\engines\\mossinfer\\moss-server.exe' },
      ],
      installing: { phase: 'downloading', percent: 42, version: 'v2.4.0' },
      lastAttempt: {
        at: '2026-01-01T00:00:00.000Z',
        version: 'v2.4.0',
        error: "EACCES: permission denied, mkdir '/media/alice/SSD/engines/downloads'",
      },
    }
    const view = webEngineReadinessView(state as never)
    const text = JSON.stringify(view)
    expect(text).not.toMatch(/D:\\|\/media\/|alice|serverPath/i)
    expect(view).toMatchObject({
      state: 'ready',
      path: null,
      devices: [{ deviceUuid: 'gpu-0', name: 'RTX 4060', packageId: 'cu13', path: null }],
      installing: { phase: 'downloading', percent: 42, version: 'v2.4.0' },
    })
    expect(view.lastAttempt?.at).toBe('2026-01-01T00:00:00.000Z')
    expect(view.lastAttempt?.error).toContain('请在桌面端查看安装详情')
  })

  it('projects mossInferDownload events to non-path progress fields only', () => {
    const state = {
      channel: 'stable',
      phase: 'downloading',
      bytes: 10,
      totalBytes: 100,
      percent: 10,
      speedBps: 5,
      version: 'v2.4.0',
      serverPath: 'D:\\MossStudioData\\mossinfer\\moss-server.exe',
      step: { index: 0, count: 2, packageId: 'cu13' },
      note: '输出到 D:\\Models\\x',
      error: '失败 file:///C:/x',
      failedPhase: 'downloading',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    const event = webEventPayload(Events.mossInferDownload, state)
    expect(event.forward).toBe(true)
    if (event.forward) {
      const payload = event.payload as Record<string, unknown>
      expect('serverPath' in payload).toBe(false)
      expect(payload).toMatchObject({
        phase: 'downloading',
        bytes: 10,
        totalBytes: 100,
        percent: 10,
        speedBps: 5,
        version: 'v2.4.0',
        step: { index: 0, count: 2, packageId: 'cu13' },
        failedPhase: 'downloading',
      })
      expect(payload['error']).toBe('引擎下载或安装未完成，请在桌面端查看详情')
      expect(payload['note']).toBe('引擎下载或安装进行中，请在桌面端查看详情')
      const text = JSON.stringify(payload)
      expect(text).not.toContain('serverPath')
      expect(text).not.toMatch(/D:\\|file:\/\/\//i)
    }
    const mediaError = webEventPayload(Events.mossInferDownload, {
      ...state,
      error: "EACCES: permission denied, mkdir '/media/alice/SSD/engines/downloads'",
    })
    expect(mediaError.forward).toBe(true)
    if (mediaError.forward) {
      expect(JSON.stringify(mediaError.payload)).not.toMatch(/\/media\/|alice|engines/i)
      expect((mediaError.payload as Record<string, unknown>)['error']).toBe('引擎下载或安装未完成，请在桌面端查看详情')
    }
  })

  it('strips raw scanner paths from modelsChanged events', () => {
    const event = webEventPayload(Events.modelsChanged, {
      reason: 'register',
      added: 1,
      ids: ['x'],
      missing: ['C:\\models\\a.safetensors', '\\\\nas\\share\\b.safetensors'],
    })
    expect(event.forward).toBe(true)
    if (event.forward) {
      expect(JSON.stringify(event.payload)).not.toMatch(/C:\\|\\\\nas/)
      expect(event.payload).toMatchObject({ reason: 'register', added: 1, missingCount: 2 })
    }
  })

  it('projects jobs and job events without model snapshot, adapter or control paths', () => {
    const job = {
      id: 'job-1',
      instanceId: 'local',
      instanceName: 'This computer',
      mode: 'runner',
      state: 'running',
      stage: 'denoise',
      startedAt: '2026-01-01T00:00:00.000Z',
      params: {
        prompt: 'x',
        negativePrompt: '',
        width: 1024,
        height: 1024,
        steps: 20,
        cfg: 3,
        seed: 1,
        profile: 'base',
        adapters: [{ path: 'E:\\lora.safetensors', strength: 0.8 }],
      },
      progress: { stage: 'denoise', current: 1, total: 20, percent: 5 },
      modelSnapshot: { bundleId: 'moss-sft', path: '\\\\nas\\m', files: { ditFile: 'C:\\dit.safetensors' } },
      controlModelPath: 'F:\\ctrl',
      logPath: 'C:\\logs\\job.jsonl',
    }
    const view = webJobView(job as never)
    const text = JSON.stringify(view)
    expect(text).not.toMatch(/\\\\nas|E:\\|F:\\|C:\\/)
    expect((view.params.adapters as Array<{ strength: number }>)[0]!.strength).toBe(0.8)
    expect((view.params.adapters as Array<Record<string, unknown>>)[0]!.path).toBeUndefined()
    const event = webEventPayload(Events.job, job)
    expect(event.forward).toBe(true)
    if (event.forward) {
      expect(JSON.stringify(event.payload)).not.toMatch(/\\\\nas|E:\\|F:\\|C:\\/)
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
