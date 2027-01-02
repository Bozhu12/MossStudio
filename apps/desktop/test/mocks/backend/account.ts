/**
 * Account and admin handlers of the mock backend, mirroring the local SQLite
 * account service. Data-driven through `state.account`:
 *
 *   state.account.owner     local owner flag (owner is admin without login by default)
 *   state.account.session   what account:status answers
 *   state.account.users     admin:users rows
 *   state.account.config    admin:config entries (masked values already)
 *   state.account.guide     admin:guide records
 *   state.account.lastCode  the code account:start issued; account:verify accepts it
 *   state.account.sendError when set, account:start fails with E_SMTP and this message
 */
import { Ipc } from '@shared/channels'
import {
  ACCOUNT_STATUS_LABEL,
  DEFAULT_CODE_LENGTH,
  DEFAULT_CODE_TTL_MINUTES,
  allowedRejectionMessage,
  decideAllowedAccess,
  isSensitiveConfigKey,
  maskSecret,
  normalizeEmail,
  parseEmailList,
  type AdminAllowedRow,
  type AdminConfigEntry,
  type AdminGuideRecord,
  type AdminUserRow,
  type AuthSession,
  type AuthStartResult,
} from '@shared/account'

export interface MockAccountState {
  owner: boolean
  session: AuthSession
  users: AdminUserRow[]
  allowed: AdminAllowedRow[]
  config: AdminConfigEntry[]
  guide: AdminGuideRecord[]
  lastCode: string | null
  sendError: string | null
  nextGuideId: number
}

function configEntry(key: string, value: string, description = ''): AdminConfigEntry {
  const sensitive = isSensitiveConfigKey(key)
  return {
    key,
    value: sensitive ? '' : value,
    maskedValue: sensitive && value ? maskSecret(value) : null,
    sensitive,
    configured: value.length > 0,
    description,
    recordId: key,
  }
}

export function accountStateFixture(patch: Partial<MockAccountState> = {}): MockAccountState {
  return {
    owner: true,
    session: {
      authenticated: true,
      email: 'owner@example.com',
      isAdmin: true,
      owner: true,
      projectId: 'user-owner-12345678',
      machineCode: 'MOCK-MACHINE-0001',
      configError: null,
    },
    users: [
      {
        recordId: 'owner@example.com',
        email: 'owner@example.com',
        status: 'active',
        statusLabel: '已激活',
        projectId: 'user-owner-12345678',
        machineCode: 'MOCK-MACHINE-0001',
        activatedAt: '2026-12-01T08:00:00.000Z',
        lastLogin: '2026-12-31T12:00:00.000Z',
        usage: { images: 12, bytes: 18_000_000 },
      },
      {
        recordId: 'friend@example.com',
        email: 'friend@example.com',
        status: 'pending',
        statusLabel: '待验证',
        projectId: '',
        machineCode: '',
        activatedAt: null,
        lastLogin: null,
        usage: { images: 0, bytes: 0 },
      },
    ],
    allowed: [],
    config: [
      configEntry('smtp.host', 'smtp.qq.com', 'QQ 邮箱 SMTP 服务器地址'),
      configEntry('smtp.port', '465'),
      configEntry('smtp.secure', 'true'),
      configEntry('smtp.user', 'owner@qq.com'),
      configEntry('smtp.pass', 'fixture-auth-code'),
      configEntry('smtp.from', 'owner@qq.com'),
      configEntry('code.ttlMinutes', '10'),
      configEntry('code.length', '6'),
      configEntry('admin.emails', 'owner@example.com'),
    ],
    guide: [
      {
        recordId: 'guide-default',
        title: '登录与首次出片引导',
        description: '先在创作页写一句描述，再点生成。',
        enabled: false,
        imagePath: '/fixtures/guide.png',
        imageName: 'mossstudio-onboarding-guide.png',
        imageWidth: 1080,
        imageHeight: 5189,
        imageSize: 2_860_530,
        imageUpdatedAt: '2026-12-31T12:00:00.000Z',
      },
    ],
    lastCode: null,
    sendError: null,
    nextGuideId: 2,
    ...patch,
  }
}

