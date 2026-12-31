import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { deleteShootBatch, getShootBatch, listShootBatches, saveShootBatch } from '@main/services/shoot'
import type { ShootBatchSave } from '@shared/shoot'
import { useTempDataRoot } from '@test/helpers/tempDir'
import { shootBatchFixture } from '../../mocks/backend/shoot'

const dataRoot = useTempDataRoot()

function input(): ShootBatchSave {
  const { id: _id, createdAt: _createdAt, ...rest } = shootBatchFixture()
  return rest
}

describe('shoot batch storage', () => {
  it('creates a batch with a main-assigned id and createdAt, and lists it', () => {
    const batch = saveShootBatch(input())
    expect(batch.id).toMatch(/^batch-/)
    expect(batch.schemaVersion).toBe(1)
    expect(batch.createdAt).toBeTruthy()
    expect(listShootBatches()).toEqual([batch])
    expect(getShootBatch(batch.id)).toEqual(batch)
    const onDisk = JSON.parse(readFileSync(join(dataRoot(), 'shoot', `${batch.id}.json`), 'utf8')) as { id: string }
    expect(onDisk.id).toBe(batch.id)
  })

  it('keeps id and createdAt on update, and persists renderer-owned task state unchanged', () => {
    const created = saveShootBatch(input())
    const tasks = created.tasks.map((task, index) =>
      index === 0
        ? { ...task, state: 'done' as const, kept: true, outputs: [{ path: '/outputs/1.png', width: 1024, height: 1024, seed: 7 }] }
        : task,
    )
    const saved = saveShootBatch({ ...input(), id: created.id, title: '改名后的出片', tasks, state: 'finished' })
    expect(saved).toMatchObject({ id: created.id, createdAt: created.createdAt, title: '改名后的出片', state: 'finished' })
    expect(saved.updatedAt).toBeTruthy()
    expect(getShootBatch(created.id)).toEqual(saved)
  })

  it('deletes a batch, and refuses unknown or malformed ids', () => {
    const batch = saveShootBatch(input())
    deleteShootBatch(batch.id)
    expect(getShootBatch(batch.id)).toBeNull()
    expect(listShootBatches()).toEqual([])
    expect(() => saveShootBatch({ ...input(), id: batch.id })).toThrow('这个出片批次已经删除了')
    expect(() => saveShootBatch({ ...input(), id: '../outside' })).toThrow('出片批次无效，请重新打开')
    expect(() => deleteShootBatch('../outside')).toThrow('出片批次无效，请重新打开')
  })

  it('skips corrupted batch files and lists newest updatedAt first', () => {
    const dir = join(dataRoot(), 'shoot')
    mkdirSync(dir, { recursive: true })
    const older = shootBatchFixture({ id: 'batch-old', updatedAt: '2026-11-02T00:00:00.000Z' })
    const newer = shootBatchFixture({ id: 'batch-new', updatedAt: '2026-11-03T00:00:00.000Z' })
    writeFileSync(join(dir, 'batch-old.json'), JSON.stringify(older), 'utf8')
    writeFileSync(join(dir, 'batch-new.json'), JSON.stringify(newer), 'utf8')
    writeFileSync(join(dir, 'batch-broken.json'), '{"id":"batch-broken"}', 'utf8')
    writeFileSync(join(dir, 'notes.txt'), 'x', 'utf8')
    expect(listShootBatches().map((batch) => batch.id)).toEqual(['batch-new', 'batch-old'])
  })
})
