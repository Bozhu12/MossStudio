/**
 * Local system configuration: seed defaults, runtime parsing and masked
 * entries for the admin editor. Values live in the local account database;
 * nothing here reads or writes a remote service.
 */
import {
  ACCOUNT_CONFIG_KEYS,
  DEFAULT_CODE_LENGTH,
  DEFAULT_CODE_TTL_MINUTES,
  DEFAULT_SMTP_PORT,
  isPlaceholderConfigValue,
  isSensitiveConfigKey,
  maskSecret,
  parseAdminEmails,
  parseBoolean,
  parsePositiveInt,
  type AdminConfigEntry,
} from '@shared/account'
import { codedError } from '../../lib/codedError'

export interface ConfigRecord {
  key: string
  value: string
  description: string
  updatedAt: number
}

export const CONFIG_KEY = {
  smtpHost: 'smtp.host',
  smtpPort: 'smtp.port',
  smtpSecure: 'smtp.secure',
  smtpUser: 'smtp.user',
  smtpPass: 'smtp.pass',
  smtpFrom: 'smtp.from',
  codeTtlMinutes: 'code.ttlMinutes',
  codeLength: 'code.length',
  adminEmails: 'admin.emails',
} as const

export interface SmtpSettings {
  host: string
  port: number
  secure: boolean
  user: string
  pass: string
  from: string
}

export interface CodeSettings {
  ttlMinutes: number
  length: number
}

export interface RuntimeConfig {
  smtp: SmtpSettings
  code: CodeSettings
  adminEmails: string[]
}

/** Seed rows written when the local database is first created (or misses a key). */
export const CONFIG_SEEDS: ReadonlyArray<{ key: string; value: string; description: string }> = [
  { key: CONFIG_KEY.smtpHost, value: 'smtp.qq.com', description: 'QQ 邮箱 SMTP 服务器地址' },
  { key: CONFIG_KEY.smtpPort, value: '465', description: 'SMTP 端口（SSL）' },
  { key: CONFIG_KEY.smtpSecure, value: 'true', description: '是否启用 SSL/TLS 加密' },
  { key: CONFIG_KEY.smtpUser, value: '待填写', description: '发件邮箱地址（QQ 邮箱，如 xxx@qq.com）' },
  { key: CONFIG_KEY.smtpPass, value: '待填写', description: 'QQ 邮箱 SMTP 授权码（不是 QQ 登录密码）' },
  { key: CONFIG_KEY.smtpFrom, value: '待填写', description: '发件人地址，通常与发件邮箱一致' },
  { key: CONFIG_KEY.codeTtlMinutes, value: String(DEFAULT_CODE_TTL_MINUTES), description: '登录验证码有效期（分钟）' },
  { key: CONFIG_KEY.codeLength, value: String(DEFAULT_CODE_LENGTH), description: '登录验证码位数' },
  { key: CONFIG_KEY.adminEmails, value: '待填写', description: '管理员邮箱列表，多个用逗号分隔' },
]

export function configMap(records: ConfigRecord[]): Map<string, ConfigRecord> {
  const map = new Map<string, ConfigRecord>()
  for (const record of records) map.set(record.key, record)
  return map
}

export function getConfigText(records: ConfigRecord[] | Map<string, ConfigRecord>, key: string): string {
  const record = Array.isArray(records) ? records.find((item) => item.key === key) : records.get(key)
  const value = record?.value.trim() ?? ''
  return isPlaceholderConfigValue(value) ? '' : value
}

export function parseRuntimeConfig(records: ConfigRecord[]): RuntimeConfig {
  const map = configMap(records)
  const smtpUser = getConfigText(map, CONFIG_KEY.smtpUser)
  const smtp: SmtpSettings = {
    host: getConfigText(map, CONFIG_KEY.smtpHost),
    port: parsePositiveInt(getConfigText(map, CONFIG_KEY.smtpPort), DEFAULT_SMTP_PORT, 1, 65535),
    secure: parseBoolean(getConfigText(map, CONFIG_KEY.smtpSecure), true),
    user: smtpUser,
    pass: getConfigText(map, CONFIG_KEY.smtpPass),
    from: getConfigText(map, CONFIG_KEY.smtpFrom) || smtpUser,
  }
  return {
    smtp,
    code: {
      ttlMinutes: parsePositiveInt(getConfigText(map, CONFIG_KEY.codeTtlMinutes), DEFAULT_CODE_TTL_MINUTES, 1, 120),
      length: parsePositiveInt(getConfigText(map, CONFIG_KEY.codeLength), DEFAULT_CODE_LENGTH, 4, 8),
    },
    adminEmails: parseAdminEmails(getConfigText(map, CONFIG_KEY.adminEmails)),
  }
}

/** Names of the SMTP keys still empty or marked 待填写, for a clear message. */
export function missingSmtpKeys(smtp: Pick<SmtpSettings, 'host' | 'user' | 'pass'>): string[] {
  const missing: string[] = []
  if (!smtp.host) missing.push(CONFIG_KEY.smtpHost)
  if (!smtp.user) missing.push(CONFIG_KEY.smtpUser)
  if (!smtp.pass) missing.push(CONFIG_KEY.smtpPass)
  return missing
}

export function requireSmtpConfig(config: RuntimeConfig): SmtpSettings {
  const missing = missingSmtpKeys(config.smtp)
  if (missing.length) {
    throw codedError('E_ACCOUNT_CONFIG', `尚未完成发件配置：请在管理页「系统配置」填写 ${missing.join('、')} 后重试`)
  }
  return config.smtp
}

/** Every known key plus any extra key the database holds, in a stable order; secrets masked. */
export function maskConfigEntries(records: ConfigRecord[]): AdminConfigEntry[] {
  const map = configMap(records)
  const keys: string[] = [...ACCOUNT_CONFIG_KEYS]
  for (const record of records) if (!keys.includes(record.key)) keys.push(record.key)
  return keys.map((key) => {
    const record = map.get(key)
    const sensitivity = isSensitiveConfigKey(key)
    const raw = record?.value ?? ''
    const value = isPlaceholderConfigValue(raw) ? '' : raw
    return {
      key,
      value: sensitivity ? '' : value,
      maskedValue: sensitivity && value ? maskSecret(value) : null,
      sensitive: sensitivity,
      configured: value.length > 0,
      description: record?.description ?? '',
      recordId: record ? key : null,
    }
  })
}
