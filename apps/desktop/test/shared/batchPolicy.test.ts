import { describe, expect, it } from 'vitest'
import { DEFAULT_CONCURRENCY, MAX_ATTEMPTS, RETRY_BACKOFF_MS, retryDelay } from '@shared/batchPolicy'

describe('the batch retry policy', () => {
  it('waits 15 seconds times the attempt number before the next retry', () => {
    expect(RETRY_BACKOFF_MS).toBe(15_000)
    expect(retryDelay(1)).toBe(15_000)
    expect(retryDelay(2)).toBe(30_000)
  })

  it('allows three attempts and sends two tasks at once by default', () => {
    expect(MAX_ATTEMPTS).toBe(3)
    expect(DEFAULT_CONCURRENCY).toBe(2)
  })
})
