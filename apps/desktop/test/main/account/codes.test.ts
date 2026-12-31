import { describe, expect, it } from 'vitest'
import { generateCode, VerificationCodeStore } from '@main/services/account/codes'

describe('verification codes', () => {
  it('generates digits of the requested length', () => {
    expect(generateCode(6, () => 7)).toBe('777777')
    expect(generateCode(4, () => 0)).toBe('0000')
    expect(generateCode(9, () => 1)).toBe('11111111')
    const code = generateCode(6, () => 3)
    expect(code).toMatch(/^\d{6}$/)
  })

  it('issues a code, accepts it once and then forgets it', () => {
    const now = 1_000_000
    const store = new VerificationCodeStore({ now: () => now, digit: () => 4 })
    const issued = store.issue('User@Example.com', { length: 6, ttlMinutes: 10 })
    expect(issued.code).toBe('444444')
    expect(issued.expiresAt).toBe(now + 10 * 60_000)
    expect(store.verify('user@example.com', '444444')).toEqual({ ok: true })
    expect(store.verify('user@example.com', '444444')).toEqual({ ok: false, reason: 'missing' })
  })

  it('rejects an expired code even within the attempts limit', () => {
    let now = 1_000_000
    const store = new VerificationCodeStore({ now: () => now, digit: () => 5 })
    store.issue('a@example.com', { length: 6, ttlMinutes: 10 })
    now += 10 * 60_000 + 1
    expect(store.verify('a@example.com', '555555')).toEqual({ ok: false, reason: 'expired' })
  })

  it('counts wrong guesses and locks the code after the limit', () => {
    const store = new VerificationCodeStore({ now: () => 1000, digit: () => 8, maxAttempts: 3 })
    store.issue('a@example.com', { length: 6, ttlMinutes: 10 })
    expect(store.verify('a@example.com', '000000')).toEqual({ ok: false, reason: 'invalid' })
    expect(store.verify('a@example.com', '111111')).toEqual({ ok: false, reason: 'invalid' })
    expect(store.verify('a@example.com', '222222')).toEqual({ ok: false, reason: 'too_many_attempts' })
    expect(store.verify('a@example.com', '888888')).toEqual({ ok: false, reason: 'missing' })
  })

  it('enforces the resend cooldown and allows a new code after it', () => {
    let now = 2_000_000
    const store = new VerificationCodeStore({ now: () => now, digit: () => 2, cooldownSeconds: 30 })
    store.issue('a@example.com', { length: 6, ttlMinutes: 10 })
    expect(() => store.issue('a@example.com', { length: 6, ttlMinutes: 10 })).toThrow(/30 秒后再试|秒后再试/)
    now += 30_000
    expect(() => store.issue('a@example.com', { length: 6, ttlMinutes: 10 })).not.toThrow()
  })
})
