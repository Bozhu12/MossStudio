import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useTempDataRoot } from '@test/helpers/tempDir'

const root = useTempDataRoot()

async function load() {
  vi.resetModules()
  return import('@main/services/webIpc')
}

beforeEach(() => {
  vi.resetModules()
})

describe('webIpc settings permission boundary', () => {
  it('writes the allowed UI preferences to settings.json', async () => {
    const { webIpcInvoke } = await load()
    const updated = (await webIpcInvoke({ channel: 'settingsUpdate', payload: { theme: 'dark', sidebarCollapsed: true } })) as {
      theme: string
      sidebarCollapsed: boolean
    }
    expect(updated).toMatchObject({ theme: 'dark', sidebarCollapsed: true })
    const stored = JSON.parse(readFileSync(join(root(), 'settings.json'), 'utf8')) as Record<string, unknown>
    expect(stored['theme']).toBe('dark')
    expect(stored['sidebarCollapsed']).toBe(true)
  })

  it('projects settingsGet/settingsUpdate to creation fields and omits mirrors, paths and network settings', async () => {
    const { webIpcInvoke } = await load()
    const got = (await webIpcInvoke({ channel: 'settingsGet' })) as Record<string, unknown>
    expect(got).toMatchObject({ theme: 'system', sidebarCollapsed: false })
    for (const secret of [
      'gitMirror',
      'pipIndex',
      'hfEndpoint',
      'modelsRoot',
      'modelDirectories',
      'pythonPath',
      'torchIndex',
      'lanWebEnabled',
      'lanWebPort',
      'engineRoot',
      'galleryRoots',
      'hasGithubToken',
    ]) {
      expect(got).not.toHaveProperty(secret)
    }
    const updated = (await webIpcInvoke({ channel: 'settingsUpdate', payload: { theme: 'dark' } })) as Record<string, unknown>
    expect(updated).toMatchObject({ theme: 'dark' })
    expect(updated).not.toHaveProperty('gitMirror')
    expect(updated).not.toHaveProperty('modelsRoot')
  })

  it('rejects engine paths, model directories, network and host settings without touching settings.json', async () => {
    const { webIpcInvoke } = await load()
    await webIpcInvoke({ channel: 'settingsUpdate', payload: { theme: 'dark' } })
    const file = join(root(), 'settings.json')
    const before = readFileSync(file, 'utf8')
    for (const payload of [
      { modelsRoot: 'C:/evil' },
      { modelDirectories: { dit: 'C:/evil' } },
      { galleryRoots: ['C:/'] },
      { engineRoot: 'C:/evil' },
      { networkMode: 'direct' },
      { remoteHostsEnabled: true },
      { lanWebEnabled: false },
      { mossInferServerPath: 'C:/evil.exe' },
      { theme: 'light', modelsRoot: 'C:/evil' },
      { diagnosticsConsentAsked: true },
      { diagnosticsCaptureEnabled: true, usageStatsEnabled: true },
    ]) {
      await expect(webIpcInvoke({ channel: 'settingsUpdate', payload })).rejects.toThrow(/网页端不能修改/)
      expect(readFileSync(file, 'utf8')).toBe(before)
    }
  })

  it('rejects a web project save whose background image is outside the allowed picture roots', async () => {
    const { webIpcInvoke } = await load()
    await expect(
      webIpcInvoke({
        channel: 'projectSave',
        payload: {
          name: 'bad background',
          canvases: [
            {
              id: 'c1',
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
              backgroundPath: join(root(), 'settings.json'),
            },
          ],
        },
      }),
    ).rejects.toThrow(/背景图/)
    expect(existsSync(join(root(), 'projects'))).toBe(false)
    await expect(
      webIpcInvoke({
        channel: 'projectSave',
        payload: {
          name: 'network background',
          canvases: [
            {
              id: 'c1',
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
              backgroundPath: ['', '', 'attacker', 'share', 'pic.png'].join('/'),
            },
          ],
        },
      }),
    ).rejects.toThrow(/不能是网络位置/)
  })

  it('refuses network paths and links to network shares before any picture lookup', async () => {
    const { readGalleryFile, studioPicturePathForWeb } = await import('@main/services/gallery')
    for (const path of ['\\\\server\\share\\x.png', '//server/share/x.png', '\\\\?\\UNC\\server\\share\\x.png']) {
      expect(await studioPicturePathForWeb(path)).toBeNull()
      await expect(readGalleryFile(path)).rejects.toThrow(/画廊目录/)
    }
    const local = join(root(), 'local-pictures')
    mkdirSync(local, { recursive: true })
    const link = join(root(), 'network-share-link')
    symlinkSync('//attacker/share', link, 'dir')
    try {
      expect(await studioPicturePathForWeb(join(link, 'x.png'))).toBeNull()
      await expect(readGalleryFile(join(link, 'x.png'))).rejects.toThrow(/画廊目录/)
      expect(await studioPicturePathForWeb(join(local, 'x.png'))).toBeNull()
    } finally {
      unlinkSync(link)
    }
  })

  it('refuses web pictures from a projects root redirected outside the data root', async () => {
    const { studioPicturePathForWeb } = await import('@main/services/gallery')
    const outside = join(root(), 'redirected-projects')
    mkdirSync(join(outside, 'proj', 'assets'), { recursive: true })
    writeFileSync(join(outside, 'proj', 'assets', 'x.png'), 'x')
    mkdirSync(join(root(), 'projects'), { recursive: true })
    rmSync(join(root(), 'projects'), { recursive: true, force: true })
    symlinkSync(outside, join(root(), 'projects'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(await studioPicturePathForWeb(join(outside, 'proj', 'assets', 'x.png'))).toBeNull()
  })

  it('returns only Studio-safe host fields from hostsList (no proxy credentials, identity files or host paths)', async () => {
    writeFileSync(
      join(root(), 'hosts.json'),
      JSON.stringify([
        {
          id: 'ssh-1',
          name: 'GpuBox',
          kind: 'ssh',
          host: '10.0.0.5',
          user: 'root',
          port: 22,
          authMethod: 'identityFile',
          identityFile: 'C:/secret/id_ed25519',
          hasPassword: false,
          trainerRoot: '/opt/train',
          downloadProxy: 'http://proxy-user:proxy-pass@proxy.local:8080',
          hfEndpoint: 'https://hf.example/?token=secret',
          hasHfToken: true,
          status: 'error',
          error: 'ssh: connect to host 10.0.0.5',
          modelPath: '/models/dit.safetensors',
        },
      ]),
    )
    const { webIpcInvoke } = await load()
    const hosts = (await webIpcInvoke({ channel: 'hostsList' })) as Array<Record<string, unknown>>
    const ssh = hosts.find((host) => host['id'] === 'ssh-1')!
    expect(ssh).toMatchObject({ id: 'ssh-1', name: 'GpuBox', kind: 'ssh', status: 'error', modelPath: '/models/dit.safetensors' })
    expect(ssh['devices']).toEqual([])
    for (const secret of [
      'host',
      'user',
      'identityFile',
      'downloadProxy',
      'hfEndpoint',
      'hasHfToken',
      'hasPassword',
      'trainerRoot',
      'error',
      'port',
    ]) {
      expect(ssh).not.toHaveProperty(secret)
    }
    expect(JSON.stringify(hosts)).not.toContain('proxy-pass')
    expect(JSON.stringify(hosts)).not.toContain('id_ed25519')
  })

  it('requires expectedUpdatedAt for web updates of an existing project and keeps the disk copy intact', async () => {
    const { webIpcInvoke } = await load()
    const created = (await webIpcInvoke({ channel: 'projectSave', payload: { name: '项目', canvases: [] } })) as {
      id: string
      updatedAt: string
    }
    const disk = join(root(), 'projects', created.id, 'project.json')
    const before = readFileSync(disk, 'utf8')
    await expect(webIpcInvoke({ channel: 'projectSave', payload: { id: created.id, name: '覆盖', canvases: [] } })).rejects.toThrow(
      /必须携带版本/,
    )
    expect(readFileSync(disk, 'utf8')).toBe(before)
    await expect(
      webIpcInvoke({
        channel: 'projectSave',
        payload: { id: created.id, name: '过期', canvases: [], expectedUpdatedAt: '2020-01-01T00:00:00.000Z' },
      }),
    ).rejects.toThrow(/项目已在其他窗口被修改/)
    expect(readFileSync(disk, 'utf8')).toBe(before)
    const updated = (await webIpcInvoke({
      channel: 'projectSave',
      payload: { id: created.id, name: '更新', canvases: [], expectedUpdatedAt: created.updatedAt },
    })) as { name: string; updatedAt: string }
    expect(updated.name).toBe('更新')
    expect(updated.updatedAt > created.updatedAt).toBe(true)
  })

  it('copies a project as a new 副本 with remapped asset paths and keeps them after re-saving and deleting the source', async () => {
    const { webIpcInvoke } = await load()
    const source = (await webIpcInvoke({ channel: 'projectSave', payload: { name: '原项目', canvases: [] } })) as {
      id: string
      updatedAt: string
    }
    const sourceAssets = join(root(), 'projects', source.id, 'assets')
    mkdirSync(sourceAssets, { recursive: true })
    const image = join(sourceAssets, 'hash-image.png')
    const mask = join(sourceAssets, 'hash-mask.png')
    writeFileSync(image, 'image')
    writeFileSync(mask, 'mask')
    const canvas = {
      id: 'image-1',
      kind: 'image',
      title: '图',
      x: 0,
      y: 0,
      width: 512,
      height: 512,
      summary: { caption: '', meta: [], canvas: 'single' },
      layers: [],
      prompt: '',
      negative: '',
      seed: 0,
      steps: 20,
      cfg: 3,
      imagePath: image,
      inputs: { mask: { path: mask } },
    }
    const copied = (await webIpcInvoke({
      channel: 'projectSave',
      payload: { name: '原项目 副本', canvases: [canvas], copyAssetsFrom: source.id },
    })) as { id: string; updatedAt: string; canvases: Array<Record<string, unknown>> }
    expect(copied.id).not.toBe(source.id)
    expect(copied.canvases[0]!['imagePath']).toBe(join(root(), 'projects', copied.id, 'assets', 'hash-image.png'))
    expect(JSON.stringify(copied.canvases)).not.toContain(source.id)
    // Saving the copy again must keep its own asset paths, not write the source project's paths back.
    const again = (await webIpcInvoke({
      channel: 'projectSave',
      payload: { id: copied.id, name: '原项目 副本', canvases: copied.canvases, expectedUpdatedAt: copied.updatedAt },
    })) as { canvases: Array<Record<string, unknown>>; updatedAt: string }
    expect(JSON.stringify(again.canvases)).not.toContain(source.id)
    expect(readFileSync(again.canvases[0]!['imagePath'] as string, 'utf8')).toBe('image')
    // copyAssetsFrom is only for a new copy, and a missing source is an explicit error.
    await expect(
      webIpcInvoke({
        channel: 'projectSave',
        payload: { id: copied.id, name: 'x', canvases: [], copyAssetsFrom: source.id, expectedUpdatedAt: again.updatedAt },
      }),
    ).rejects.toThrow(/只能用于新建副本/)
    await expect(
      webIpcInvoke({ channel: 'projectSave', payload: { name: '副本2', canvases: [], copyAssetsFrom: 'project-missing' } }),
    ).rejects.toThrow(/原项目不存在/)
  })

  it('projects engineStatus so engine binary paths and raw install errors never reach the web page', async () => {
    const crafted = {
      state: 'ready',
      path: 'D:\\engines\\mossinfer\\moss-server.exe',
      devices: [
        {
          deviceUuid: 'gpu-0',
          name: 'RTX 4060',
          packageId: 'cu13',
          path: 'D:\\engines\\mossinfer\\moss-server.exe',
        },
      ],
      installing: { phase: 'downloading', percent: 42, version: 'v2.4.0' },
      lastAttempt: {
        at: '2026-01-01T00:00:00.000Z',
        version: 'v2.4.0',
        error: "EACCES: permission denied, mkdir '/media/alice/SSD/engines/downloads'",
      },
    }
    vi.doMock('@main/services/engineReadiness', async (importOriginal) => ({
      ...(await importOriginal<typeof import('@main/services/engineReadiness')>()),
      engineReadiness: async () => crafted,
      invalidateEngineReadiness: () => undefined,
    }))
    try {
      const { webIpcInvoke } = await load()
      const status = (await webIpcInvoke({ channel: 'engineStatus' })) as Record<string, unknown>
      const text = JSON.stringify(status)
      expect(text).not.toMatch(/D:\\|\/media\/|alice|serverPath/i)
      expect(status).toMatchObject({
        state: 'ready',
        path: null,
        devices: [{ deviceUuid: 'gpu-0', name: 'RTX 4060', packageId: 'cu13', path: null }],
        installing: { phase: 'downloading', percent: 42, version: 'v2.4.0' },
      })
      expect((status['lastAttempt'] as { error?: string }).error).toContain('请在桌面端查看安装详情')
    } finally {
      vi.doUnmock('@main/services/engineReadiness')
    }
  })
})
