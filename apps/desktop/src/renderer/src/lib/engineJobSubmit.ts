import type { BackendInfo } from '@shared/backend'
import type { JobRecord } from '@shared/types'

/**
 * Posts an engine job to the local backend's /api/engine-jobs. A backend that
 * is still starting is reported as a plain message so the caller can retry.
 */

function isJob(value: unknown): value is JobRecord {
  return Boolean(value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string')
}

export async function postEngineJob(backend: BackendInfo | null, body: Record<string, unknown>): Promise<JobRecord> {
  if (!backend?.ready || !backend.url || !backend.token) throw new Error('生成服务还在启动，请稍等几秒再试')
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 60_000)
  try {
    const response = await fetch(`${backend.url}/api/engine-jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${backend.token}` },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    const answer: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const error = answer && typeof answer === 'object' && 'error' in answer ? (answer as { error: unknown }).error : null
      throw new Error(typeof error === 'string' ? error : `生成服务返回了错误（${response.status}）`)
    }
    if (!isJob(answer)) throw new Error('生成服务返回了无法识别的任务')
    return answer
  } finally {
    window.clearTimeout(timer)
  }
}
