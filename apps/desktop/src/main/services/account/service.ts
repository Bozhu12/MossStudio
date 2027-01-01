/**
 * Email-code login, one-person-one-project activation and the admin backend,
 * backed only by the local SQLite account database. Nothing here touches the
 * network except sending the verification mail over SMTP.
 */
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  ACCOUNT_STATUS_LABEL,
  allowedRejectionMessage,
  decideAllowedAccess,
  emptyAuthSession,
  isValidEmail,
  isSensitiveConfigKey,
  normalizeEmail,
  parseEmailList,
  type AdminAllowedAddInput,
  type AdminAllowedDeleteInput,
  type AdminAllowedRow,
  type AdminAllowedUpdateInput,
  type AdminConfigEntry,
  type AdminConfigSaveInput,
  type AdminGuideRecord,
  type AdminGuideSaveInput,
  type AdminGuideUploadInput,
  type AdminUserRow,
  type AdminUserStatusInput,
  type AuthSession,
  type AuthStartResult,
  type AuthVerifyInput,
  type UserUsage,
} from '@shared/account'
import { codedError } from '../../lib/codedError'
import { paths } from '../../lib/paths'
import { VerificationCodeStore, type CodeStoreOptions } from './codes'
import { missingSmtpKeys, maskConfigEntries, parseRuntimeConfig, requireSmtpConfig, type SmtpSettings } from './config'
import { openAccountDb, type AccountDatabase, type AllowedUserRecord, type GuideRecord, type UserRecord } from './db'
import { copyGuideImage } from './guide'
import { machineCode as computeMachineCode } from './machine'
import { sendVerificationMail } from './smtp'
import { ensureOwnerProject, ensureUserProject, userProjectId } from './userProject'

export interface AccountServiceDeps {
  databaseFile?: () => string
  accountDir?: () => string
  machine?: () => string
  now?: () => number
  codes?: CodeStoreOptions
  sendMail?: (config: SmtpSettings, input: { to: string; code: string; ttlMinutes: number }) => Promise<void>
  seedGuideImage?: () => string | null
}

const CODE_MESSAGES: Record<string, string> = {
  missing: '验证码不存在或已失效，请重新获取',
  expired: '验证码已过期，请重新获取',
  too_many_attempts: '验证码错误次数过多，请重新获取',
  invalid: '验证码不正确，请检查后重试',
}

const SESSION_KEYS = {
  email: 'session.email',
  machine: 'session.machineCode',
  projectId: 'session.projectId',
  local: 'session.local',
} as const
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'])

function usageInDir(dir: string): UserUsage {
  const usage: UserUsage = { images: 0, bytes: 0 }
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return usage
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      const nested = usageInDir(full)
      usage.images += nested.images
      usage.bytes += nested.bytes
    } else if (entry.isFile()) {
      try {
        usage.bytes += statSync(full).size
      } catch {
        // file changed while walking
      }
      const dot = entry.name.lastIndexOf('.')
      if (dot > 0 && IMAGE_EXTENSIONS.has(entry.name.slice(dot).toLowerCase())) usage.images += 1
    }
  }
  return usage
}

export function projectUsage(projectId: string): UserUsage {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(projectId)) return { images: 0, bytes: 0 }
  return usageInDir(join(paths.root(), 'projects', projectId, 'assets'))
}

export function toAdminGuideRecord(record: GuideRecord): AdminGuideRecord {
  return {
    recordId: record.id,
    title: record.title,
    description: record.description,
    enabled: record.enabled,
    imagePath: record.imagePath,
    imageName: record.imageName,
    imageWidth: record.imageWidth,
    imageHeight: record.imageHeight,
    imageSize: record.imageSize,
    imageUpdatedAt: record.imageUpdatedAt === null ? null : new Date(record.imageUpdatedAt).toISOString(),
  }
}

function smtpSetupHint(smtp: Pick<SmtpSettings, 'host' | 'user' | 'pass'>): string | null {
  const missing = missingSmtpKeys(smtp)
  return missing.length ? `尚未完成发件配置：请在管理页「系统配置」填写 ${missing.join('、')} 后重试` : null
}

export class AccountService {
  private readonly databaseFile: (() => string) | undefined
  private readonly accountDir: (() => string) | undefined
  private readonly machine: () => string
  private readonly now: () => number
  private readonly codes: VerificationCodeStore
  private readonly sendMail: (config: SmtpSettings, input: { to: string; code: string; ttlMinutes: number }) => Promise<void>
  private readonly seedGuideImage: (() => string | null) | undefined