interface AccountContext {
  state: { account: MockAccountState }
  emit: (event: string, data: unknown) => void
}

type Handler = (payload: unknown, context: AccountContext) => unknown

function requireAdmin(state: MockAccountState): void {
  if (state.owner && !state.session.email) return
  if (!state.session.authenticated || !state.session.isAdmin) {
    throw Object.assign(new Error('当前账号不是管理员'), { code: 'E_FORBIDDEN' })
  }
}

function allowedRows(state: MockAccountState): AdminAllowedRow[] {
  const loggedIn = new Set(state.users.filter((user) => user.lastLogin !== null).map((user) => normalizeEmail(user.email)))
  return state.allowed.map((row) => ({ ...row, loggedIn: loggedIn.has(row.email) }))
}

function allowedRow(email: string, note: string, enabled: boolean): AdminAllowedRow {
  const now = new Date().toISOString()
  return {
    recordId: email,
    email,
    note,
    enabled,
    statusLabel: enabled ? '已授权' : '已停用',
    loggedIn: false,
    createdAt: now,
    updatedAt: now,
  }
}

function assertAllowed(state: MockAccountState, email: string): void {
  const access = decideAllowedAccess(state.allowed, email)
  if (access === 'not_allowed' || access === 'disabled') {
    throw Object.assign(new Error(allowedRejectionMessage(access)), { code: 'E_ACCOUNT_NOT_ALLOWED' })
  }
}

