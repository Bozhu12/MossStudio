import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

/**
 * Boots the real backend entry (backend/index.ts) against a fake Electron parent port and
 * checks the HTTP route guard end to end: a valid web bearer token must still get 403 for the
 * blocked account routes, and the blocked handler must never be reached over RPC.
 */
describe('backend HTTP account route guard', () => {
  const token = 'a'.repeat(48)
  const rpcCalls: string[] = []
  const crafted: Record<string, unknown> = {}
  let port = 0
  let onMessage: ((event: { data?: unknown }) => void) | null = null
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
        on: (_event: string, listener: (event: { data?: unknown }) => void) => {
          onMessage = listener
        },
        postMessage: (message: unknown) => {
          const payload = message as { type?: string; port?: number; id?: string; method?: string }
          if (payload.type === 'ready') ready(Number(payload.port ?? 0))
          if (payload.type === 'rpc') {
            const method = String(payload.method ?? '')
            rpcCalls.push(method)
            const result = crafted[method] ?? null
            setImmediate(() => onMessage?.({ data: { type: 'rpc-result', id: payload.id, result } }))
          }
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

  it('strips desktop and UNC paths from the real HTTP /api/models and /api/jobs answers', async () => {
    crafted['listModels'] = {
      updatedAt: '2026-01-01T00:00:00.000Z',
      source: 'local',
      bundles: [],
      models: [
        {
          id: 'm1',
          name: 'Base',
          provider: 'local',
          repo: 'C:\\models\\m1',
          revision: 'local',
          role: 'full',
          precision: '',
          format: 'diffusers',
          family: 'x',
          license: 'x',
          tags: [],
          installed: true,
          installedBytes: 1,
          localPath: 'D:\\models\\base',
        },
      ],
      adapters: [
        {
          id: 'lora-hf',
          name: 'LoRA HF',
          provider: 'hf',
          repo: 'org/lora',
          revision: 'main',
          kind: 'lora',
          license: 'x',
          files: [],
          sizeBytes: 1,
          tags: [],
          installed: true,
          installedBytes: 1,
        },
        {
          id: 'lora-net',
          name: 'LoRA Net',
          provider: 'local',
          repo: '\\\\nas\\share\\lora.safetensors',
          revision: 'local',
          kind: 'lora',
          license: 'local',
          files: [],
          sizeBytes: 1,
          tags: [],
          installed: true,
          installedBytes: 1,
        },
      ],
    }
    crafted['listJobs'] = [
      {
        id: 'job-1',
        instanceId: 'local',
        instanceName: 'This computer',
        mode: 'runner',
        state: 'running',
        stage: 'denoise',
        startedAt: '2026-01-01T00:00:00.000Z',
        params: {
          prompt: 'a cat',
          negativePrompt: '',
          width: 1024,
          height: 1024,
          steps: 20,
          cfg: 3,
          seed: 1,
          profile: 'base',
          adapters: [{ path: 'E:\\loras\\x.safetensors', strength: 0.8 }],
        },
        progress: { stage: 'denoise', current: 1, total: 20, percent: 5 },
        modelSnapshot: { bundleId: 'moss-sft', path: '\\\\nas\\models\\m', files: { ditFile: 'C:\\m\\dit.safetensors' } },
        logPath: 'C:\\logs\\job.jsonl',
        controlModelPath: 'F:\\ctrl\\x.bin',
      },
    ]
    const headers = { authorization: 'Bearer ' + token }
    const modelsResponse = await fetch('http://127.0.0.1:' + port + '/api/models', { headers })
    expect(modelsResponse.status).toBe(200)
    const modelsText = await modelsResponse.text()
    expect(modelsText).not.toMatch(/C:\\|D:\\|\\\\nas/i)
    expect(modelsText).toContain('lora-hf')
    // Safe LoRA entries remain (submitted by id); the network adapter's repo is replaced by its display name.
    expect(modelsText).toContain('lora-net')
    expect(modelsText).toContain('LoRA Net')
    const jobsResponse = await fetch('http://127.0.0.1:' + port + '/api/jobs', { headers })
    expect(jobsResponse.status).toBe(200)
    const jobsText = await jobsResponse.text()
    expect(jobsText).not.toMatch(/C:\\|E:\\|F:\\|\\\\nas/i)
    expect(JSON.parse(jobsText)[0].params.adapters[0].strength).toBe(0.8)
    expect(JSON.parse(jobsText)[0].id).toBe('job-1')
  })
})