  constructor(deps: AccountServiceDeps = {}) {
    this.databaseFile = deps.databaseFile
    this.accountDir = deps.accountDir
    this.machine = deps.machine ?? (() => computeMachineCode())
    this.now = deps.now ?? (() => Date.now())
    this.codes = new VerificationCodeStore({ ...deps.codes, now: deps.codes?.now ?? this.now })
    this.seedGuideImage = deps.seedGuideImage
    this.sendMail = deps.sendMail ?? (async (config, input) => sendVerificationMail(config, input))
  }

  /** Open the database for one operation; init is idempotent so this is safe on every call. */
  private withDb<T>(run: (db: AccountDatabase) => T): T {
    const db = openAccountDb({
      file: this.databaseFile?.(),
      accountDir: this.accountDir?.(),
      now: this.now,
      seedGuideImage: this.seedGuideImage ? this.seedGuideImage() : undefined,
    })
    try {
      return run(db)
    } finally {
      db.close()
    }
  }

  private clearSession(db: AccountDatabase): void {
    for (const key of Object.values(SESSION_KEYS)) db.deleteMeta(key)
  }

  private localSession(machine: string, projectId: string | null, configError: string | null): AuthSession {
    return {
      authenticated: true,
      email: null,
      isAdmin: true,
      owner: true,
      projectId,
      machineCode: machine,
      configError,
    }
  }

  private sessionFor(db: AccountDatabase, email: string, machine: string, projectId: string): AuthSession {
    const config = parseRuntimeConfig(db.listConfig())
    const owner = db.isOwner()
    const isAdmin = config.adminEmails.includes(normalizeEmail(email))
    return { authenticated: true, email, isAdmin, owner, projectId, machineCode: machine, configError: null }
  }

  /** Current login state: validates the stored session (email + machine code) against the local user table. */
  async status(): Promise<AuthSession> {
    return this.withDb((db) => {
      const owner = db.isOwner()
      const machine = this.machine()
      const config = parseRuntimeConfig(db.listConfig())
      const configError = smtpSetupHint(config.smtp)
      if (owner && db.meta(SESSION_KEYS.local) === '1') {
        return this.localSession(machine, db.meta(SESSION_KEYS.projectId) || null, configError)
      }
      const email = db.meta(SESSION_KEYS.email)
      const sessionMachine = db.meta(SESSION_KEYS.machine)
      const sessionProject = db.meta(SESSION_KEYS.projectId) ?? ''
      if (!email || sessionMachine !== machine) return { ...emptyAuthSession(machine, owner), configError }
      const user = db.findUser(email)
      if (!user || user.status !== 'active' || (user.machineCode && user.machineCode !== machine)) {
        this.clearSession(db)
        return { ...emptyAuthSession(machine, owner), configError }
      }
      const projectId = user.projectId || sessionProject || userProjectId(email)
      db.setMeta(SESSION_KEYS.email, email)
      db.setMeta(SESSION_KEYS.machine, machine)
      db.setMeta(SESSION_KEYS.projectId, projectId)
      return { ...this.sessionFor(db, email, machine, projectId), configError }
    })
  }

  /** Latest enabled guide record for the public login screen. */
  async latestGuide(): Promise<AdminGuideRecord | null> {
    return this.withDb((db) => {
      const latest = db
        .listGuide()
        .filter((record) => record.enabled)
        .at(-1)
      return latest ? toAdminGuideRecord(latest) : null
    })
  }

  /** The whitelist gate shared by code request and code login; no mail is sent when it refuses. */
  private assertAllowed(db: AccountDatabase, email: string): void {
    const access = decideAllowedAccess(db.listAllowedUsers(), email)
    if (access === 'not_allowed' || access === 'disabled') throw codedError('E_ACCOUNT_NOT_ALLOWED', allowedRejectionMessage(access))
  }

  async startLogin(input: { email: string }): Promise<AuthStartResult> {
    const email = normalizeEmail(input.email)
    if (!isValidEmail(email)) throw codedError('E_ACCOUNT_INPUT', '请输入有效的邮箱地址')
    const prepared = this.withDb((db) => {
      // The whitelist refuses before SMTP config and before any mail is issued,
      // so an unapproved address gets 该邮箱未获授权 even when mail is not set up.
      this.assertAllowed(db, email)
      const config = parseRuntimeConfig(db.listConfig())
      const smtp = requireSmtpConfig(config)
      const user = db.findUser(email)
      if (user?.status === 'disabled') throw codedError('E_ACCOUNT_DISABLED', '该邮箱已被禁用，请联系管理员')
      const issued = this.codes.issue(email, { length: config.code.length, ttlMinutes: config.code.ttlMinutes })
      return { smtp, issued, ttlMinutes: config.code.ttlMinutes, codeLength: config.code.length }
    })
    try {
      await this.sendMail(prepared.smtp, { to: email, code: prepared.issued.code, ttlMinutes: prepared.ttlMinutes })
    } catch (error) {
      this.codes.clear(email)
      throw codedError('E_SMTP', `验证码邮件发送失败：${error instanceof Error ? error.message : String(error)}`)
    }
    this.withDb((db) => {
      db.ensureUser(email, this.now())
    })
    return {
      email,
      expiresAt: new Date(prepared.issued.expiresAt).toISOString(),
      codeLength: prepared.codeLength,
      ttlMinutes: prepared.ttlMinutes,
      cooldownSeconds: prepared.issued.cooldownSeconds,
    }
  }

