import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useTempDataRoot } from '@test/helpers/tempDir'

const fsHooks = vi.hoisted(() => ({ holdRm: null as null | (() => Promise<void>) }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const isShare = (target: string): boolean => target.replace(/\\/g, '/').toLowerCase().startsWith('//attacker')
  return {
    ...actual,
    rm: vi.fn(async (...args: Parameters<typeof actual.rm>) => {
      const hold = fsHooks.holdRm
      if (hold) await hold()
      return actual.rm(...args)
    }),
    realpath: vi.fn((...args: Parameters<typeof actual.realpath>) => {
      const target = String(args[0])
      if (isShare(target)) return Promise.resolve(target)
      return actual.realpath(...args)
    }),
    stat: vi.fn((...args: Parameters<typeof actual.stat>) => {
      const target = String(args[0])
      if (isShare(target)) {
        const folder = target.endsWith('/folder') || target.endsWith('/adapters')
        return Promise.resolve({ isFile: () => !folder, isDirectory: () => folder, size: 10, mtimeMs: 123 } as never)
      }
      return actual.stat(...args)
    }),
  }
})

vi.mock('@main/services/supervisor', () => ({ listJobs: vi.fn(async () => []) }))
vi.mock('@main/services/workerHostManager', () => ({ listActiveWorkerProfiles: vi.fn(() => []) }))
vi.mock('@main/services/network', () => ({ getLastNetwork: () => null }))
vi.mock('@main/lib/content', () => ({ catalogOverrideDir: () => null }))

const dataRoot = useTempDataRoot()
const SHARE = '//attacker/share/models'

async function writeSettingsJson(patch: Record<string, unknown>): Promise<void> {
  await mkdir(dataRoot(), { recursive: true })
  await writeFile(join(dataRoot(), 'settings.json'), JSON.stringify(patch), 'utf8')
}

async function load() {
  vi.resetModules()
  const settings = await import('@main/services/settings')
  const localPath = await import('@main/lib/localPath')
  const sources = await import('@main/services/modelSources')
  const models = await import('@main/services/models')
  return { settings, localPath, sources, models }
}

beforeEach(() => {
  vi.clearAllMocks()
  fsHooks.holdRm = null
})

describe('legacy desktop network sources and picked-folder authorization', () => {
  it('migrates a historic network source to desktop-authorized while web policy still refuses it', async () => {
    await writeSettingsJson({ modelSources: [{ id: 'old', kind: 'custom', path: SHARE }] })
    const { settings, localPath } = await load()
    const loaded = settings.getSettings()
    expect(loaded.modelSources?.[0]).toMatchObject({ id: 'old', path: SHARE, desktopAuthorized: true })
    expect(await localPath.resolveLocalPathStatus(SHARE + '/model.safetensors', localPath.resolveSourcePolicy(loaded, false))).toEqual({
      status: 'ok',
      path: SHARE + '/model.safetensors',
    })
    expect(await localPath.resolveLocalPathStatus(SHARE + '/model.safetensors', localPath.resolveSourcePolicy(loaded, true))).toEqual({
      status: 'unsafe',
    })
  })

  it('re-authorizes an existing unauthorized network source when picked again, and keeps unpicked refusal', async () => {
    await writeSettingsJson({ modelSources: [{ id: 'keep', kind: 'custom', path: SHARE }] })
    const first = await load()
    const updated = await first.sources.addModelSource(SHARE, 'custom', undefined, { picked: true })
    expect(updated.modelSources).toEqual([{ id: 'keep', kind: 'custom', path: SHARE, desktopAuthorized: true }])

    await writeSettingsJson({ modelSources: [{ id: 'keep', kind: 'custom', path: SHARE }] })
    const second = await load()
    await expect(second.sources.addModelSource(SHARE, 'custom', undefined, { picked: false })).rejects.toThrow('网络位置')
    // The drag refusal leaves the single existing record as it was (the legacy migration does not add a new entry).
    expect(second.settings.getSettings().modelSources).toHaveLength(1)
    expect(second.settings.getSettings().modelSources?.[0]).toMatchObject({ id: 'keep', kind: 'custom', path: SHARE })
  })

  it('authorizes the picked file parent or directory on the network and does nothing for local paths', async () => {
    await writeSettingsJson({ modelSources: [] })
    const local = await load()
    const localFile = join(dataRoot(), 'local.safetensors')
    await writeFile(localFile, 'x')
    expect(await local.sources.authorizePickedNetworkPath(localFile)).toBe(false)
    expect(local.settings.getSettings().modelSources).toEqual([])

    expect(await local.sources.authorizePickedNetworkPath(SHARE + '/lora.safetensors')).toBe(true)
    expect(local.settings.getSettings().modelSources).toEqual([
      expect.objectContaining({ kind: 'custom', path: SHARE, desktopAuthorized: true }),
    ])
    expect(
      await local.localPath.resolveLocalPathStatus(
        SHARE + '/lora.safetensors',
        local.localPath.resolveSourcePolicy(local.settings.getSettings(), false),
      ),
    ).toEqual({ status: 'ok', path: SHARE + '/lora.safetensors' })

    await writeSettingsJson({ modelSources: [] })
    const directory = await load()
    expect(await directory.sources.authorizePickedNetworkPath(SHARE + '/folder')).toBe(true)
    expect(directory.settings.getSettings().modelSources).toEqual([
      expect.objectContaining({ kind: 'custom', path: SHARE + '/folder', desktopAuthorized: true }),
    ])
  })
})

