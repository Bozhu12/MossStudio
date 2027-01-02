import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

/**
 * Boots the real backend entry (backend/index.ts) against a fake Electron parent port and
 * checks the HTTP route guard end to end: a valid web bearer token must still get 403 for the
 * blocked account routes, and the blocked handler must never be reached over RPC.
 */
describe('backend HTTP account route guard', () => {
  const token = 'a'.repeat(48)
  const rpcCalls: string[] = []
  let port = 0
  let close: (() => Promise<void>) | undefined
  const previousEnv: Record<string, string | undefined> = {}

  beforeAll(async () => {
    vi.resetModules()
    for (const key of ['CLOVER_BACKEND_TOKEN', 'CLOVER_BACKEND_HOST', 'CLOVER_BACKEND_PORT', 'CLOVER_WEB_ROOT']) {
      previousEnv[key] = process.env[key]
    }
    process.env['CLOVER_BACKEND_TOKEN'] = token
    process.env['CLOVER_BACKEND_HOST'] = '127.0.0.1'
    process.env['CLOVER_BACKEND_PORT'] = '0'
    process.env['CLOVER_WEB_ROOT'] = ''
    let ready!: (value: number) => void
    const readyPromise = new Promise<number>((resolve) => {
      ready = resolve
    })
    Object.defineProperty(process, 'parentPort', {
      configurable: true,
      value: {
        on: () => undefined,
        postMessage: (message: unknown) => {
          const payload = message as { type?: string; port?: number; method?: string }
          if (payload.type === 'ready') ready(Number(payload.port ?? 0))
          if (payload.type === 'rpc') rpcCalls.push(String(payload.method ?? ''))
        },
      },
    })
    const backend = await import('../../../src/backend/index')
    close = backend.closeBackend
    port = await readyPromise
  })

  afterAll(async () => {
    await close?.()
    delete (process as { parentPort?: unknown }).parentPort
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  it('answers 403 for GET /api/account/guide with a valid web token and never calls its handler', async () => {
    rpcCalls.length = 0
    const response = await fetch(`http://127.0.0.1:${port}/api/account/guide`, {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: '账号与系统管理请在桌面端操作' })
    expect(rpcCalls).toEqual([])
  })

  it('answers 403 for the other account routes before their handlers', async () => {
    rpcCalls.length = 0
    for (const [method, path] of [
      ['POST', '/api/account/start'],
      ['POST', '/api/account/verify'],
      ['POST', '/api/account/logout'],
      ['POST', '/api/account/status'],
    ] as const) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: method === 'POST' ? JSON.stringify({ email: 'someone@example.com', code: '000000' }) : undefined,
      })
      expect(response.status, `${method} ${path}`).toBe(403)
    }
    expect(rpcCalls).toEqual([])
  })

  it('still answers the public owner-local status route without touching the desktop account', async () => {
    rpcCalls.length = 0
    const response = await fetch(`http://127.0.0.1:${port}/api/account/status`, {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      authenticated: true,
      email: null,
      isAdmin: false,
      owner: true,
      projectId: null,
      machineCode: '',
      configError: null,
    })
    expect(rpcCalls).toEqual([])
  })
})
