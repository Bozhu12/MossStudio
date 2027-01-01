import { describe, expect, it } from 'vitest'
import { expandRecipe, startBatch, type ShootAssetRef, type ShootRecipe } from '@shared/shoot'
import type { EngineFeatures } from '@shared/types'
import { SFT_BUNDLE_IDS, catalogFixture, engineFeaturesFixture } from '../../mocks/backend/fixtures'
import { editAdapterFor, taskRequest } from '@renderer/pages/shoot/submit'

function recipe(patch: Partial<ShootRecipe> = {}): ShootRecipe {
  const portrait: ShootAssetRef = {
    sourceId: 'anhao-portraits',
    assetId: 'p-1',
    name: '人像甲',
    localPath: '/project/assets/portrait.png',
    rating: 'sfw',
  }
  return {
    projectId: 'project-shoot',
    portraits: [portrait],
    outfits: [{ sourceId: 'outfits', assetId: 'o-1', name: '旗袍', localPath: '/project/assets/outfit.png', rating: 'sfw' }],
    poses: [{ description: '双手插兜站立' }],
    styleIds: ['realistic'],
    copies: 1,
    draft: true,
    size: { width: 832, height: 832 },
    extraPrompt: '',
    ...patch,
  }
}

const features = engineFeaturesFixture()
const catalog = catalogFixture({ installed: SFT_BUNDLE_IDS })

describe('shoot taskRequest', () => {
  it('builds a flat engine request with projectId, frozen slots, model binding and a fresh seed each time', () => {
    const batch = startBatch(recipe(), { id: 'batch-1', features })
    const task = batch.tasks[0]!
    const first = taskRequest(batch, task, catalog, features, { preferredBundleId: null })
    const second = taskRequest(batch, task, catalog, features, { preferredBundleId: null })

    expect(first.ok).toBe(true)
    if (!first.ok || !second.ok) return
    expect(first.body['projectId']).toBe('project-shoot')
    expect('canvasId' in first.body).toBe(false)
    expect('canvasLineage' in first.body).toBe(false)
    expect(String(first.body['canvasTitle'])).toContain('出片 · ')
    expect(first.body['profile']).toBe('dmd8')
    expect(first.body['steps']).toBe(8)
    expect(first.body['prompt']).toContain('人物：')
    expect(first.body['prompt']).toContain('服装：旗袍')
    expect(first.body['prompt']).toContain('双手插兜站立')
    expect(first.body['visionReferences']).toEqual({
      paths: ['/project/assets/portrait.png'],
      maxPixels: 100_000,
    })
    expect('references' in first.body).toBe(false)
    expect(first.body['seed']).not.toBe(second.body['seed'])
    expect(first.body['modelBinding']).toMatchObject({ bundleId: expect.any(String) })
  })

  it('omits vision and LoRA inputs when the engine reports no support', () => {
    const batch = startBatch(recipe(), { id: 'batch-2', features })
    const task = batch.tasks[0]!
    const noVision: EngineFeatures = { ...features, visionReferences: false, lora: false }
    const withLoraTask = { ...task, request: { ...task.request, adapters: [{ id: 'lora-1', strength: 0.8 }] } }
    const catalogWithLora = { ...catalog, adapters: [{ ...catalog.adapters[0]!, id: 'lora-1', installed: true }] }
    const result = taskRequest(batch, withLoraTask, catalogWithLora, noVision)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.body['visionReferences']).toBeUndefined()
    expect(result.body['adapters']).toEqual([])
    expect(result.notes.length).toBeGreaterThanOrEqual(2)
  })

  it('passes portraitStrength 1.2 through as vision weight on vision_guidance engines and omits it otherwise', () => {
    const guidedFeatures: EngineFeatures = { ...features, visionGuidance: true }
    const highBatch = startBatch(recipe({ portraitStrength: 1.2 }), { id: 'batch-w12', features: guidedFeatures })
    const high = taskRequest(highBatch, highBatch.tasks[0]!, catalog, guidedFeatures, { preferredBundleId: null })
    expect(high.ok).toBe(true)
    if (high.ok) {
      expect((high.body['visionReferences'] as { weight?: number }).weight).toBe(1.2)
      expect(high.notes.some((note) => note.includes('高于 100%'))).toBe(true)
    }

    // Default 1.0 omits `weight` so the engine does not run its extra cond pass.
    const normalBatch = startBatch(recipe({ portraitStrength: 1 }), { id: 'batch-w1', features: guidedFeatures })
    const normal = taskRequest(normalBatch, normalBatch.tasks[0]!, catalog, guidedFeatures, { preferredBundleId: null })
    expect(normal.ok).toBe(true)
    if (normal.ok) expect('weight' in (normal.body['visionReferences'] as object)).toBe(false)

    // Below 1 passes through on vision_guidance engines, and is dropped on engines without vision_guidance.
    const lowBatch = startBatch(recipe({ portraitStrength: 0.7 }), { id: 'batch-w07', features: guidedFeatures })
    const low = taskRequest(lowBatch, lowBatch.tasks[0]!, catalog, guidedFeatures, { preferredBundleId: null })
    expect(low.ok && (low.body['visionReferences'] as { weight?: number }).weight).toBe(0.7)

    const legacyFeatures: EngineFeatures = { ...features, visionGuidance: false }
    const legacyHighBatch = startBatch(recipe({ portraitStrength: 1.2 }), { id: 'batch-w12l', features: legacyFeatures })
    const legacy = taskRequest(legacyHighBatch, legacyHighBatch.tasks[0]!, catalog, legacyFeatures, {
      preferredBundleId: null,
    })
    expect(legacy.ok).toBe(true)
    if (legacy.ok) {
      expect('weight' in (legacy.body['visionReferences'] as object)).toBe(false)
      expect(legacy.notes.some((note) => note.includes('不支持调参考强度'))).toBe(true)
    }
  })

  it('reports missing model libraries or uninstalled bundles with retry flags', () => {
    const batch = startBatch(recipe(), { id: 'batch-3', features })
    const task = batch.tasks[0]!
    expect(taskRequest(batch, task, null, features)).toEqual({ ok: false, message: '正在读取模型库…', retry: true })
    const uninstalled = taskRequest(batch, task, catalogFixture({ installed: [] }), features)
    expect(uninstalled.ok).toBe(false)
    if (!uninstalled.ok) expect(uninstalled.retry).toBe(false)
  })

  it('keeps frozen task requests unchanged when recipe size differs and detects edit adapters by tag', () => {
    const draft = recipe()
    const fullRecipe = recipe({ draft: false })
    expect(expandRecipe(draft).tasks[0]!.request.steps).toBe(8)
    expect(expandRecipe(fullRecipe).tasks[0]!.request.steps).toBe(20)
    expect(editAdapterFor(catalog)).toBeNull()
    const withEdit = {
      ...catalog,
      adapters: [{ ...catalog.adapters[0]!, id: 'edit-lora', installed: true, tags: ['edit'] }],
    }
    expect(editAdapterFor(withEdit)).toEqual({ id: 'edit-lora', strength: 1 })
  })
})
