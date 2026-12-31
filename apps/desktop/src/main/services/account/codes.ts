/**
 * In-memory email verification codes. Codes are single-use, expire after the
 * configured TTL, allow a limited number of wrong guesses and cannot be
 * re-issued faster than the cooldown.
 */
import { randomInt, timingSafeEqual } from 'node:crypto'
import { normalizeEmail } from '@shared/account'
import { codedError } from '../../lib/codedError'

export type CodeCheck = { ok: true } | { ok: false; reason: 'missing' | 'expired' | 'too_many_attempts' | 'invalid' }

interface Entry {
  code: string
  expiresAt: number
  issuedAt: number
  attempts: number
}

export interface CodeStoreOptions {
  now?: () => number
  maxAttempts?: number
  cooldownSeconds?: number
  /** Injectable random digit generator (0..9), for deterministic tests. */
  digit?: () => number
}

export function generateCode(length: number, digit: () => number = () => randomInt(0, 10)): string {
  const size = Math.min(8, Math.max(4, Math.trunc(length)))
  let code = ''
  for (let index = 0; index < size; index += 1) code += String(Math.min(9, Math.max(0, Math.trunc(digit()))))
  return code
}

export class VerificationCodeStore {
  private readonly entries = new Map<string, Entry>()
  private readonly now: () => number
  private readonly maxAttempts: number
  private readonly cooldownSeconds: number
  private readonly digit: () => number

  constructor(options: CodeStoreOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.maxAttempts = options.maxAttempts ?? 5
    this.cooldownSeconds = options.cooldownSeconds ?? 30
    this.digit = options.digit ?? (() => randomInt(0, 10))
  }

  issue(email: string, options: { length: number; ttlMinutes: number }): { code: string; expiresAt: number; cooldownSeconds: number } {
    const key = normalizeEmail(email)
    const now = this.now()
    const previous = this.entries.get(key)
    if (previous && now - previous.issuedAt < this.cooldownSeconds * 1000) {
      const wait = Math.ceil((this.cooldownSeconds * 1000 - (now - previous.issuedAt)) / 1000)
      throw codedError('E_CODE_COOLDOWN', `验证码发送过于频繁，请 ${wait} 秒后再试`)
    }
    const code = generateCode(options.length, this.digit)
    const expiresAt = now + Math.max(1, options.ttlMinutes) * 60_000
    this.entries.set(key, { code, expiresAt, issuedAt: now, attempts: 0 })
    return { code, expiresAt, cooldownSeconds: this.cooldownSeconds }
  }

  verify(email: string, code: string): CodeCheck {
    const key = normalizeEmail(email)
    const entry = this.entries.get(key)
    if (!entry) return { ok: false, reason: 'missing' }
    if (this.now() > entry.expiresAt) {
      this.entries.delete(key)
      return { ok: false, reason: 'expired' }
    }
    if (entry.attempts >= this.maxAttempts) {
      this.entries.delete(key)
      return { ok: false, reason: 'too_many_attempts' }
    }
    const expected = Buffer.from(entry.code, 'utf8')
    const given = Buffer.from(code.trim(), 'utf8')
    const matches = expected.length === given.length && timingSafeEqual(expected, given)
    if (!matches) {
      entry.attempts += 1
      if (entry.attempts >= this.maxAttempts) {
        this.entries.delete(key)
        return { ok: false, reason: 'too_many_attempts' }
      }
      return { ok: false, reason: 'invalid' }
    }
    this.entries.delete(key)
    return { ok: true }
  }

  clear(email: string): void {
    this.entries.delete(normalizeEmail(email))
  }

  clearAll(): void {
    this.entries.clear()
  }
}
