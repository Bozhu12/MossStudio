/**
 * Retry and concurrency policy shared by batch queues (manga panels, shoot
 * tasks). Only the policy lives here; each queue keeps its own state machine.
 */

/** A failed run is retried with a new seed up to this many attempts before it is marked failed. */
export const MAX_ATTEMPTS = 3

/** Wait before retry N is this times N (15 s, then 30 s): a run that ran out of graphics memory rarely succeeds at once. */
export const RETRY_BACKOFF_MS = 15_000

/** Tasks sent to the engine at once by default; the engine queues them anyway, this keeps retries close. */
export const DEFAULT_CONCURRENCY = 2

/** How long to wait before retry number `attempts` (1-based), in milliseconds. */
export function retryDelay(attempts: number): number {
  return RETRY_BACKOFF_MS * attempts
}
