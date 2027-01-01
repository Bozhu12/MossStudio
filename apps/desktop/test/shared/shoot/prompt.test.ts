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
  it('writes portrait / outfit / pose / style / framing lines in order and ends with 无文字水印', () => {
    const compiled = compileShootPrompt(combo(), { extraPrompt: '午后暖光' })
    const lines = compiled.prompt.split('\n')
    expect(lines[0]).toMatch(/^出片要求：/)
    expect(lines).toHaveLength(7)
    expect(lines[1]).toMatch(/^人物：/)
    expect(lines[1]).toContain('脸型')
    expect(lines[1]).toContain('五官')
    expect(lines[1]).toContain('发型')
    expect(lines[1]).toContain('肤色')
    expect(lines[1]).toContain('一致')
    expect(lines[2]).toMatch(/^服装：/)
    expect(lines[2]).toContain('整套')
    expect(lines[2]).toContain('配饰')
    expect(lines[3]).toMatch(/^姿势：/)
    expect(lines[3]).toContain('双手插兜站立')
    expect(lines[3]).toContain('镜头角度')
    expect(lines[3]).toContain('手指自然分开')
    expect(lines[4]).toMatch(/^风格：/)
    expect(lines[4]).toContain('写实摄影，自然光影')
    expect(lines[4]).toContain('午后暖光')
    expect(lines[5]).toMatch(/^画面：/)
    expect(lines[5]).toContain('远景全身构图')
    expect(lines[5]).toContain('双脚与鞋完整可见')
    expect(lines[5]).toContain('不出现人台')
    expect(compiled.prompt.endsWith('无文字水印')).toBe(true)
    expect(compiled.negative).toContain('塑料皮肤')
    expect(compiled.negative).toContain('水印')
    expect(compiled.negative).toContain('多余肢体')
    expect(compiled.negative).toContain('多指')
    expect(compiled.negative).toContain('手指粘连')
    expect(compiled.negative).toContain('多余手臂')
    expect(compiled.negative).toContain('服装人台')
  })

  it('uses the pose description, then the pose asset name, then the full-body default; never references a pose picture', () => {
    expect(compileShootPrompt(combo({ pose: { description: '背影回眸' } })).prompt).toContain('背面镜头角度')
    const nameOnly = compileShootPrompt(combo({ pose: { description: '', asset: asset('pose1', { name: '坐姿・后仰坐' }) } }))
    expect(nameOnly.prompt).toContain('坐姿・后仰坐')
    expect(nameOnly.prompt).not.toContain('参考姿势图')
    expect(compileShootPrompt(combo({ pose: undefined })).prompt).toContain('平视镜头角度')
  })

  it('adds a colour-matched top hint and a per-item visible checklist when metadata lists only bottoms and accessories', () => {
    const incomplete = compileShootPrompt(
      combo({
        outfit: asset('spr-0166', {
          name: '蓝色灰色牛仔牛仔裤・腰带・黑色乐福鞋・皮质包',
          tags: ['服装', '蓝色', '灰色', '牛仔', '牛仔裤', '腰带', '黑色', '乐福鞋', '皮质', '包'],
        }),
      }),
    )
    expect(incomplete.prompt).toContain('上装为蓝色上衣')
    expect(incomplete.prompt).toContain('服装单品清单')
    expect(incomplete.prompt).toContain('- 上装：蓝色上衣（完整可见）')
    expect(incomplete.prompt).toContain('- 下装：蓝色灰色牛仔牛仔裤（完整可见）')
    expect(incomplete.prompt).toContain('- 腰带：腰带（系在腰间，清晰可见）')
    expect(incomplete.prompt).toContain('- 鞋：黑色乐福鞋（双脚与鞋完整可见，不裁切）')
    expect(incomplete.prompt).toContain('- 包：皮质包（完整入镜，不被遮挡或裁出画面）')
    // Required order: top -> bottom -> belt -> shoes -> bag.
    const checklist = incomplete.prompt.split('\n').filter((line) => line.startsWith('- '))
    expect(checklist.map((line) => `${line.slice(2).split('：')[0]}：`)).toEqual(['上装：', '下装：', '腰带：', '鞋：', '包：'])
    const complete = compileShootPrompt(combo())
    expect(complete.prompt).not.toContain('上装为')
  })

  it('uses curated structured outfit items for spr-0166 (grey-blue slant-neck long sleeve + grey cargo jeans)', () => {
    const curated = compileShootPrompt(
      combo({
        outfit: asset('spr-0166', {
          sourceId: 'gia-costumes',
          name: '蓝色灰色牛仔牛仔裤・腰带・黑色乐福鞋・皮质包',
          tags: ['蓝色', '灰色', '牛仔', '牛仔裤', '腰带', '黑色', '乐福鞋', '皮质', '包'],
        }),
      }),
    )
    expect(curated.prompt).toContain('- 上装：灰蓝色斜领长袖上衣，棉质针织，贴合上身（完整可见）')
    expect(curated.prompt).toContain('- 下装：灰色多袋宽腿牛仔裤，牛仔布，裤腰系腰带（完整可见）')
    expect(curated.prompt).toContain('- 腰带：黑色皮质腰带，系在裤腰上（系在腰间，清晰可见）')
    expect(curated.prompt).toContain('- 鞋：黑色皮质乐福鞋，双脚穿着（双脚与鞋完整可见，不裁切）')
    expect(curated.prompt).toContain('- 包：黑色皮质单肩包，放在人物身侧地面（完整入镜，不被遮挡或裁出画面）')
    expect(curated.prompt).not.toContain('上装为蓝色上衣')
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

describe('compileShootPrompt reference allocation', () => {
  it('puts only the portrait into visionReferences; outfit mannequin and pose doll never enter', () => {
    const compiled = compileShootPrompt(combo())
    expect(compiled.visionReferences.paths).toEqual(['/project/assets/p1.png'])
    expect(compiled.references).toBeUndefined()
    expect(compiled.visionBudget).toEqual([{ role: 'portrait', path: '/project/assets/p1.png', maxPixels: PORTRAIT_MAX_PIXELS }])
    expect(compiled.visionReferences.maxPixels).toBe(100_000)
    expect(PORTRAIT_MAX_PIXELS).toBe(100_000)
    expect(REFERENCE_MAX_PIXELS).toBe(50_000)
    expect(compiled.notes.join('')).toContain('服装图（含人台）不再作为图像参考送入')
    expect(compiled.notes.join('')).toContain('姿势控制暂不支持')
  })

  it('never puts more than 1 default image into the default vision pool (style sample may take the next slot)', () => {
    const compiled = compileShootPrompt(combo(), { editAdapter: null })
    expect(compiled.visionReferences.paths).toHaveLength(1)
    expect(compiled.visionReferences.paths[0]).toBe('/project/assets/p1.png')
  })

  it('leaves prompt, slots and strength unchanged when no style sample is selected', () => {
    const compiled = compileShootPrompt(combo(), { features: features() })
    expect(compiled.visionReferences.paths).toEqual(['/project/assets/p1.png'])
    expect(compiled.visionReferences.weight).toBeUndefined()
    expect(compiled.visionBudget.map((item) => item.role)).toEqual(['portrait'])
    expect(compiled.prompt.split('\n')[4]).toBe('风格：写实摄影，自然光影')
  })

  it('adds the chosen style sample as the next vision slot without changing the portrait slot', () => {
    const stylePath = '/data/shoot/styles/realistic/images/img-0002.png'
    const styleReference = { styleId: 'realistic', imageId: 'img-0002', path: stylePath, file: 'images/img-0002.png' }
    const compiled = compileShootPrompt(combo({ styleReference }), { features: features() })
    expect(compiled.visionReferences.paths).toEqual(['/project/assets/p1.png', stylePath])
    expect(compiled.visionBudget).toEqual([
      { role: 'portrait', path: '/project/assets/p1.png', maxPixels: PORTRAIT_MAX_PIXELS },
      { role: 'style', path: stylePath, maxPixels: REFERENCE_MAX_PIXELS },
    ])
    expect(compiled.prompt.split('\n')[4]).toContain('画风、色彩与笔触参考所选风格样片')
    expect(compiled.visionReferences.weight).toBeUndefined()
    expect(compiled.references).toBeUndefined()

    // A sample belonging to another preset never rides with this combo.
    const mismatched = compileShootPrompt(combo({ styleReference: { ...styleReference, styleId: 'anime' } }))
    expect(mismatched.visionReferences.paths).toHaveLength(1)
  })

  it('keeps the style sample in the vision pool beside the portrait when an edit adapter drives references', () => {
    const stylePath = '/data/shoot/styles/realistic/images/img-0002.png'
    const styleReference = { styleId: 'realistic', imageId: 'img-0002', path: stylePath }
    const compiled = compileShootPrompt(combo({ styleReference }), { editAdapter: { id: 'edit-lora' } })
    expect(compiled.visionReferences.paths).toEqual(['/project/assets/p1.png', stylePath])
    expect(compiled.references).toBeUndefined()
  })

  it('drops the style sample with the other vision references when the engine lacks visionReferences support', () => {
    const styleReference = { styleId: 'realistic', imageId: 'img-0002', path: '/data/shoot/styles/realistic/images/img-0002.png' }
    const compiled = compileShootPrompt(combo({ styleReference }), { features: features({ visionReferences: false }) })
    expect(compiled.visionReferences.paths).toEqual([])
    expect(compiled.notes.join('')).toContain('人物参考图')
  })

  it('with an edit adapter keeps only the portrait in visionReferences and sends no outfit/pose references', () => {
    const compiled = compileShootPrompt(combo({ style: { ...combo().style, lora: { id: 'style-lora', strength: 0.6 } } }), {
      editAdapter: { id: 'edit-lora', strength: 0.9 },
      referenceMaxEdge: 1280,
    })
    expect(compiled.visionReferences.paths).toEqual(['/project/assets/p1.png'])
    expect(compiled.references).toBeUndefined()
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
    expect(unknown.visionReferences.paths).toEqual(['/project/assets/p1.png'])
    expect(unknown.references).toBeUndefined()
    expect(unknown.notes.join('')).toContain('姿势控制暂不支持')
  })

  it('degrades portrait weight below 1 to full strength when visionGuidance is missing', () => {
    const guided = compileShootPrompt(combo(), { portraitStrength: 0.7, features: features({ visionGuidance: true }) })
    expect(guided.visionReferences.weight).toBe(0.7)

    const degraded = compileShootPrompt(combo(), { portraitStrength: 0.7, features: features({ visionGuidance: false }) })
    expect(degraded.visionReferences.weight).toBeUndefined()
    expect(degraded.notes.join('')).toContain('参考强度')
  })

  it('drops LoRA adapters with a note when the engine lacks lora support, still sending only the portrait reference', () => {
    const compiled = compileShootPrompt(combo({ style: { ...combo().style, lora: { id: 'style-lora', strength: 1 } } }), {
      editAdapter: { id: 'edit-lora' },
      features: features({ lora: false, references: false }),
    })
    expect(compiled.adapters).toEqual([])
    expect(compiled.references).toBeUndefined()
    expect(compiled.notes.join('')).toContain('LoRA')
    expect(compiled.visionReferences.paths).toEqual(['/project/assets/p1.png'])
  })
})
