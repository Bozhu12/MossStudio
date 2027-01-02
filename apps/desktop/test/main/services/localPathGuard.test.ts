import { createHash } from 'node:crypto'
import { unlinkSync } from 'node:fs'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SHARED_MODEL_PREFIX } from '@shared/sharedModels'
import { settingsFixture } from '@test/mocks/backend/fixtures'
import { useTempDataRoot, useTempDir } from '@test/helpers/tempDir'

const calls = vi.hoisted(() => ({
  readlink: [] as string[],
  realpath: [] as string[],
  stat: [] as string[],
  open: [] as string[],
  readlinkSync: [] as string[],
  realpathSync: [] as string[],
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readlink: vi.fn((...args: Parameters<typeof actual.readlink>) => {
      calls.readlink.push(String(args[0]))
      return actual.readlink(...args)
    }),
    realpath: vi.fn((...args: Parameters<typeof actual.realpath>) => {
      const target = String(args[0])
      calls.realpath.push(target)
      // A synthetic desktop-authorized share: never contact a real network host in tests.
      if (target.replace(/\\/g, '/').toLowerCase().startsWith('//attacker')) return Promise.resolve(target)
      return actual.realpath(...args)
    }),
    stat: vi.fn((...args: Parameters<typeof actual.stat>) => {
      const target = String(args[0])
      calls.stat.push(target)
      if (target.replace(/\\/g, '/').toLowerCase().startsWith('//attacker')) {
        return Promise.resolve({ isFile: () => true, size: 10, mtimeMs: 123 } as never)
      }
      return actual.stat(...args)
    }),
    open: vi.fn((...args: Parameters<typeof actual.open>) => {
      calls.open.push(String(args[0]))
      return actual.open(...args)
    }),
  }
})
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    readlinkSync: vi.fn((...args: Parameters<typeof actual.readlinkSync>) => {
      calls.readlinkSync.push(String(args[0]))
      return actual.readlinkSync(...args)
    }),
    realpathSync: Object.assign(
      vi.fn((...args: Parameters<typeof actual.realpathSync>) => {
        calls.realpathSync.push(String(args[0]))
        return actual.realpathSync(...args)
      }),
      { native: actual.realpathSync.native },
    ),
  }
})

vi.mock('@main/services/engineInstalls', () => ({ localServerPath: () => null }))

const temp = useTempDir('mossstudio-guard-')
const dataRoot = useTempDataRoot()

function resetCalls(): void {
  for (const list of Object.values(calls)) list.length = 0
}

beforeEach(() => {
  resetCalls()
})

