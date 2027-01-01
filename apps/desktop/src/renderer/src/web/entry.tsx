import '../styles.css'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, Input } from '../components/ui'
import { installWebBridge } from './bridge'

const TOKEN_KEY = 'mossstudio.web.token'

function readToken(): string {
  const url = new URL(window.location.href)
  localStorage.removeItem(TOKEN_KEY)
  const fragment = url.hash.startsWith('#token=') ? url.hash.slice(1) : ''
  const fromFragment = fragment ? new URLSearchParams(fragment).get('token') : null
  if (fromFragment) {
    sessionStorage.setItem(TOKEN_KEY, fromFragment)
    window.history.replaceState({}, '', url.pathname + url.search + '#/studio')
    return fromFragment
  }
  return sessionStorage.getItem(TOKEN_KEY) ?? ''
}

function Connect({ onSubmit }: { onSubmit: (token: string) => void }): React.JSX.Element {
  const [draft, setDraft] = useState('')
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 bg-surface px-4 text-ink">
      <div>
        <h1 className="text-title font-semibold">连接到电脑</h1>
        <p className="mt-2 text-ui text-ink-2">请输入电脑端「设置 › 功能 › 局域网访问」里显示的访问码。</p>
      </div>
      <Input
        value={draft}
        onChange={(event) => setDraft(event.target.value.trim())}
        placeholder="访问码"
        aria-label="访问码"
        className="h-11"
      />
      <Button tone="primary" size="lg" block disabled={!draft} onClick={() => onSubmit(draft)}>
        连接
      </Button>
    </main>
  )
}

document.documentElement.dataset.theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
const root = createRoot(document.getElementById('root')!)

function boot(): void {
  const token = readToken()
  if (!token) {
    root.render(
      <Connect
        onSubmit={(next) => {
          sessionStorage.setItem(TOKEN_KEY, next)
          window.location.reload()
        }}
      />,
    )
    return
  }
  installWebBridge({
    token,
    origin: window.location.origin,
    onUnauthorized: () => {
      sessionStorage.removeItem(TOKEN_KEY)
      window.location.reload()
    },
  })
  const keepOutOfWizard = (): void => {
    if (window.location.hash.startsWith('#/setup')) window.history.replaceState(null, '', '#/studio')
  }
  keepOutOfWizard()
  window.addEventListener('hashchange', keepOutOfWizard)
  void import('../App').then(({ App }) => root.render(<App />))
}

boot()
