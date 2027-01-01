import { describe, expect, it } from 'vitest'
import { allowedRejectionMessage, decideAllowedAccess, parseEmailList } from '@shared/account'

describe('allowlist decisions and email list parsing', () => {
  it('treats an empty allowlist as unrestricted', () => {
    expect(decideAllowedAccess([], 'anyone@example.com')).toBe('open')
  })

  it('allows listed enabled emails, refuses unlisted ones and disabled entries', () => {
    const entries = [
      { email: 'Friend@Example.com', enabled: true },
      { email: 'paused@example.com', enabled: false },
    ]
    expect(decideAllowedAccess(entries, 'friend@example.com')).toBe('allowed')
    expect(decideAllowedAccess(entries, 'other@example.com')).toBe('not_allowed')
    expect(decideAllowedAccess(entries, 'paused@example.com')).toBe('disabled')
    expect(allowedRejectionMessage('not_allowed')).toBe('该邮箱未获授权，请联系管理员')
    expect(allowedRejectionMessage('disabled')).toBe('该邮箱的授权已停用，请联系管理员')
  })

  it('splits pasted emails on newlines, commas, semicolons and whitespace, and reports invalid tokens', () => {
    const parsed = parseEmailList('A@Example.com\n b@example.com, a@example.com；c@example.com、bad-token\nfoo@')
    expect(parsed.valid).toEqual(['a@example.com', 'b@example.com', 'c@example.com'])
    expect(parsed.invalid).toEqual(['bad-token', 'foo@'])
  })
})