describe('local path guard before filesystem access', () => {
  it('refuses direct network paths with zero filesystem calls (async, sync and schema validation)', async () => {
    const { resolveLocalPath, resolveLocalPathSync, pathLinksToNetwork } = await import('@main/lib/localPath')
    const { validateJobInputs } = await import('@main/services/jobInputs')
    const network = ['', '', 'attacker', 'share', 'x.png'].join('/')
    expect(await resolveLocalPath(network)).toBeNull()
    expect(resolveLocalPathSync(network)).toBeNull()
    expect(await pathLinksToNetwork(network)).toBe(true)
    await expect(
      validateJobInputs({ initImage: { path: network, strength: 0.5 } }, { imageRoots: [temp()], controlAdapters: [] }),
    ).rejects.toThrow(/网络位置/)
    await expect(
      validateJobInputs(
        { control: { adapter: network, images: [] } },
        {
          imageRoots: [temp()],
          controlAdapters: [],
          features: {
            preview: false,
            imageInput: false,
            control: true,
            references: false,
            hires: false,
            samplers: false,
            lora: false,
            values: {},
          },
        },
      ),
    ).rejects.toThrow(/网络位置/)
    for (const list of Object.values(calls)) expect(list).toEqual([])
  })

  it('follows the complete link chain and refuses it before realpath/stat/open', async () => {
    const { resolveLocalPath } = await import('@main/lib/localPath')
    const mid = join(temp(), 'mid')
    const outer = join(temp(), 'outer')
    await symlink('//attacker/share', mid, 'dir')
    await symlink(mid, outer, 'dir')
    try {
      resetCalls()
      expect(await resolveLocalPath(outer)).toBeNull()
      expect(calls.readlink.some((path) => path === mid || path === outer)).toBe(true)
      expect(calls.realpath).toEqual([])
      expect(calls.stat).toEqual([])
      expect(calls.open).toEqual([])
    } finally {
      unlinkSync(outer)
      unlinkSync(mid)
    }
  })

  it('refuses a linked picture in an allowed folder before realpath/stat/open on the target', async () => {
    const { validateJobInputs } = await import('@main/services/jobInputs')
    const assets = join(temp(), 'assets')
    await mkdir(assets, { recursive: true })
    const link = join(assets, 'nas')
    await symlink('//attacker/share', link, 'dir')
    try {
      resetCalls()
      const bad = join(link, 'x.png')
      await expect(
        validateJobInputs({ initImage: { path: bad, strength: 0.5 } }, { imageRoots: [assets], controlAdapters: [] }),
      ).rejects.toMatchObject({
        code: 'E_INPUT_PATH',
        message: expect.stringContaining('网络位置'),
      })
      expect(calls.realpath).not.toContain(bad)
      expect(calls.realpath.some((path) => path.includes('attacker'))).toBe(false)
      expect(calls.stat).toEqual([])
      expect(calls.open).toEqual([])
    } finally {
      unlinkSync(link)
    }
  })

  it('refuses a linked control adapter before realpath/stat/open', async () => {
    const { validateJobInputs } = await import('@main/services/jobInputs')
    await mkdir(temp(), { recursive: true })
    const link = join(temp(), 'adapter-link.safetensors')
    await symlink(['', '', 'attacker', 'share', 'a.safetensors'].join('/'), link, 'file')
    try {
      resetCalls()
      await expect(
        validateJobInputs(
          { control: { adapter: link, images: [] } },
          {
            imageRoots: [temp()],
            controlAdapters: [],
            features: {
              preview: false,
              imageInput: false,
              control: true,
              references: false,
              hires: false,
              samplers: false,
              lora: false,
              values: {},
            },
          },
        ),
      ).rejects.toMatchObject({ code: 'E_INPUT_PATH' })
      expect(calls.realpath).not.toContain(link)
      expect(calls.realpath.some((path) => path.includes('attacker'))).toBe(false)
      expect(calls.stat).toEqual([])
      expect(calls.open).toEqual([])
    } finally {
      unlinkSync(link)
    }
  })

  it('allows a desktop-authorized shared model path while web submission of the same path is refused', async () => {
    const { resolveLocalPathStatus, resolveSourcePolicy } = await import('@main/lib/localPath')
    const { validateJobInputs } = await import('@main/services/jobInputs')
    const root = ['', '', 'attacker', 'share'].join('/')
    const network = root + '/model.safetensors'
    const settings = settingsFixture({ modelSources: [{ id: 'net', kind: 'custom', path: root, desktopAuthorized: true }] })
    const desktopPolicy = resolveSourcePolicy(settings, false)
    const webPolicy = resolveSourcePolicy(settings, true)
    expect(await resolveLocalPathStatus(network)).toEqual({ status: 'unsafe' })
    expect(await resolveLocalPathStatus(network, { allowNetwork: false })).toEqual({ status: 'unsafe' })
    // allowNetwork alone does not authorize an unregistered root.
    expect(await resolveLocalPathStatus(network, { allowNetwork: true })).toEqual({ status: 'unsafe' })
    resetCalls()
    expect(await resolveLocalPathStatus(network, desktopPolicy)).toEqual({ status: 'ok', path: network })
    expect(calls.realpath).toContain(network)
    expect(await resolveLocalPathStatus(network, webPolicy)).toEqual({ status: 'unsafe' })
    // Input pictures stay local even for a desktop policy.
    const strict = await validateJobInputs(
      { initImage: { path: network, strength: 0.5 } },
      { imageRoots: [network], controlAdapters: [] },
    ).catch((error: unknown) => error as { code?: string; message?: string })
    expect(strict).toMatchObject({ code: 'E_INPUT', message: expect.stringContaining('网络位置') })

    const features = {
      preview: false,
      imageInput: false,
      control: true,
      references: false,
      hires: false,
      samplers: false,
      lora: false,
      values: {},
    }
    const registered = { id: 'ctl', name: 'ctl', path: network, sizeBytes: 1, controlKinds: [], addedAt: '' }
    const desktop = await validateJobInputs(
      { control: { adapter: network, images: [] } },
      { imageRoots: [temp()], controlAdapters: [registered], features, policy: desktopPolicy },
    )
    expect(desktop.control?.adapter).toBe(network)
    const web = await validateJobInputs(
      { control: { adapter: network, images: [] } },
      { imageRoots: [temp()], controlAdapters: [registered], features, policy: webPolicy },
    ).catch((error: unknown) => error as { code?: string; message?: string })
    expect(web).toMatchObject({ code: 'E_INPUT_PATH', message: expect.stringContaining('网络位置') })
  })

  it('resolves the same registered network shared model on desktop and refuses it for web', async () => {
    const { modelPathKey, resolveSourcePolicy } = await import('@main/lib/localPath')
    const { restoreModelSources, resolveSharedWeight } = await import('@main/services/modelSources')
    const root = ['', '', 'attacker', 'share'].join('/')
    const filePath = root + '/model.safetensors'
    const modelsRoot = join(temp(), 'models')
    const settings = settingsFixture({
      modelsRoot,
      modelSources: [{ id: 'net', kind: 'custom', path: root, desktopAuthorized: true }],
    })
    const snapshotKey = createHash('sha256')
      .update(JSON.stringify([[[('net') as string, 'custom', modelPathKey(root)]], [modelPathKey(modelsRoot)]]))
      .digest('hex')
    await mkdir(join(dataRoot(), 'cache'), { recursive: true })
    await writeFile(
      join(dataRoot(), 'cache', 'shared-models.json'),
      JSON.stringify({
        engine: '',
        files: {},
        snapshot: {
          key: snapshotKey,
          statuses: [
            {
              id: 'net',
              kind: 'custom',
              path: root,
              roots: [root],
              available: 1,
              pending: 0,
              incompatible: 0,
              issues: [],
              files: [{ path: filePath, name: 'model.safetensors', size: 10, role: 'dit', state: 'available' }],
            },
          ],
          weights: [
            {
              file: { path: filePath, name: 'model.safetensors', size: 10, mtimeMs: 123, layout: 'comfyui-single-file' },
              inspection: { role: 'full', precision: 'bf16' },
              sourceIds: ['net'],
            },
          ],
        },
      }),
    )
    await restoreModelSources(settings)
    const id = SHARED_MODEL_PREFIX + createHash('sha256').update(modelPathKey(filePath)).digest('hex').slice(0, 24)
    const desktopPolicy = resolveSourcePolicy(settings, false)
    // No policy passed at all is fail-closed, and the default web flag denies network.
    expect(resolveSourcePolicy(settings)).toEqual({ web: true, allowNetwork: false, authorizedRoots: [] })
    expect(await resolveSharedWeight(id)).toBeNull()
    expect(await resolveSharedWeight(id, desktopPolicy)).toBe(filePath)
    expect(await resolveSharedWeight(id, resolveSourcePolicy(settings, true))).toBeNull()

    const { getCatalog } = await import('@main/services/models')
    const { prepareModelSource } = await import('@main/services/modelBundles')
    const sharedBinding = { bundleId: id, dit: id, textEncoder: id, vae: id }
    // Default getCatalog/prepareModelSource deny the network model; explicit desktop policy accepts it.
    expect((await getCatalog(settings)).models.some((model) => model.id === id)).toBe(false)
    expect((await getCatalog(settings, false, desktopPolicy)).models.some((model) => model.id === id)).toBe(true)
    await expect(prepareModelSource(sharedBinding, settings)).rejects.toThrow('模型组合不存在')
    expect(await prepareModelSource(sharedBinding, settings, desktopPolicy)).toEqual({
      model: filePath,
      bundle: expect.objectContaining({ id }),
      directFolder: true,
    })
  })

  it('resolves a control adapter by id for web payloads and ignores any forged path override', async () => {
    const { validateJobInputs } = await import('@main/services/jobInputs')
    const ctl = join(temp(), 'ctl.safetensors')
    await writeFile(ctl, 'x')
    const entry = {
      id: 'control-abc',
      name: 'Depth Ctl',
      path: ctl,
      sizeBytes: 1,
      controlKinds: ['depth'],
      addedAt: '2026-01-01T00:00:00.000Z',
    }
    const features = {
      preview: false,
      imageInput: false,
      control: true,
      references: false,
      hires: false,
      samplers: false,
      lora: false,
      values: {},
    }
    const resolved = await validateJobInputs(
      { control: { adapter: entry.id, path: '//attacker/share/evil.safetensors', images: [] } },
      { imageRoots: [temp()], controlAdapters: [entry], features },
    )
    expect(resolved.control?.adapter).toBe(ctl)
    expect(JSON.stringify(resolved)).not.toContain('attacker')
    const byPath = await validateJobInputs(
      { control: { adapter: ctl, images: [] } },
      { imageRoots: [temp()], controlAdapters: [entry], features },
    )
    expect(byPath.control?.adapter).toBe(ctl)
    await expect(
      validateJobInputs(
        { control: { adapter: 'unknown-adapter-id', images: [] } },
        { imageRoots: [temp()], controlAdapters: [entry], features },
      ),
    ).rejects.toMatchObject({ code: 'E_INPUT_PATH', message: expect.stringContaining('没有登记') })
    await expect(
      validateJobInputs(
        { control: { adapter: ['', '', 'attacker', 'share', 'evil.safetensors'].join('/'), images: [] } },
        { imageRoots: [temp()], controlAdapters: [entry], features },
      ),
    ).rejects.toMatchObject({ code: 'E_INPUT_PATH', message: expect.stringContaining('网络位置') })
  })

  it('still resolves a normal local file to its canonical path', async () => {
    const { resolveLocalPath } = await import('@main/lib/localPath')
    const file = join(temp(), 'local.png')
    await writeFile(file, 'x')
    resetCalls()
    expect(await resolveLocalPath(file)).toBe(file)
    expect(calls.realpath).toContain(file)
  })
})