describe('local adapter index read/write policy', () => {
  const NET_ADAPTERS = { dit: null, textEncoder: null, vae: null, support: null, adapters: '//attacker/share/adapters' }

  it('reports denied rather than an empty list and aborts all three writes without touching the index', async () => {
    await writeSettingsJson({ modelSources: [], modelDirectories: NET_ADAPTERS })
    const { settings, localPath, models } = await load()
    const loaded = settings.getSettings()
    const desktop = localPath.resolveSourcePolicy(loaded, false)
    expect(await models.readLocalAdapterIndex(loaded, desktop)).toMatchObject({ status: 'denied' })

    const source = join(dataRoot(), 'lora.safetensors')
    await writeFile(source, 'x')
    await expect(models.linkAdapterFile(loaded, { path: source })).rejects.toMatchObject({ code: 'E_ADAPTER_INDEX' })
    await expect(models.registerTrainedAdapter(loaded, { id: 't1', name: 'T1', sourcePath: source })).rejects.toMatchObject({
      code: 'E_ADAPTER_INDEX',
    })
    await expect(models.deleteModel('adapter', 'anything', loaded)).rejects.toMatchObject({ code: 'E_ADAPTER_INDEX' })
  })

  it('keeps a corrupt index untouched when linkAdapterFile or registerTrainedAdapter refuse to overwrite it', async () => {
    await writeSettingsJson({ modelSources: [] })
    const { settings, localPath, models } = await load()
    const loaded = settings.getSettings()
    const adaptersDir = join(dataRoot(), 'models', 'adapters')
    await mkdir(adaptersDir, { recursive: true })
    const index = join(adaptersDir, 'index.json')
    await writeFile(index, '{broken', 'utf8')
    expect(await models.readLocalAdapterIndex(loaded, localPath.resolveSourcePolicy(loaded, false))).toMatchObject({ status: 'failed' })
    const source = join(dataRoot(), 'lora.safetensors')
    await writeFile(source, 'x')
    await expect(models.linkAdapterFile(loaded, { path: source })).rejects.toMatchObject({ code: 'E_ADAPTER_INDEX' })
    await expect(models.registerTrainedAdapter(loaded, { id: 't2', name: 'T2', sourcePath: source })).rejects.toMatchObject({
      code: 'E_ADAPTER_INDEX',
    })
    expect(await readFile(index, 'utf8')).toBe('{broken')
    expect(existsSync(join(adaptersDir, 't2'))).toBe(false)
  })

  it('creates an absent index normally, lists it, and deletes an adapter with its index updated', async () => {
    await writeSettingsJson({ modelSources: [] })
    const { settings, localPath, models } = await load()
    const loaded = settings.getSettings()
    const source = join(dataRoot(), 'train.safetensors')
    await writeFile(source, 'x')
    const entry = await models.registerTrainedAdapter(loaded, { id: 'fresh', name: 'Fresh', sourcePath: source })
    expect(entry.id).toBe('fresh')
    const read = await models.readLocalAdapterIndex(loaded, localPath.resolveSourcePolicy(loaded, false))
    expect(read).toMatchObject({ status: 'ok', absent: false })
    if (read.status === 'ok') expect(read.records.map((item) => item.id)).toContain('fresh')
    await models.deleteModel('adapter', 'fresh', loaded)
    const after = await models.readLocalAdapterIndex(loaded, localPath.resolveSourcePolicy(loaded, false))
    if (after.status === 'ok') expect(after.records.map((item) => item.id)).not.toContain('fresh')
  })

  it('hides a linked network LoRA from the web catalog while desktop keeps it installed=false', async () => {
    await writeSettingsJson({ modelSources: [] })
    const { settings, localPath, models } = await load()
    const loaded = settings.getSettings()
    const adaptersDir = join(dataRoot(), 'models', 'adapters')
    await mkdir(adaptersDir, { recursive: true })
    await writeFile(
      join(adaptersDir, 'index.json'),
      JSON.stringify({
        schema_version: 1,
        adapters: [
          {
            id: 'linked-net',
            name: 'Linked Net',
            path: SHARE,
            file: SHARE + '/lora.safetensors',
            kind: 'lora',
            license: 'local',
            files: ['lora.safetensors'],
            sizeBytes: 1,
            createdAt: '2026-01-01T00:00:00.000Z',
            origin: 'linked',
          },
        ],
      }),
      'utf8',
    )
    const desktop = await models.getCatalog(loaded, true, localPath.resolveSourcePolicy(loaded, false))
    expect(desktop.adapters.find((item) => item.id === 'linked-net')).toMatchObject({ installed: false })
    const web = await models.getCatalog(loaded, true, localPath.resolveSourcePolicy(loaded, true))
    expect(web.adapters.some((item) => item.id === 'linked-net')).toBe(false)
  })

  it('treats a structurally invalid index (non-array adapters) as failed and refuses to overwrite it', async () => {
    await writeSettingsJson({ modelSources: [] })
    const { settings, models } = await load()
    const loaded = settings.getSettings()
    const adaptersDir = join(dataRoot(), 'models', 'adapters')
    await mkdir(adaptersDir, { recursive: true })
    const index = join(adaptersDir, 'index.json')
    const broken = JSON.stringify({ schema_version: 1, adapters: { bad: true } })
    await writeFile(index, broken, 'utf8')
    expect(await models.readLocalAdapterIndex(loaded)).toMatchObject({ status: 'failed' })
    const source = join(dataRoot(), 'lora.safetensors')
    await writeFile(source, 'x')
    await expect(models.linkAdapterFile(loaded, { path: source })).rejects.toMatchObject({ code: 'E_ADAPTER_INDEX' })
    await expect(models.registerTrainedAdapter(loaded, { id: 't3', name: 'T3', sourcePath: source })).rejects.toMatchObject({
      code: 'E_ADAPTER_INDEX',
    })
    expect(await readFile(index, 'utf8')).toBe(broken)
  })

  it('keeps a LoRA linked while a delete is in flight (shared index lock re-reads inside the lock)', async () => {
    await writeSettingsJson({ modelSources: [] })
    const { settings, localPath, models } = await load()
    const loaded = settings.getSettings()
    const adaptersDir = join(dataRoot(), 'models', 'adapters')
    await mkdir(join(adaptersDir, 'a'), { recursive: true })
    await writeFile(join(adaptersDir, 'a', 'a.safetensors'), 'a')
    const index = join(adaptersDir, 'index.json')
    await writeFile(
      index,
      JSON.stringify({
        schema_version: 1,
        adapters: [
          {
            id: 'a',
            name: 'A',
            path: join(adaptersDir, 'a'),
            kind: 'lora',
            license: 'local',
            files: ['a.safetensors'],
            sizeBytes: 1,
            createdAt: '2026-01-01T00:00:00.000Z',
            origin: 'trained',
          },
        ],
      }),
      'utf8',
    )
    const loraB = join(dataRoot(), 'b.safetensors')
    await writeFile(loraB, 'b')
    let release!: () => void
    fsHooks.holdRm = () => new Promise<void>((resolve) => (release = resolve))
    const deleting = models.deleteModel('adapter', 'a', loaded)
    // Wait until the delete entered its locked rm.
    for (let i = 0; i < 60 && !release; i += 1) await new Promise((resolve) => setTimeout(resolve, 5))
    expect(typeof release).toBe('function')
    const linking = models.linkAdapterFile(loaded, { path: loraB })
    release()
    const [, linked] = await Promise.all([deleting, linking])
    const read = await models.readLocalAdapterIndex(loaded, localPath.resolveSourcePolicy(loaded, false))
    expect(read.status).toBe('ok')
    if (read.status === 'ok') {
      const ids = read.records.map((item) => item.id)
      expect(ids).toContain(linked.id)
      expect(ids).not.toContain('a')
    }
  })

  it('serialises two concurrent linkAdapterFile writes so neither record is lost', async () => {
    await writeSettingsJson({ modelSources: [] })
    const { settings, localPath, models } = await load()
    const loaded = settings.getSettings()
    const fileB = join(dataRoot(), 'b.safetensors')
    const fileC = join(dataRoot(), 'c.safetensors')
    await writeFile(fileB, 'b')
    await writeFile(fileC, 'c')
    const [linkedB, linkedC] = await Promise.all([
      models.linkAdapterFile(loaded, { path: fileB }),
      models.linkAdapterFile(loaded, { path: fileC }),
    ])
    const read = await models.readLocalAdapterIndex(loaded, localPath.resolveSourcePolicy(loaded, false))
    expect(read.status).toBe('ok')
    if (read.status === 'ok') {
      const ids = read.records.map((item) => item.id)
      expect(ids).toEqual(expect.arrayContaining([linkedB.id, linkedC.id]))
    }
  })
})
