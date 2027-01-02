import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readEntryToken, WEB_TOKEN_KEY } from '@renderer/web/entryToken'

function visit(url: string): void {
  window.history.replaceState({}, '', url)
}

describe('web entry access code', () => {
  beforeEach(() => {
    window.localStorage.clear()
    window.sessionStorage.clear()
    window.history.replaceState({}, '', '/')
  })

  it('removes a legacy query token from the address bar and the current history entry', () => {
    visit('/?token=secret123&keep=1')
    const spy = vi.spyOn(window.history, 'replaceState')
    expect(readEntryToken(window)).toBe('secret123')
    expect(window.sessionStorage.getItem(WEB_TOKEN_KEY)).toBe('secret123')
    expect(window.location.search).toBe('?keep=1')
    expect(window.location.hash).toBe('#/studio')
    expect(window.location.href).not.toContain('secret123')
    expect(spy).toHaveBeenCalledTimes(1)
    expect(String(spy.mock.calls[0]?.[2])).not.toContain('secret123')
    expect(window.history.state).toBeNull()
  })

  it('replaces a fragment token with #/studio and clears any old query token', () => {
    visit('/?token=oldquery#/studio')
    expect(readEntryToken(window)).toBe('oldquery')
    expect(window.location.href).not.toContain('oldquery')
    window.sessionStorage.clear()
    visit('/#token=frag456')
    const spy = vi.spyOn(window.history, 'replaceState')
    expect(window.sessionStorage.getItem(WEB_TOKEN_KEY)).toBeNull()
    expect(readEntryToken(window)).toBe('frag456')
    expect(window.location.hash).toBe('#/studio')
    expect(window.location.href).not.toContain('frag456')
    expect(String(spy.mock.calls.at(-1)?.[2])).not.toContain('frag456')
  })

  it('keeps the route after a fragment token boundary and falls back to #/studio for a bare token', () => {
    visit('/#token=x#/models')
    const spy = vi.spyOn(window.history, 'replaceState')
    expect(readEntryToken(window)).toBe('x')
    expect(window.location.hash).toBe('#/models')
    expect(String(spy.mock.calls.at(-1)?.[2])).toMatch(/#\/models$/)
    expect(window.location.href).not.toContain('x#/')

    window.sessionStorage.clear()
    visit('/#token=y#/studio')
    expect(readEntryToken(window)).toBe('y')
    expect(window.location.hash).toBe('#/studio')

    window.sessionStorage.clear()
    visit('/#token=z%23%2Fmodels')
    expect(readEntryToken(window)).toBe('z#/models')
    expect(window.location.hash).toBe('#/studio')
  })
})
