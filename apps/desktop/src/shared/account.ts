/**
 * Account and admin contracts shared by the main process and the renderer.
 *
 * All account data lives in a local SQLite database under the app data root
 * (`<data root>/account/account.db`); there is no remote backend. Secrets
 * stay in the main process; the admin editor receives masked values for
 * sensitive keys.
 */
import { z } from 'zod'

/** Keys stored in the local 系统配置 table. No secrets live in code. */
export const ACCOUNT_CONFIG_KEYS = [
  'smtp.host',
  'smtp.port',
  'smtp.secure',
  'smtp.user',
  'smtp.pass',
  'smtp.from',
  'code.ttlMinutes',
  'code.length',
  'admin.emails',
] as const

export type AccountConfigKey = (typeof ACCOUNT_CONFIG_KEYS)[number]

export const DEFAULT_CODE_LENGTH = 6
export const DEFAULT_CODE_TTL_MINUTES = 10
export const DEFAULT_SMTP_PORT = 465

/** Keys whose value is never shown in full to the renderer or logged. */
const SENSITIVE_PATTERN = /(pass|password|secret|token|authorization)/i

export function isSensitiveConfigKey(key: string): boolean {
  return SENSITIVE_PATTERN.test(key)
}

/** A value the Base editor still shows as 待填写 counts as not configured. */
export function isPlaceholderConfigValue(value: string | null | undefined): boolean {
  if (!value) return true
  const text = value.trim()
  return text === '' || /^(待填写|待填|todo|tbd)$/i.test(text) || /^<.*>$/.test(text)
}

/** Replace a secret with a fixed-width mask; nothing of the value is revealed. */
export function maskSecret(value: string): string {
  if (!value) return ''
  return '•'.repeat(Math.min(12, Math.max(6, value.length)))
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
}

export function parseAdminEmails(raw: string | null | undefined): string[] {
  if (!raw) return []
  return raw
    .split(/[\s,;，；、]+/)
    .map((item) => normalizeEmail(item))
    .filter((item) => item.length > 0 && isValidEmail(item))
}

/** Split a pasted list of emails on newlines, commas, semicolons and whitespace. */
export function parseEmailList(raw: string): { valid: string[]; invalid: string[] } {
  const tokens = raw
    .split(/[\s,;，；、]+/)
    .map((item) => normalizeEmail(item))
    .filter((item) => item.length > 0)
  const valid: string[] = []
  const invalid: string[] = []
  for (const token of tokens) {
    if (!isValidEmail(token)) {
      if (!invalid.includes(token)) invalid.push(token)
    } else if (!valid.includes(token)) {
      valid.push(token)
    }
  }
  return { valid, invalid }
}

export type AllowedAccess = 'open' | 'allowed' | 'not_allowed' | 'disabled'

/**
 * Whitelist rule: an empty list allows every email (current behaviour); a
 * non-empty list allows only emails listed and enabled.
 */
export function decideAllowedAccess(entries: ReadonlyArray<{ email: string; enabled: boolean }>, email: string): AllowedAccess {
  if (entries.length === 0) return 'open'
  const normalized = normalizeEmail(email)
  const entry = entries.find((item) => normalizeEmail(item.email) === normalized)
  if (!entry) return 'not_allowed'
  return entry.enabled ? 'allowed' : 'disabled'
}

export function allowedRejectionMessage(access: Exclude<AllowedAccess, 'open' | 'allowed'>): string {
  return access === 'disabled' ? '该邮箱的授权已停用，请联系管理员' : '该邮箱未获授权，请联系管理员'
}

export function parseBoolean(value: string | null | undefined, fallback: boolean): boolean {
  if (value === null || value === undefined) return fallback
  const text = value.trim().toLowerCase()
  if (['1', 'true', 'yes', 'on'].includes(text)) return true
  if (['0', 'false', 'no', 'off'].includes(text)) return false
  return fallback
}