export function addAccountHandlers(
  register: (channel: string, handler: (payload: unknown, context: AccountContext) => unknown) => void,
  toIpcError: (code: string, message: string) => Error,
): void {
  const handlers = new Map<string, Handler>()

  handlers.set(Ipc.authStatus, (_, { state }) => state.account.session)

  handlers.set(Ipc.authStart, (payload, { state }) => {
    const input = payload as { email?: string }
    const email = normalizeEmail(input.email ?? '')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Object.assign(new Error('请输入有效的邮箱地址'), { code: 'E_ACCOUNT_INPUT' })
    assertAllowed(state.account, email)
    if (state.account.sendError) throw Object.assign(new Error(state.account.sendError), { code: 'E_SMTP' })
    const existing = state.account.users.find((user) => normalizeEmail(user.email) === email)
    if (existing?.status === 'disabled') throw Object.assign(new Error('该邮箱已被禁用，请联系管理员'), { code: 'E_ACCOUNT_DISABLED' })
    state.account.lastCode = '123456'
    const result: AuthStartResult = {
      email,
      expiresAt: new Date(Date.now() + DEFAULT_CODE_TTL_MINUTES * 60_000).toISOString(),
      codeLength: DEFAULT_CODE_LENGTH,
      ttlMinutes: DEFAULT_CODE_TTL_MINUTES,
      cooldownSeconds: 30,
    }
    return result
  })

  handlers.set(Ipc.authVerify, (payload, { state }) => {
    const input = payload as { email?: string; code?: string }
    const email = normalizeEmail(input.email ?? '')
    if (!state.account.lastCode || input.code !== state.account.lastCode) {
      throw Object.assign(new Error('验证码不正确，请检查后重试'), { code: 'E_CODE' })
    }
    assertAllowed(state.account, email)
    const existing = state.account.users.find((user) => normalizeEmail(user.email) === email)
    if (existing?.status === 'disabled') throw Object.assign(new Error('该邮箱已被禁用，请联系管理员'), { code: 'E_ACCOUNT_DISABLED' })
    const projectId = existing?.projectId || `user-${(email.split('@')[0] ?? 'user').replace(/[^a-zA-Z0-9_-]/g, '')}-12345678`
    const now = new Date().toISOString()
    const isAdmin = state.account.config.some((entry) => entry.key === 'admin.emails' && entry.value.split(/[\s,;]+/).includes(email))
    state.account.users = existing
      ? state.account.users.map((user) =>
          user.recordId === existing.recordId
            ? {
                ...user,
                status: 'active',
                statusLabel: '已激活',
                projectId,
                machineCode: state.account.session.machineCode,
                activatedAt: user.activatedAt ?? now,
                lastLogin: now,
              }
            : user,
        )
      : [
          ...state.account.users,
          {
            recordId: email,
            email,
            status: 'active',
            statusLabel: '已激活',
            projectId,
            machineCode: state.account.session.machineCode,
            activatedAt: now,
            lastLogin: now,
            usage: { images: 0, bytes: 0 },
          },
        ]
    state.account.lastCode = null
    state.account.session = {
      authenticated: true,
      email,
      isAdmin,
      owner: state.account.owner,
      projectId,
      machineCode: state.account.session.machineCode,
      configError: null,
    }
    return state.account.session
  })

  handlers.set(Ipc.authUseLocal, (_, { state }) => {
    if (!state.account.owner) throw Object.assign(new Error('仅本机主人可以使用本机模式'), { code: 'E_FORBIDDEN' })
    state.account.session = {
      authenticated: true,
      email: null,
      isAdmin: true,
      owner: true,
      projectId: 'owner-local',
      machineCode: state.account.session.machineCode,
      configError: state.account.session.configError,
    }
    return state.account.session
  })

  handlers.set(Ipc.authLogout, (_, { state }) => {
    state.account.session = {
      authenticated: false,
      email: null,
      isAdmin: state.account.owner,
      owner: state.account.owner,
      projectId: null,
      machineCode: state.account.session.machineCode,
      configError: null,
    }
    return true
  })

  handlers.set(Ipc.authGuide, (_, { state }) => state.account.guide.filter((record) => record.enabled).at(-1) ?? null)

  handlers.set(Ipc.adminUsers, (_, { state }) => {
    requireAdmin(state.account)
    return state.account.users
  })

  handlers.set(Ipc.adminUserStatus, (payload, { state }) => {
    requireAdmin(state.account)
    const { email, status } = payload as { email: string; status: 'active' | 'disabled' }
    const normalized = normalizeEmail(email)
    const existing = state.account.users.find((user) => normalizeEmail(user.email) === normalized)
    if (!existing) throw Object.assign(new Error('用户不存在'), { code: 'E_ACCOUNT_NOT_FOUND' })
    if (status === 'disabled' && state.account.session.email === normalized) {
      throw Object.assign(new Error('不能停用当前登录的账号'), { code: 'E_FORBIDDEN' })
    }
    const updated: AdminUserRow = {
      ...existing,
      status,
      statusLabel: ACCOUNT_STATUS_LABEL[status],
    }
    state.account.users = state.account.users.map((user) => (user.recordId === existing.recordId ? updated : user))
    return updated
  })

  handlers.set(Ipc.adminAllowed, (_, { state }) => {
    requireAdmin(state.account)
    return allowedRows(state.account)
  })

  handlers.set(Ipc.adminAllowedAdd, (payload, { state }) => {
    requireAdmin(state.account)
    const input = payload as { text: string; note?: string; enabled?: boolean }
    const { valid, invalid } = parseEmailList(input.text)
    if (invalid.length) throw Object.assign(new Error(`邮箱格式不正确：${invalid.join('、')}`), { code: 'E_ACCOUNT_INPUT' })
    if (!valid.length) throw Object.assign(new Error('请输入至少一个邮箱地址'), { code: 'E_ACCOUNT_INPUT' })
    for (const email of valid) {
      const existing = state.account.allowed.find((row) => row.email === email)
      const note = input.note?.trim()
      if (existing) {
        state.account.allowed = state.account.allowed.map((row) =>
          row.email === email
            ? {
                ...row,
                note: note || row.note,
                enabled: input.enabled ?? row.enabled,
                statusLabel: (input.enabled ?? row.enabled) ? '已授权' : '已停用',
              }
            : row,
        )
      } else {
        const enabled = input.enabled !== false
        state.account.allowed = [...state.account.allowed, allowedRow(email, note ?? '', enabled)]
      }
    }
    return allowedRows(state.account)
  })

  handlers.set(Ipc.adminAllowedUpdate, (payload, { state }) => {
    requireAdmin(state.account)
    const input = payload as { email: string; note?: string; enabled?: boolean }
    const email = normalizeEmail(input.email)
    const existing = state.account.allowed.find((row) => row.email === email)
    if (!existing) throw Object.assign(new Error('授权邮箱不存在'), { code: 'E_ACCOUNT_NOT_FOUND' })
    const enabled = input.enabled ?? existing.enabled
    state.account.allowed = state.account.allowed.map((row) =>
      row.email === email
        ? {
            ...row,
            note: input.note === undefined ? row.note : input.note,
            enabled,
            statusLabel: enabled ? '已授权' : '已停用',
            updatedAt: new Date().toISOString(),
          }
        : row,
    )
    return allowedRows(state.account)
  })

  handlers.set(Ipc.adminAllowedDelete, (payload, { state }) => {
    requireAdmin(state.account)
    const email = normalizeEmail((payload as { email: string }).email)
    if (!state.account.allowed.some((row) => row.email === email)) {
      throw Object.assign(new Error('授权邮箱不存在'), { code: 'E_ACCOUNT_NOT_FOUND' })
    }
    state.account.allowed = state.account.allowed.filter((row) => row.email !== email)
    return allowedRows(state.account)
  })

  handlers.set(Ipc.adminConfig, (_, { state }) => {
    requireAdmin(state.account)
    return state.account.config
  })

  handlers.set(Ipc.adminConfigSave, (payload, { state }) => {
    requireAdmin(state.account)
    const { key, value } = payload as { key: string; value: string }
    const existing = state.account.config.find((entry) => entry.key === key)
    const sensitive = isSensitiveConfigKey(key)
    if (sensitive && value === '') return state.account.config
    if (existing) {
      state.account.config = state.account.config.map((entry) =>
        entry.key === key
          ? {
              ...entry,
              value: sensitive ? '' : value,
              maskedValue: sensitive && value ? maskSecret(value) : null,
              configured: true,
              recordId: key,
            }
          : entry,
      )
    } else {
      state.account.config = [...state.account.config, configEntry(key, value)]
    }
    return state.account.config
  })

  handlers.set(Ipc.adminGuide, (_, { state }) => {
    requireAdmin(state.account)
    return state.account.guide
  })

  handlers.set(Ipc.adminGuideSave, (payload, { state }) => {
    requireAdmin(state.account)
    const input = payload as { recordId: string | null; title: string; description: string; enabled: boolean }
    if (input.recordId) {
      const existing = state.account.guide.find((record) => record.recordId === input.recordId)
      if (!existing) throw Object.assign(new Error('引导内容记录不存在'), { code: 'E_GUIDE' })
      const updated: AdminGuideRecord = { ...existing, title: input.title, description: input.description, enabled: input.enabled }
      state.account.guide = state.account.guide.map((record) => (record.recordId === input.recordId ? updated : record))
      return updated
    }
    const created: AdminGuideRecord = {
      recordId: `guide-${state.account.nextGuideId}`,
      title: input.title,
      description: input.description,
      enabled: input.enabled,
      imagePath: null,
      imageName: null,
      imageWidth: null,
      imageHeight: null,
      imageSize: null,
      imageUpdatedAt: null,
    }
    state.account.nextGuideId += 1
    state.account.guide = [...state.account.guide, created]
    return created
  })

  handlers.set(Ipc.adminGuideUpload, (payload, { state }) => {
    requireAdmin(state.account)
    const { recordId } = payload as { recordId: string; path: string }
    const existing = state.account.guide.find((record) => record.recordId === recordId)
    if (!existing) throw Object.assign(new Error('引导内容记录不存在'), { code: 'E_GUIDE_IMAGE' })
    const updated: AdminGuideRecord = {
      ...existing,
      imagePath: '/fixtures/uploaded-guide.png',
      imageName: 'uploaded-guide.png',
      imageWidth: 1080,
      imageHeight: 5189,
      imageSize: 12345,
      imageUpdatedAt: new Date().toISOString(),
    }
    state.account.guide = state.account.guide.map((record) => (record.recordId === recordId ? updated : record))
    return updated
  })

  for (const [channel, handler] of handlers) {
    register(channel, (payload, context) => {
      try {
        return handler(payload, context)
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && 'message' in error) {
          throw toIpcError(String((error as { code: unknown }).code), String((error as { message: unknown }).message))
        }
        throw error
      }
    })
  }
}
