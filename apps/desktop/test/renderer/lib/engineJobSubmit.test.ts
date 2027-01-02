import { afterEach, describe, expect, it, vi } from 'vitest'
import { postEngineJob } from '@renderer/lib/engineJobSubmit'

const ready = { ready: true, url: 'http://127.0.0.1:9', token: 'a'.repeat(48) }
async function failureOf(promise: Promise<unknown>): Promise<{ message: string; retryable: boolean }> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason as { message: string; retryable: boolean },
  )
  if (!error) throw new Error('expected the submit to fail')
  return error
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('postEngineJob classification', () => {
  it('marks a network failure retryable=false', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('network down')
      }),
    )
    const error = await failureOf(postEngineJob(ready, { prompt: 'x' }))
    expect(error.retryable).toBe(false)
    expect(error.message).toContain('network down')
  })

  it('marks a timeout/abort retryable=false', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
          }),
      ),
    )
    const pending = failureOf(postEngineJob(ready, { prompt: 'x' }))
    await vi.advanceTimersByTimeAsync(60_000)
    const error = await pending
    expect(error.retryable).toBe(false)
  })

  it('marks an HTTP 200 answer that cannot be parsed or recognised retryable=false', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new Error('bad json')
        },
      })),
    )
    const error = await failureOf(postEngineJob(ready, { prompt: 'x' }))
    expect(error.retryable).toBe(false)
    expect(error.message).toContain('无法识别')
  })

  it('marks explicit HTTP rejections 400/409/422 retryable=true with the server message', async () => {
    for (const status of [400, 409, 422]) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({ ok: false, status, json: async () => ({ error: `refused ${status}` }) })),
      )
      const error = await failureOf(postEngineJob(ready, { prompt: 'x' }))
      expect(error.retryable, String(status)).toBe(true)
      expect(error.message).toBe(`refused ${status}`)
    }
  })

  it('marks a backend that is not ready retryable=true', async () => {
    vi.stubGlobal('fetch', vi.fn())
    for (const backend of [null, { ready: false, url: 'http://x', token: 't' }]) {
      const error = await failureOf(postEngineJob(backend, { prompt: 'x' }))
      expect(error.retryable).toBe(true)
    }
    expect(fetch).not.toHaveBeenCalled()
  })
})
