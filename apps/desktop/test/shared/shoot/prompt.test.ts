import { describe, expect, it } from 'vitest'
import type { EngineFeatures } from '@shared/types'
import type { ShootCombo } from '@shared/shoot/model'
import { PORTRAIT_MAX_PIXELS, REFERENCE_MAX_PIXELS, compileShootPrompt } from '@shared/shoot/prompt'
import { asset } from './helpers'

const features = (patch: Partial<EngineFeatures> = {}): EngineFeatures => ({
  preview: true,
  imageInput: true,
  control: true,
  references: true,
  visionReferences: true,
  visionGuidance: true,
  hires: true,
  samplers: true,
  lora: true,
  values: {},
  ...patch,
})

function combo(patch: Partial<ShootCombo> = {}): ShootCombo {
  return {
    portrait: asset('p1', { name: '人像一' }),
    outfit: asset('o1', { name: '白裙' }),
    pose: { description: '双手插兜站立', asset: asset('pose1', { name: '站姿图' }) },
    style: { id: 'realistic', label: '写实人像写真', prompt: '写实摄影，自然光影', negative: '塑料皮肤' },
    ...patch,
  }
}

describe('compileShootPrompt four-part prompt', () => {
  it('writes portrait / outfit / pose / style lines in order and ends with 无文字水印', () => {
    const compiled = compileShootPrompt(combo(), { extraPrompt: '午后暖光' })
    const lines = compiled.prompt.split('\n')
    expect(lines).toHaveLength(5)
    expect(lines[0]).toMatch(/^人物：/)
    expect(lines[0]).toContain('脸型')
    expect(lines[0]).toContain('五官')
    expect(lines[0]).toContain('发型')
    expect(lines[0]).toContain('肤色')
    expect(lines[0]).toContain('一致')
    expect(lines[1]).toMatch(/^服装：/)
    expect(lines[1]).toContain('整套')
    expect(lines[1]).toContain('配饰')
    expect(lines[2]).toMatch(/^姿势：/)
    expect(lines[2]).toContain('双手插兜站立')
    expect(lines[2]).toContain('镜头角度')
    expect(lines[3]).toMatch(/^风格：/)
    expect(lines[3]).toContain('写实摄影，自然光影')
    expect(lines[3]).toContain('午后暖光')
    expect(compiled.prompt.endsWith('无文字水印')).toBe(true)
    expect(compiled.negative).toContain('塑料皮肤')
    expect(compiled.negative).toContain('水印')
  })

  it('uses camera keywords from the pose description and a full-body default otherwise', () => {
    expect(compileShootPrompt(combo({ pose: { description: '背影回眸' } })).prompt).toContain('背面镜头角度')
    expect(compileShootPrompt(combo({ pose: undefined })).prompt).toContain('平视镜头角度')
  })

  it('describes text-only portraits (随机捏人) with their appearance text and keeps full outfit defaults without outfit', () => {
    const compiled = compileShootPrompt(
      combo({
        portrait: asset('none', { assetId: undefined, localPath: undefined, name: '黑长直发，杏眼' }),
        outfit: undefined,
        pose: undefined,
      }),
    )
    expect(compiled.prompt).toContain('黑长直发，杏眼')
    expect(compiled.prompt).toContain('整套服装')
    expect(compiled.visionReferences.paths).toEqual([])
  })
})

