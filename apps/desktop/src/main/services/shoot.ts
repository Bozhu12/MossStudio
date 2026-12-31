import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { newShootId, shootBatchSchema, type ShootBatch, type ShootBatchSave } from '@shared/shoot'
import { codedError } from '../lib/codedError'
import { paths } from '../lib/paths'

/**
 * 出片 batches on disk: one `shoot/<id>.json` per batch, validated on every
 * read. Main only persists the whole document; the renderer owns task states
 * and reconciles after a restart.
 */

const BATCH_FILE = /^([A-Za-z0-9][A-Za-z0-9_-]{0,99})\.json$/
const BATCH_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/

function root(): string {
  return join(paths.root(), 'shoot')
}

function batchFile(id: string): string {
  if (!BATCH_ID.test(id)) throw codedError('E_INPUT', '出片批次无效，请重新打开')
  return join(root(), `${id}.json`)
}

function readBatch(id: string): ShootBatch | null {
  try {
    const parsed = shootBatchSchema.safeParse(JSON.parse(readFileSync(batchFile(id), 'utf8')))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function writeBatch(batch: ShootBatch): void {
  mkdirSync(root(), { recursive: true })
  const file = batchFile(batch.id)
  const temporary = `${file}.${randomUUID()}.tmp`
  writeFileSync(temporary, JSON.stringify(batch, null, 2), 'utf8')
  renameSync(temporary, file)
}

export function listShootBatches(): ShootBatch[] {
  try {
    return readdirSync(root())
      .map((name) => BATCH_FILE.exec(name)?.[1])
      .filter((id): id is string => Boolean(id))
      .map(readBatch)
      .filter((batch): batch is ShootBatch => Boolean(batch))
      .sort((a, b) => (b.updatedAt ?? b.createdAt).localeCompare(a.updatedAt ?? a.createdAt))
  } catch {
    return []
  }
}

export function getShootBatch(id: string): ShootBatch | null {
  return readBatch(id)
}

export function saveShootBatch(input: ShootBatchSave): ShootBatch {
  if (input.id !== undefined && !BATCH_ID.test(input.id)) throw codedError('E_INPUT', '出片批次无效，请重新打开')
  const existing = input.id ? readBatch(input.id) : null
  if (input.id && !existing) throw codedError('E_NOT_FOUND', '这个出片批次已经删除了')
  const now = new Date().toISOString()
  const id = existing?.id ?? input.id ?? newShootId('batch')
  // Main assigns id and createdAt for a new batch; an update keeps the original createdAt.
  const batch = shootBatchSchema.parse({
    ...input,
    schemaVersion: 1,
    id,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  })
  writeBatch(batch)
  return batch
}

export function deleteShootBatch(id: string): void {
  rmSync(batchFile(id), { force: true })
}
