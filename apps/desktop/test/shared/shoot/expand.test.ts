import { describe, expect, it } from 'vitest'
import { shootBatchSchema, shootRecipeSchema, shootTaskSchema, startBatch } from '@shared/shoot'
import { expandRecipe } from '@shared/shoot/expand'
import { MAX_BATCH_TASKS } from '@shared/shoot/model'
import { asset, makeRecipe } from './helpers'

describe('expandRecipe', () => {
  it('orders combinations portrait first: portrait -> outfit -> pose -> style -> copies', () => {
    const recipe = makeRecipe({
      portraits: [asset('p1'), asset('p2')],
      outfits: [asset('o1'), asset('o2')],
      poses: [{ description: '站立' }, { description: '坐姿' }],
      styleIds: ['realistic', 'anime'],
      copies: 2,
    })
    const { tasks, problems } = expandRecipe(recipe, { batchId: 'b1' })
    expect(problems).toEqual([])
    // 2 portraits * 2 outfits * 2 poses * 2 styles * 2 copies = 32, 16 per portrait
    expect(tasks).toHaveLength(32)
    const p1Tasks = tasks.filter((task) => task.combo.portrait.assetId === 'p1')
    const firstP2Index = tasks.findIndex((task) => task.combo.portrait.assetId === 'p2')
    expect(p1Tasks).toHaveLength(16)
    expect(firstP2Index).toBe(16)
    expect(tasks.slice(0, 16).every((task) => task.combo.portrait.assetId === 'p1')).toBe(true)
    expect(p1Tasks.slice(0, 8).map((task) => task.combo.outfit?.assetId)).toEqual(['o1', 'o1', 'o1', 'o1', 'o1', 'o1', 'o1', 'o1'])
    expect(p1Tasks.slice(0, 4).map((task) => task.combo.style.id)).toEqual(['realistic', 'realistic', 'anime', 'anime'])
    // copies sit innermost: two copies of the very same combination sit next to each other
    expect(tasks[0]!.combo).toEqual(tasks[1]!.combo)
  })

  it('gives the first portrait every combination before the second portrait starts', () => {
    const { tasks } = expandRecipe(
      makeRecipe({ portraits: [asset('a'), asset('b')], outfits: [asset('x'), asset('y')], styleIds: ['realistic', 'none'] }),
      { batchId: 'b' },
    )
    expect(tasks.map((task) => `${task.combo.portrait.assetId}:${task.combo.outfit?.assetId}:${task.combo.style.id}`)).toEqual([
      'a:x:realistic',
      'a:x:none',
      'a:y:realistic',
      'a:y:none',
      'b:x:realistic',
      'b:x:none',
      'b:y:realistic',
      'b:y:none',
    ])
  })

  it('skips empty outfit and pose dimensions as one empty slot each', () => {
    const { tasks, problems } = expandRecipe(makeRecipe({ portraits: [asset('p1')], outfits: [], poses: [], styleIds: ['anime', 'none'] }))
    expect(problems).toEqual([])
    expect(tasks).toHaveLength(2)
    expect(tasks.every((task) => !task.combo.outfit && !task.combo.pose)).toBe(true)
  })

  it('deduplicates repeated portraits, outfits, poses and styleIds so each combination is built once', () => {
    const { tasks } = expandRecipe(
      makeRecipe({
        portraits: [asset('p1'), asset('p1'), asset('p1', { name: 'renamed duplicate id' })],
        outfits: [asset('o1'), asset('o1')],
        poses: [
          { description: '站立', asset: asset('pose1') },
          { description: '站立', asset: asset('pose1') },
        ],
        styleIds: ['realistic', 'realistic'],
      }),
    )
    expect(tasks).toHaveLength(1)
  })

  it('deduplicates local-imported assets that have no remote assetId by localPath', () => {
    const localA = asset('a', { assetId: undefined, localPath: '/assets/a.png' })
    const localADup = { ...localA, name: 'same file again' }
    const { tasks } = expandRecipe(makeRecipe({ portraits: [localA, localADup] }))
    expect(tasks).toHaveLength(1)
  })

  it('leaves tasks unchanged when no style sample is selected and attaches the sample to its own style only', () => {
    const plain = expandRecipe(makeRecipe({ portraits: [asset('p1')], styleIds: ['realistic'] }), { batchId: 'plain' })
    expect(plain.tasks[0]!.combo.styleReference).toBeUndefined()
    expect(plain.tasks[0]!.request.visionReferences.paths).toEqual(['/project/assets/p1.png'])

    const styleReference = { styleId: 'realistic', imageId: 'img-0002', path: '/data/shoot/styles/realistic/images/img-0002.png' }
    const selected = expandRecipe(makeRecipe({ portraits: [asset('p1')], styleIds: ['realistic', 'anime'], styleReference }), {
      batchId: 'selected',
    })
    const realistic = selected.tasks.filter((task) => task.combo.style.id === 'realistic')
    const anime = selected.tasks.filter((task) => task.combo.style.id === 'anime')
    expect(realistic).toHaveLength(1)
    expect(realistic[0]!.combo.styleReference).toEqual(styleReference)
    expect(realistic[0]!.request.visionReferences.paths).toEqual(['/project/assets/p1.png', styleReference.path])
    expect(anime).toHaveLength(1)
    expect(anime[0]!.combo.styleReference).toBeUndefined()
    expect(anime[0]!.request.visionReferences.paths).toEqual(['/project/assets/p1.png'])
  })

  it('freezes the selected style reference in frozen task snapshots and schemas', () => {
    const styleReference = { styleId: 'realistic', imageId: 'img-0002', path: '/data/shoot/styles/realistic/images/img-0002.png' }
    const recipe = makeRecipe({ portraits: [asset('p1')], styleIds: ['realistic'], styleReference })
    const batch = startBatch(recipe, { batchId: 'batch-style' })
    expect(batch.tasks[0]!.combo.styleReference).toEqual(styleReference)
    expect(shootBatchSchema.safeParse(batch).success).toBe(true)
    expect(shootTaskSchema.safeParse(batch.tasks[0]).success).toBe(true)
    expect(shootRecipeSchema.safeParse(recipe).success).toBe(true)
  })

  it('uses standard 24-step CFG 3 parameters unless draft is explicitly on', () => {
    const standard = expandRecipe(makeRecipe({ draft: false, portraits: [asset('p1')] }))
    expect(standard.tasks[0]!.request.steps).toBe(24)
    expect(standard.tasks[0]!.request.cfg).toBe(3)
    expect(standard.tasks[0]!.request.width).toBe(1024)
    expect(standard.tasks[0]!.request.height).toBe(1024)

    const draft = expandRecipe(makeRecipe({ draft: true, portraits: [asset('p1')] }))
    expect(draft.tasks[0]!.request.steps).toBe(8)
    expect(draft.tasks[0]!.request.cfg).toBe(1)
  })

  it('keeps outfit mannequin and pose doll pictures out of visionReferences in frozen tasks', () => {
    const { tasks } = expandRecipe(
      makeRecipe({
        portraits: [asset('p1')],
        outfits: [asset('o1')],
        poses: [{ description: '坐姿', asset: asset('pose1') }],
      }),
    )
    expect(tasks).toHaveLength(1)
    expect(tasks[0]!.request.visionReferences.paths).toEqual(['/project/assets/p1.png'])
    expect(tasks[0]!.request.references).toBeUndefined()
    expect(tasks[0]!.request.prompt).toContain('坐姿')
    expect(tasks[0]!.request.prompt).toContain('素材 o1')
  })

  it('reports Chinese problems when portraits or styles are missing', () => {
    const noPortrait = expandRecipe(makeRecipe({ portraits: [] }))
    expect(noPortrait.tasks).toEqual([])
    expect(noPortrait.problems.join('')).toContain('人像')

    const noStyle = expandRecipe(makeRecipe({ styleIds: [] }))
    expect(noStyle.tasks).toEqual([])
    expect(noStyle.problems.join('')).toContain('风格')

    const unknownStyle = expandRecipe(makeRecipe({ styleIds: ['missing-style'] }))
    expect(unknownStyle.tasks).toEqual([])
    expect(unknownStyle.problems.length).toBeGreaterThan(0)
  })

  it('enforces the hard cap of 64 with a Chinese problem and slices tasks, and warns above 24', () => {
    const over = expandRecipe(
      makeRecipe({
        portraits: [asset('1'), asset('2'), asset('3')],
        outfits: [asset('o1'), asset('o2'), asset('o3')],
        styleIds: ['realistic', 'anime', 'none'],
      }),
    )
    // 3 * 3 * 1 * 3 = 27: above the 24 soft limit, below the 64 hard cap
    expect(over.tasks).toHaveLength(27)
    expect(over.problems).toEqual([])
    expect(over.warnings.length).toBeGreaterThan(0)

    const exact = expandRecipe(
      makeRecipe({ portraits: [asset('1'), asset('2')], outfits: Array.from({ length: 32 }, (_, i) => asset(`o${i}`)) }),
    )
    expect(exact.tasks).toHaveLength(64)
    expect(exact.problems).toEqual([])
    expect(MAX_BATCH_TASKS).toBe(64)

    const tooMany = expandRecipe(
      makeRecipe({ portraits: [asset('1'), asset('2')], outfits: Array.from({ length: 33 }, (_, i) => asset(`o${i}`)) }),
    )
    expect(tooMany.tasks).toHaveLength(64)
    expect(tooMany.problems).toContain('一次最多 64 张，请减少一维')

    const quiet = expandRecipe(makeRecipe({ outfits: Array.from({ length: 12 }, (_, i) => asset(`o${i}`)), styleIds: ['realistic'] }))
    // 2 portraits * 12 outfits = 24, not above 24
    expect(quiet.tasks).toHaveLength(24)
    expect(quiet.warnings).toEqual([])
  })
})