export function parsePositiveInt(value: string | null | undefined, fallback: number, min: number, max: number): number {
  if (value === null || value === undefined || value.trim() === '') return fallback
  const parsed = Number.parseInt(value.trim(), 10)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

export type AccountStatus = 'pending' | 'active' | 'disabled'

export const ACCOUNT_STATUS_LABEL: Record<AccountStatus, string> = {
  pending: '待验证',
  active: '已激活',
  disabled: '禁用',
}

export interface AuthSession {
  authenticated: boolean
  email: string | null
  isAdmin: boolean
  /** True when this local install is marked as the owner's machine (管理员默认可见). */
  owner: boolean
  projectId: string | null
  machineCode: string
  /** Set when the mail configuration could not be read, so the login page can say what is missing. */
  configError?: string | null
}

export const emptyAuthSession = (machineCode = '', owner = false): AuthSession => ({
  authenticated: false,
  email: null,
  isAdmin: owner,
  owner,
  projectId: null,
  machineCode,
  configError: null,
})

export interface AuthStartInput {
  email: string
}

export interface AuthStartResult {
  email: string
  expiresAt: string
  codeLength: number
  ttlMinutes: number
  cooldownSeconds: number
}

export interface AuthVerifyInput {
  email: string
  code: string
}

export interface UserUsage {
  images: number
  bytes: number
}

export interface AdminUserRow {
  recordId: string
  email: string
  status: AccountStatus
  statusLabel: string
  projectId: string
  machineCode: string
  activatedAt: string | null
  lastLogin: string | null
  usage: UserUsage
}

export interface AdminConfigEntry {
  key: string
  /** Non-sensitive values are sent as stored; sensitive ones are masked or empty. */
  value: string
  /** Masked value when the key is sensitive and configured. */
  maskedValue: string | null
  sensitive: boolean
  configured: boolean
  description: string
  recordId: string | null
}

export interface AdminConfigSaveInput {
  key: string
  value: string
}

export interface AdminAllowedRow {
  recordId: string
  email: string
  note: string
  enabled: boolean
  statusLabel: string
  /** True once this email has completed a code login on this machine. */
  loggedIn: boolean
  createdAt: string
  updatedAt: string
}

export interface AdminAllowedAddInput {
  /** One or more emails separated by newlines, commas, semicolons or whitespace. */
  text: string
  note?: string
  enabled?: boolean
}

export interface AdminAllowedUpdateInput {
  email: string
  note?: string
  enabled?: boolean
}

export interface AdminAllowedDeleteInput {
  email: string
}

export interface AdminUserStatusInput {
  email: string
  status: 'active' | 'disabled'
}

export interface AdminGuideRecord {
  recordId: string
  title: string
  description: string
  enabled: boolean
  imagePath: string | null
  imageName: string | null
  imageWidth: number | null
  imageHeight: number | null
  imageSize: number | null
  imageUpdatedAt: string | null
}

export interface AdminGuideSaveInput {
  recordId: string | null
  title: string
  description: string
  enabled: boolean
}

export interface AdminGuideUploadInput {
  recordId: string
  path: string
}

export const accountSchemas = {
  authStart: z.object({
    email: z.string().trim().min(3, '请输入邮箱').max(254, '邮箱过长'),
  }),
  authVerify: z.object({
    email: z.string().trim().min(3, '请输入邮箱').max(254, '邮箱过长'),
    code: z.string().trim().min(4, '请输入验证码').max(12, '验证码格式不正确').regex(/^\d+$/, '验证码只能是数字'),
  }),
  adminAllowedAdd: z.object({
    text: z.string().trim().min(1, '请输入邮箱').max(8000, '一次最多粘贴 8000 个字符'),
    note: z.string().trim().max(200, '备注过长').optional(),
    enabled: z.boolean().optional(),
  }),
  adminAllowedUpdate: z.object({
    email: z.string().trim().min(3, '请选择邮箱').max(254, '邮箱过长'),
    note: z.string().trim().max(200, '备注过长').optional(),
    enabled: z.boolean().optional(),
  }),
  adminAllowedDelete: z.object({
    email: z.string().trim().min(3, '请选择邮箱').max(254, '邮箱过长'),
  }),
  adminUserStatus: z.object({
    email: z.string().trim().min(3, '请选择账号').max(254, '邮箱过长'),
    status: z.enum(['active', 'disabled']),
  }),
  adminConfigSave: z.object({
    key: z
      .string()
      .trim()
      .min(1, '配置键不能为空')
      .max(64, '配置键过长')
      .regex(/^[A-Za-z][A-Za-z0-9._-]{0,63}$/, '配置键只能包含字母、数字、点、下划线和连字符'),
    value: z.string().max(4096, '配置值过长'),
  }),
  adminGuideSave: z.object({
    recordId: z.string().trim().max(64).nullable(),
    title: z.string().trim().min(1, '请填写标题').max(200, '标题过长'),
    description: z.string().max(4000, '说明过长'),
    enabled: z.boolean(),
  }),
  adminGuideUpload: z.object({
    recordId: z.string().trim().min(1, '请先保存引导内容').max(64),
    path: z.string().trim().min(1, '请选择图片').max(4096),
  }),
}