  async verifyLogin(input: AuthVerifyInput): Promise<AuthSession> {
    const email = normalizeEmail(input.email)
    const checked = this.codes.verify(email, input.code)
    if (!checked.ok) throw codedError('E_CODE', CODE_MESSAGES[checked.reason] ?? '验证码不正确')
    return this.withDb((db) => {
      const machine = this.machine()
      // Re-check on login: the list may have changed after the code was sent.
      this.assertAllowed(db, email)
      const user = db.ensureUser(email, this.now())
      if (user.status === 'disabled') throw codedError('E_ACCOUNT_DISABLED', '该邮箱已被禁用，请联系管理员')
      const ensured = ensureUserProject(email, user.projectId || undefined)
      const now = this.now()
      db.updateUser(email, {
        status: 'active',
        projectId: ensured.projectId,
        machineCode: machine,
        activatedAt: user.activatedAt ?? now,
        lastLogin: now,
      })
      db.setMeta(SESSION_KEYS.email, email)
      db.setMeta(SESSION_KEYS.machine, machine)
      db.setMeta(SESSION_KEYS.projectId, ensured.projectId)
      db.deleteMeta(SESSION_KEYS.local)
      return this.sessionFor(db, email, machine, ensured.projectId)
    })
  }

  async logout(): Promise<boolean> {
    this.withDb((db) => this.clearSession(db))
    return true
  }

  /** Let the local owner enter the app without signing in; no mail configuration needed. */
  async useLocalOwner(): Promise<AuthSession> {
    return this.withDb((db) => {
      if (!db.isOwner()) throw codedError('E_FORBIDDEN', '仅本机主人可以使用本机模式')
      const machine = this.machine()
      const config = parseRuntimeConfig(db.listConfig())
      const ensured = ensureOwnerProject(db.meta(SESSION_KEYS.projectId) || undefined)
      this.clearSession(db)
      db.setMeta(SESSION_KEYS.local, '1')
      db.setMeta(SESSION_KEYS.projectId, ensured.projectId)
      return this.localSession(machine, ensured.projectId, smtpSetupHint(config.smtp))
    })
  }

  /**
   * Admin access: local no-login session, unauthenticated owner-machine entry,
   * or a signed-in email in admin.emails. A signed-in ordinary email on the
   * owner machine is not admin.
   */
  private assertAdmin(db: AccountDatabase): void {
    if (db.meta(SESSION_KEYS.local) === '1') return
    const email = db.meta(SESSION_KEYS.email)
    const sessionMachine = db.meta(SESSION_KEYS.machine)
    if (!email) {
      if (db.isOwner()) return
      throw codedError('E_FORBIDDEN', '请先以管理员邮箱登录')
    }
    if (sessionMachine !== this.machine()) throw codedError('E_FORBIDDEN', '请先以管理员邮箱登录')
    const config = parseRuntimeConfig(db.listConfig())
    if (!config.adminEmails.includes(normalizeEmail(email))) throw codedError('E_FORBIDDEN', '当前账号不是管理员')
  }

  async adminListUsers(): Promise<AdminUserRow[]> {
    return this.withDb((db) => {
      this.assertAdmin(db)
      return db.listUsers().map((user) => this.toAdminRow(user))
    })
  }

  private toAdminRow(user: UserRecord): AdminUserRow {
    const usage = user.projectId ? projectUsage(user.projectId) : { images: 0, bytes: 0 }
    return {
      recordId: user.email,
      email: user.email,
      status: user.status,
      statusLabel: ACCOUNT_STATUS_LABEL[user.status],
      projectId: user.projectId,
      machineCode: user.machineCode,
      activatedAt: user.activatedAt === null ? null : new Date(user.activatedAt).toISOString(),
      lastLogin: user.lastLogin === null ? null : new Date(user.lastLogin).toISOString(),
      usage,
    }
  }