describe('compileShootPrompt reference allocation (design 3.6)', () => {
  it('default scene puts portrait + outfit + pose references into visionReferences (<=3), never references', () => {
    const compiled = compileShootPrompt(combo())
    expect(compiled.visionReferences.paths).toEqual(['/project/assets/p1.png', '/project/assets/o1.png', '/project/assets/pose1.png'])
    expect(compiled.references).toBeUndefined()
    expect(compiled.visionBudget).toEqual([
      { role: 'portrait', path: '/project/assets/p1.png', maxPixels: PORTRAIT_MAX_PIXELS },
      { role: 'outfit', path: '/project/assets/o1.png', maxPixels: REFERENCE_MAX_PIXELS },
      { role: 'pose', path: '/project/assets/pose1.png', maxPixels: REFERENCE_MAX_PIXELS },
    ])
    expect(compiled.visionReferences.maxPixels).toBe(100_000)
    expect(PORTRAIT_MAX_PIXELS).toBe(100_000)
    expect(REFERENCE_MAX_PIXELS).toBe(50_000)
  })

  it('never puts more than 3 images into the default vision pool (4th slot stays free)', () => {
    const compiled = compileShootPrompt(combo(), { editAdapter: null })
    expect(compiled.visionReferences.paths.length).toBeLessThanOrEqual(3)
    expect(compiled.visionReferences.paths[0]).toBe('/project/assets/p1.png')
  })

  it('leaves prompt, slots and strength unchanged when no style sample is selected', () => {
    const compiled = compileShootPrompt(combo(), { features: features() })
    expect(compiled.visionReferences.paths).toEqual(['/project/assets/p1.png', '/project/assets/o1.png', '/project/assets/pose1.png'])
    expect(compiled.visionReferences.weight).toBeUndefined()
    expect(compiled.visionBudget.map((item) => item.role)).toEqual(['portrait', 'outfit', 'pose'])
    expect(compiled.prompt.split('\n')[3]).toBe('风格：写实摄影，自然光影')
  })

  it('adds the chosen style sample as the 4th vision slot without changing portrait/outfit/pose slots', () => {
    const stylePath = '/data/shoot/styles/realistic/images/img-0002.png'
    const styleReference = { styleId: 'realistic', imageId: 'img-0002', path: stylePath, file: 'images/img-0002.png' }
    const compiled = compileShootPrompt(combo({ styleReference }), { features: features() })
    expect(compiled.visionReferences.paths).toEqual([
      '/project/assets/p1.png',
      '/project/assets/o1.png',
      '/project/assets/pose1.png',
      stylePath,
    ])
    expect(compiled.visionBudget).toEqual([
      { role: 'portrait', path: '/project/assets/p1.png', maxPixels: PORTRAIT_MAX_PIXELS },
      { role: 'outfit', path: '/project/assets/o1.png', maxPixels: REFERENCE_MAX_PIXELS },
      { role: 'pose', path: '/project/assets/pose1.png', maxPixels: REFERENCE_MAX_PIXELS },
      { role: 'style', path: stylePath, maxPixels: REFERENCE_MAX_PIXELS },
    ])
    expect(compiled.prompt.split('\n')[3]).toContain('画风、色彩与笔触参考所选风格样片')
    expect(compiled.visionReferences.weight).toBeUndefined()
    expect(compiled.references).toBeUndefined()

    // A sample belonging to another preset never rides with this combo.
    const mismatched = compileShootPrompt(combo({ styleReference: { ...styleReference, styleId: 'anime' } }))
    expect(mismatched.visionReferences.paths).toHaveLength(3)
  })

  it('keeps the style sample in the vision pool beside the portrait when an edit adapter drives references', () => {
    const stylePath = '/data/shoot/styles/realistic/images/img-0002.png'
    const styleReference = { styleId: 'realistic', imageId: 'img-0002', path: stylePath }
    const compiled = compileShootPrompt(combo({ styleReference }), { editAdapter: { id: 'edit-lora' } })
    expect(compiled.visionReferences.paths).toEqual(['/project/assets/p1.png', stylePath])
    expect(compiled.references).toEqual({ paths: ['/project/assets/o1.png', '/project/assets/pose1.png'], maxEdge: 1024 })
  })

  it('drops the style sample with the other vision references when the engine lacks visionReferences support', () => {
    const styleReference = { styleId: 'realistic', imageId: 'img-0002', path: '/data/shoot/styles/realistic/images/img-0002.png' }
    const compiled = compileShootPrompt(combo({ styleReference }), { features: features({ visionReferences: false }) })
    expect(compiled.visionReferences.paths).toEqual([])
    expect(compiled.notes.join('')).toContain('人物参考图')
  })

  it('with an edit adapter puts portrait in visionReferences and outfit/pose in references, adding the adapter', () => {
    const compiled = compileShootPrompt(combo({ style: { ...combo().style, lora: { id: 'style-lora', strength: 0.6 } } }), {
      editAdapter: { id: 'edit-lora', strength: 0.9 },
      referenceMaxEdge: 1280,
    })
    expect(compiled.visionReferences.paths).toEqual(['/project/assets/p1.png'])
    expect(compiled.references).toEqual({ paths: ['/project/assets/o1.png', '/project/assets/pose1.png'], maxEdge: 1280 })
    expect(compiled.adapters).toEqual([
      { id: 'edit-lora', strength: 0.9 },
      { id: 'style-lora', strength: 0.6 },
    ])
  })

  it('does not put outfit/pose into references without an edit adapter', () => {
    expect(compileShootPrompt(combo(), { editAdapter: null }).references).toBeUndefined()
    expect(compileShootPrompt(combo(), {}).references).toBeUndefined()
  })

  it('drops vision references with a Chinese note when the engine lacks visionReferences, but keeps them when features are unknown', () => {
    const unsupported = compileShootPrompt(combo(), { features: features({ visionReferences: false }) })
    expect(unsupported.visionReferences.paths).toEqual([])
    expect(unsupported.notes.join('')).toContain('人物参考图')

    const unknown = compileShootPrompt(combo(), { features: null })
    expect(unknown.visionReferences.paths).toHaveLength(3)
    expect(unknown.notes).toEqual([])
  })

  it('degrades portrait weight below 1 to full strength when visionGuidance is missing', () => {
    const guided = compileShootPrompt(combo(), { portraitStrength: 0.7, features: features({ visionGuidance: true }) })
    expect(guided.visionReferences.weight).toBe(0.7)

    const degraded = compileShootPrompt(combo(), { portraitStrength: 0.7, features: features({ visionGuidance: false }) })
    expect(degraded.visionReferences.weight).toBeUndefined()
    expect(degraded.notes.join('')).toContain('参考强度')
  })

  it('drops LoRA adapters with a note when the engine lacks lora support, and references when it lacks references', () => {
    const compiled = compileShootPrompt(combo({ style: { ...combo().style, lora: { id: 'style-lora', strength: 1 } } }), {
      editAdapter: { id: 'edit-lora' },
      features: features({ lora: false, references: false }),
    })
    expect(compiled.adapters).toEqual([])
    expect(compiled.references).toBeUndefined()
    expect(compiled.notes.length).toBe(2)
    expect(compiled.visionReferences.paths).toEqual(['/project/assets/p1.png'])
  })
})
