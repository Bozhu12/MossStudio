export const WEB_TOKEN_KEY = 'mossstudio.web.token'

type EntryWindow = Pick<Window, 'location' | 'history' | 'localStorage' | 'sessionStorage'>

/**
 * Reads the access code on load and removes every copy from the address bar and the
 * current history entry: the new link carries it in the fragment (#token=...), an older
 * link may carry it in the query (?token=...). Other query parameters stay; the fragment
 * becomes #/studio. The code itself stays only in this tab's sessionStorage.
 */
export function readEntryToken(win: EntryWindow = window): string {
  const url = new URL(win.location.href)
  win.localStorage.removeItem(WEB_TOKEN_KEY)
  let token = ''
  let dirty = false
  if (url.searchParams.has('token')) {
    token = url.searchParams.get('token') ?? ''
    url.searchParams.delete('token')
    dirty = true
  }
  if (url.hash.startsWith('#token=')) {
    const fromFragment = new URLSearchParams(url.hash.slice(1)).get('token') ?? ''
    if (fromFragment) token = fromFragment
    url.hash = '#/studio'
    dirty = true
  }
  if (dirty) {
    // A legacy query link lands on the Studio page too, never on an empty hash.
    if (!url.hash) url.hash = '#/studio'
    const query = url.searchParams.toString()
    win.history.replaceState(null, '', url.pathname + (query ? `?${query}` : '') + url.hash)
  }
  if (token) win.sessionStorage.setItem(WEB_TOKEN_KEY, token)
  return token || win.sessionStorage.getItem(WEB_TOKEN_KEY) || ''
}
