import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Settings } from '@shared/types'
import { settingsFixture } from '@test/mocks/backend/fixtures'
import { useTempDataRoot } from '@test/helpers/tempDir'
import { AdapterResolutionError, resolveCanvasAdapters } from '@main/services/adapterResolution'

const dataRoot = useTempDataRoot()
const settings = (): Settings => settingsFixture({ modelsRoot: join(dataRoot(), 'models') })

function adapterFile(id: string): string {
  return join(dataRoot(), 'weights', `${id}.safetensors`)
}

beforeEach(async () => {
  const adapters = join(dataRoot(), 'models', 'adapters')
  await mkdir(adapters, { recursive: true })
  await mkdir(join(dataRoot(), 'weights'), { recursive: true })
  const records = await Promise.all(
    ['style', 'detail', 'soft'].map(async (id) => {
      const file = adapterFile(id)
      await writeFile(file, 'weight')
      return {
        id,
        name: `Name of ${id}`,
        path: join(dataRoot(), 'weights'),
        file,
        kind: 'lora',
        license: 'local',
        files: [`${id}.safetensors`],
        sizeBytes: 6,
        createdAt: '2027-01-02T00:00:00.000Z',
        origin: 'linked',
      }
    }),
  )
  await writeFile(join(adapters, 'index.json'), JSON.stringify({ schema_version: 1, adapters: records }))
})

describe('resolveCanvasAdapters (real models resolver)', () => {
  it('returns nothing for empty or malformed input without touching the library', async () => {
    for (const input of [undefined, null, 'x', [], [{ id: '../escape' }, { id: '' }, 3]]) {
      expect(await resolveCanvasAdapters(settings(), input)).toEqual([])
    }
  })

  it('resolves ids to real weight files with normalised strengths, dropping duplicates', async () => {
    const result = await resolveCanvasAdapters(settings(), [
      { id: 'style', strength: 0.856 },
      { id: 'style', strength: 2 },
      { id: 'detail', strength: 9 },
      { id: 'soft', strength: 'abc' },
    ])
    expect(result).toEqual([
      { path: adapterFile('style'), strength: 0.86 },
      { path: adapterFile('detail'), strength: 2 },
      { path: adapterFile('soft'), strength: 1 },
    ])
  })

  it('skips a LoRA at strength 0: neither required nor sent, here or remotely', async () => {
    expect(
      await resolveCanvasAdapters(settings(), [
        { id: 'missing-off', strength: 0 },
        { id: 'style', strength: 1 },
      ]),
    ).toEqual([{ path: adapterFile('style'), strength: 1 }])
    expect(await resolveCanvasAdapters(settings(), [{ id: 'style', strength: 0 }], { hostId: 'gpu-box' })).toEqual([])
  })

  it('fails loudly, naming every missing adapter', async () => {
    const error = await resolveCanvasAdapters(settings(), [
      { id: 'missing-a' },
      { id: 'style' },
      { id: 'missing-b' },
    ]).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AdapterResolutionError)
    expect((error as Error).message).toContain('「missing-a」「missing-b」')
  })

  it('refuses LoRA on a remote engine host before resolving anything', async () => {
    await expect(resolveCanvasAdapters(settings(), [{ id: 'style' }], { hostId: 'gpu-box' })).rejects.toThrow(AdapterResolutionError)
    expect(await resolveCanvasAdapters(settings(), [], { hostId: 'gpu-box' })).toEqual([])
  })
})
