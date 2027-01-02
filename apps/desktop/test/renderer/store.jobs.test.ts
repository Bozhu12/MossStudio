import { describe, expect, it } from 'vitest'
import type { JobRecord } from '@shared/types'
import { mergeJobStartup } from '@renderer/store'

function job(id: string, state: JobRecord['state'], patch: Partial<JobRecord> = {}): JobRecord {
  return {
    id,
    instanceId: 'engine',
    instanceName: 'MossInfer',
    mode: 'runner',
    state,
    stage: 'denoise',
    params: { prompt: '猫', negativePrompt: '', width: 512, height: 512, steps: 20, cfg: 3, seed: 1 },
    progress: { stage: 'denoise', current: 0, total: 20, percent: 0 },
    startedAt: '2027-01-01T00:00:00.000Z',
    ...patch,
  } as unknown as JobRecord
}

describe('mergeJobStartup', () => {
  it('keeps a finished snapshot over an older running event that arrived during startup', () => {
    const finished = job('j1', 'succeeded', {
      progress: { stage: 'save', current: 20, total: 20, percent: 100 },
      endedAt: '2027-01-01T00:00:05.000Z',
      exitCode: 0,
    })
    const events = new Map<string, JobRecord>([
      ['j1', job('j1', 'running', { progress: { stage: 'denoise', current: 5, total: 20, percent: 25 } })],
    ])
    expect(mergeJobStartup([finished], events)[0]).toMatchObject({ id: 'j1', state: 'succeeded', endedAt: '2027-01-01T00:00:05.000Z' })
  })

  it('keeps a finished event over a stale running snapshot, and includes jobs only the event delivered', () => {
    const snapshot = job('j1', 'running', { progress: { stage: 'denoise', current: 5, total: 20, percent: 25 } })
    const finished = job('j1', 'succeeded', {
      progress: { stage: 'save', current: 20, total: 20, percent: 100 },
      endedAt: '2027-01-01T00:00:05.000Z',
    })
    const extra = job('j2', 'succeeded', { startedAt: '2027-01-01T00:00:01.000Z', endedAt: '2027-01-01T00:00:06.000Z' })
    const merged = mergeJobStartup(
      [snapshot],
      new Map<string, JobRecord>([
        ['j1', finished],
        ['j2', extra],
      ]),
    )
    expect(merged.map((item) => item.id)).toEqual(['j2', 'j1'])
    expect(merged.find((item) => item.id === 'j1')).toMatchObject({ state: 'succeeded', endedAt: '2027-01-01T00:00:05.000Z' })
  })

  it('prefers the newer preview/endedAt when both records are terminal', () => {
    const older = job('j1', 'succeeded', {
      progress: { stage: 'save', current: 20, total: 20, percent: 100 },
      preview: { path: '/p.png', step: 10, total: 20, seq: 5 },
    })
    const newer = job('j1', 'succeeded', {
      progress: { stage: 'save', current: 20, total: 20, percent: 100 },
      endedAt: '2027-01-01T00:00:07.000Z',
    })
    expect(mergeJobStartup([older], new Map<string, JobRecord>([['j1', newer]]))[0]).toMatchObject({ endedAt: '2027-01-01T00:00:07.000Z' })
  })
})