  private toAllowedRow(entry: AllowedUserRecord, loggedIn: Set<string>): AdminAllowedRow {
    return {
      recordId: entry.email,
      email: entry.email,
      note: entry.note,
      enabled: entry.enabled,
      statusLabel: entry.enabled ? '已授权' : '已停用',
      loggedIn: loggedIn.has(entry.email),
      createdAt: new Date(entry.createdAt).toISOString(),
      updatedAt: new Date(entry.updatedAt).toISOString(),
    }
  }

  private allowedRows(db: AccountDatabase): AdminAllowedRow[] {
    const loggedIn = new Set(
      db
        .listUsers()
        .filter((user) => user.lastLogin !== null)
        .map((user) => user.email),
    )
    return db.listAllowedUsers().map((entry) => this.toAllowedRow(entry, loggedIn))
  }

  async adminListAllowed(): Promise<AdminAllowedRow[]> {
    return this.withDb((db) => {
      this.assertAdmin(db)
      return this.allowedRows(db)
    })
  }

  async adminAddAllowed(input: AdminAllowedAddInput): Promise<AdminAllowedRow[]> {
    return this.withDb((db) => {
      this.assertAdmin(db)
      const { valid, invalid } = parseEmailList(input.text)
      if (invalid.length) throw codedError('E_ACCOUNT_INPUT', `邮箱格式不正确：${invalid.join('、')}`)
      if (!valid.length) throw codedError('E_ACCOUNT_INPUT', '请输入至少一个邮箱地址')
      const note = input.note?.trim() || undefined
      for (const email of valid) db.saveAllowedUser(email, { note, enabled: input.enabled }, this.now())
      return this.allowedRows(db)
    })
  }

  async adminUpdateAllowed(input: AdminAllowedUpdateInput): Promise<AdminAllowedRow[]> {
    return this.withDb((db) => {
      this.assertAdmin(db)
      const email = normalizeEmail(input.email)
      if (!db.findAllowedUser(email)) throw codedError('E_ACCOUNT_NOT_FOUND', '授权邮箱不存在')
      db.saveAllowedUser(email, { note: input.note, enabled: input.enabled }, this.now())
      return this.allowedRows(db)
    })
  }

  async adminDeleteAllowed(input: AdminAllowedDeleteInput): Promise<AdminAllowedRow[]> {
    return this.withDb((db) => {
      this.assertAdmin(db)
      if (!db.deleteAllowedUser(input.email)) throw codedError('E_ACCOUNT_NOT_FOUND', '授权邮箱不存在')
      return this.allowedRows(db)
    })
  }

  async adminSetUserStatus(input: AdminUserStatusInput): Promise<AdminUserRow> {
    return this.withDb((db) => {
      this.assertAdmin(db)
      const email = normalizeEmail(input.email)
      const user = db.findUser(email)
      if (!user) throw codedError('E_ACCOUNT_NOT_FOUND', '用户不存在')
      if (input.status === 'disabled' && db.meta(SESSION_KEYS.email) === email) {
        throw codedError('E_FORBIDDEN', '不能停用当前登录的账号')
      }
      db.updateUser(email, { status: input.status })
      return this.toAdminRow(db.findUser(email)!)
    })
  }

  async adminGetConfig(): Promise<AdminConfigEntry[]> {
    return this.withDb((db) => {
      this.assertAdmin(db)
      return maskConfigEntries(db.listConfig())
    })
  }

  async adminSaveConfig(input: AdminConfigSaveInput): Promise<AdminConfigEntry[]> {
    return this.withDb((db) => {
      this.assertAdmin(db)
      if (isSensitiveConfigKey(input.key) && input.value === '') return maskConfigEntries(db.listConfig())
      db.saveConfig(input.key, input.value)
      return maskConfigEntries(db.listConfig())
    })
  }

  async adminListGuide(): Promise<AdminGuideRecord[]> {
    return this.withDb((db) => {
      this.assertAdmin(db)
      return db.listGuide().map(toAdminGuideRecord)
    })
  }

  async adminSaveGuide(input: AdminGuideSaveInput): Promise<AdminGuideRecord> {
    return this.withDb((db) => {
      this.assertAdmin(db)
      return toAdminGuideRecord(
        db.saveGuide({ id: input.recordId, title: input.title, description: input.description, enabled: input.enabled }),
      )
    })
  }

  async adminUploadGuide(input: AdminGuideUploadInput): Promise<AdminGuideRecord> {
    return this.withDb((db) => {
      this.assertAdmin(db)
      if (!db.getGuide(input.recordId)) throw codedError('E_GUIDE_IMAGE', '引导内容记录不存在')
      const image = copyGuideImage(db.guideDir, input.path, this.now())
      return toAdminGuideRecord(db.setGuideImage(input.recordId, image))
    })
  }
}

export const accountService = new AccountService()
