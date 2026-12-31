import { describe, expect, it } from 'vitest'
import {
  CONFIG_KEY,
  CONFIG_SEEDS,
  configMap,
  getConfigText,
  maskConfigEntries,
  missingSmtpKeys,
  parseRuntimeConfig,
  requireSmtpConfig,
  type ConfigRecord,
} from '@main/services/account/config'

function record(key: string, value: string, description = ''): ConfigRecord {
  return { key, value, description, updatedAt: 1000 }
}

describe('local system config', () => {
  it('seeds the expected keys and placeholder values', () => {
    expect(CONFIG_SEEDS.map((seed) => seed.key)).toEqual([
      'smtp.host',
      'smtp.port',
      'smtp.secure',
      'smtp.user',
      'smtp.pass',
      'smtp.from',
      'code.ttlMinutes',
      'code.length',
      'admin.emails',
    ])
    const seeds = new Map(CONFIG_SEEDS.map((seed) => [seed.key, seed.value]))
    expect(seeds.get('smtp.host')).toBe('smtp.qq.com')
    expect(seeds.get('smtp.port')).toBe('465')
    expect(seeds.get('smtp.secure')).toBe('true')
    expect(seeds.get('code.ttlMinutes')).toBe('10')
    expect(seeds.get('code.length')).toBe('6')
    for (const key of ['smtp.user', 'smtp.pass', 'smtp.from', 'admin.emails']) expect(seeds.get(key)).toBe('待填写')
  })

  it('parses runtime config with defaults and admin emails', () => {
    const records = [
      record(CONFIG_KEY.smtpHost, 'smtp.qq.com'),
      record(CONFIG_KEY.smtpPort, '465'),
      record(CONFIG_KEY.smtpSecure, 'true'),
      record(CONFIG_KEY.smtpUser, 'owner@qq.com'),
      record(CONFIG_KEY.smtpPass, 'auth-code'),
      record(CONFIG_KEY.codeTtlMinutes, '15'),
      record(CONFIG_KEY.codeLength, '8'),
      record(CONFIG_KEY.adminEmails, 'Owner@Example.com, friend@example.com'),
    ]
    const config = parseRuntimeConfig(records)
    expect(config.smtp).toEqual({
      host: 'smtp.qq.com',
      port: 465,
      secure: true,
      user: 'owner@qq.com',
      pass: 'auth-code',
      from: 'owner@qq.com',
    })
    expect(config.code).toEqual({ ttlMinutes: 15, length: 8 })
    expect(config.adminEmails).toEqual(['owner@example.com', 'friend@example.com'])
  })

  it('falls back to defaults and treats 待填写 as missing with a readable hint', () => {
    const records = CONFIG_SEEDS.map((seed) => record(seed.key, seed.value, seed.description))
    const config = parseRuntimeConfig(records)
    expect(config.smtp.host).toBe('smtp.qq.com')
    expect(config.smtp.port).toBe(465)
    expect(config.smtp.secure).toBe(true)
    expect(config.smtp.user).toBe('')
    expect(config.smtp.pass).toBe('')
    expect(config.smtp.from).toBe('')
    expect(config.code).toEqual({ ttlMinutes: 10, length: 6 })
    expect(config.adminEmails).toEqual([])
    expect(missingSmtpKeys(config.smtp)).toEqual(['smtp.user', 'smtp.pass'])
    expect(() => requireSmtpConfig(config)).toThrow(/尚未完成发件配置.*管理页「系统配置」.*smtp\.user.*smtp\.pass/)

    expect(parseRuntimeConfig([])).toMatchObject({ smtp: { port: 465, secure: true }, code: { ttlMinutes: 10, length: 6 } })
    expect(getConfigText(records, 'smtp.pass')).toBe('')
  })

  it('masks sensitive config entries and keeps all known keys visible', () => {
    const entries = maskConfigEntries([
      record('smtp.host', 'smtp.qq.com', '主机'),
      record('smtp.pass', 'auth-code-123', '授权码'),
      record('custom.key', 'custom-value'),
    ])
    const byKey = new Map(entries.map((entry) => [entry.key, entry]))
    expect(byKey.get('smtp.host')).toMatchObject({ value: 'smtp.qq.com', sensitive: false, configured: true, description: '主机' })
    expect(byKey.get('smtp.pass')).toMatchObject({ value: '', sensitive: true, configured: true })
    expect(byKey.get('smtp.pass')?.maskedValue).toMatch(/^•+$/)
    expect(byKey.get('smtp.pass')?.maskedValue).not.toContain('auth-code-123')
    expect(byKey.get('smtp.from')).toMatchObject({ configured: false, value: '' })
    expect(byKey.get('custom.key')?.value).toBe('custom-value')
    expect(entries.slice(0, 9).map((entry) => entry.key)).toEqual(CONFIG_SEEDS.map((seed) => seed.key))
  })

  it('marks 待填写 values as unconfigured without showing them as configured secrets', () => {
    const entries = maskConfigEntries([record(CONFIG_KEY.smtpUser, '待填写', '账号'), record(CONFIG_KEY.smtpPass, '待填写', '授权码')])
    const byKey = new Map(entries.map((entry) => [entry.key, entry]))
    expect(byKey.get('smtp.pass')).toMatchObject({
      value: '',
      maskedValue: null,
      configured: false,
      description: '授权码',
      recordId: 'smtp.pass',
    })
    expect(byKey.get('smtp.user')).toMatchObject({ value: '', configured: false })
    expect(configMap([record('a', '1')]).get('a')?.value).toBe('1')
  })
})
