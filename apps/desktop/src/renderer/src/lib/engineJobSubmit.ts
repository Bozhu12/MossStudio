import type { BackendInfo } from '@shared/backend'
import type { JobRecord } from '@shared/types'

/**
 * Posts an engine job to the local backend's /api/engine-jobs. A backend that
 * is still starting is reported as a plain message so the caller can retry.
 */

function isJob(value: unknown): value is JobRecord {
  return Boolean(value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string')
}

function submitError(message: string, retryable: boolean): Error & { retryable: boolean } {
  return Object.assign(new Error(message), { retryable })
}

/** `retryable` is true only when the request certainly produced no job (backend not ready or explicit rejection). */
export async function postEngineJob(backend: BackendInfo | null, body: Record<string, unknown>): Promise<JobRecord> {
  if (!backend?.ready || !backend.url || !backend.token) throw submitError('生成服务还在启动，请稍等几秒再试', true)
  const desktopKey = (backend as BackendInfo & { desktopKey?: string }).desktopKey
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 60_000)
  try {
    let response: Response
    try {
      response = await fetch(`${backend.url}/api/engine-jobs`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${backend.token}`,
          ...(desktopKey ? { 'x-clover-desktop': desktopKey } : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
    } catch (error) {
      throw submitError(error instanceof Error ? error.message : String(error), false)
    }
    const answer: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const error = answer && typeof answer === 'object' && 'error' in answer ? (answer as { error: unknown }).error : null
      throw submitError(typeof error === 'string' ? error : `生成服务返回了错误（${response.status}）`, true)
    }
    if (!isJob(answer)) throw submitError('生成服务返回了无法识别的任务', false)
    return answer
  } finally {
    window.clearTimeout(timer)
  }
}
