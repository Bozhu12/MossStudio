import { describe, expect, it } from 'vitest'
import { shootPoseSchema, shootStylePresetSchema } from '@shared/shoot/model'
import {
  APPEARANCE_WORD_BANK,
  SHOOT_STYLE_PRESETS,
  randomAppearance,
  stylePresetById,
} from '@shared/shoot/presets'

describe('shoot presets and random appearance', () => {
  it('ships the 12 specified presets in order with Chinese labels and the 无预设 last', () => {
    expect(SHOOT_STYLE_PRESETS).toHaveLength(12)
    expect(SHOOT_STYLE_PRESETS.map((preset) => preset.label)).toEqual([
      '写实人像写真',
      '日韩杂志画报',
      '复古胶片',
      '2.5D 原画',
      '日系二次元',
      '新海诚',
      '黑白漫画',
      '3D 次世代',
      '3D 潮玩',
      '赛博朋克',
      '设定集立绘',
      '无预设',
    ])
    expect(new Set(SHOOT_STYLE_PRESETS.map((preset) => preset.id)).size).toBe(12)
    for (const preset of SHOOT_STYLE_PRESETS) expect(shootStylePresetSchema.safeParse(preset).success).toBe(true)
    expect(stylePresetById('none')?.prompt).toBe('')
    expect(stylePresetById('anime')?.prompt.length).toBeGreaterThan(10)
    expect(stylePresetById('missing')).toBeUndefined()
  })

  it('provides an appearance word bank and deterministic seeded random picks for 随机捏人', () => {
    expect(Object.keys(APPEARANCE_WORD_BANK).length).toBeGreaterThanOrEqual(5)
    const random = () => 0.3
    const one = randomAppearance(random)
    const two = randomAppearance(random)
    expect(one).toEqual(two)
    expect(one.text).toContain(one.face)
    expect(one.text).toContain(one.hairColor)
    expect(one.text).toContain(one.skinTone)
  })

  it('accepts phase-1 lightweight poses without asset and tolerates a future optional control key on read', () => {
    expect(shootPoseSchema.parse({ description: '双手插兜站立' })).toEqual({ description: '双手插兜站立' })
    const withFutureControl = { description: '', asset: undefined, control: { adapter: '/a', images: [] } }
    // Optional-field schema extension in phase 2 is backward compatible: phase-1 data has no control, phase-2 data parses.
    expect(() => shootPoseSchema.parse(withFutureControl)).not.toThrow()
  })
})
