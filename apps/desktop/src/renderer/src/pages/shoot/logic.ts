import { retryDelay } from '@shared/batchPolicy'
import type { ShootTask } from '@shared/shoot'

/**
 * Remaining seconds for a `waiting` task's retry countdown, computed from `retryAt`
 * against `nowMs` (callers pass `Date.now()` at render time, never a mount-time
 * snapshot) and clamped to `[1, retryDelay(attempts)]` seconds so clock skew or a
 * far-off `retryAt` can never flash an inflated number.
 */
export function retryCountdownSeconds(task: Pick<ShootTask, 'retryAt' | 'attempts'>, nowMs: number = Date.now()): number {
  const intervalSeconds = Math.ceil(retryDelay(Math.max(1, task.attempts)) / 1000)
  const dueMs = task.retryAt ? Date.parse(task.retryAt) : nowMs + retryDelay(Math.max(1, task.attempts))
  if (!Number.isFinite(dueMs)) return intervalSeconds
  const remainingMs = Math.min(retryDelay(Math.max(1, task.attempts)), Math.max(0, dueMs - nowMs))
  return Math.max(1, Math.min(intervalSeconds, Math.ceil(remainingMs / 1000)))
}
