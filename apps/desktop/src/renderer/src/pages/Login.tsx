import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Ipc } from '@shared/channels'
import type { AdminGuideRecord, AuthSession, AuthStartResult } from '@shared/account'
import { call } from '../lib/api'
import { cloverUrl } from '../lib/clover'
import { useApp } from '../store'
import { Button, Field, Input, PageHeader } from '../components/ui'
import { Notice } from '../components/common/Notice'

/**
 * 邮箱验证码登录: the first screen when there is no local session. Sending the
 * code and verifying it both happen in the main process; this page only shows
 * what happened and what to fix.
 */
export function LoginPage(): React.JSX.Element {
  const auth = useApp((state) => state.auth)
  const setAuth = useApp((state) => state.setAuth)
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [stage, setStage] = useState<'email' | 'code'>('email')
  const [sent, setSent] = useState<AuthStartResult | null>(null)
  const [busy, setBusy] = useState<'send' | 'verify' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [cooldown, setCooldown] = useState(0)
  const [enteringLocal, setEnteringLocal] = useState(false)
  const [guide, setGuide] = useState<AdminGuideRecord | null>(null)

  useEffect(() => {
    let cancelled = false
    void call<AdminGuideRecord | null>(Ipc.authGuide)
      .then((record) => {
        if (!cancelled) setGuide(record)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (cooldown <= 0) return
    const timer = setInterval(() => setCooldown((value) => Math.max(0, value - 1)), 1000)
    return () => clearInterval(timer)
  }, [cooldown])

  async function send(nextEmail: string): Promise<void> {
    setBusy('send')
    setError(null)
    try {
      const result = await call<AuthStartResult>(Ipc.authStart, { email: nextEmail })
      setSent(result)
      setStage('code')
      setCode('')
      setCooldown(result.cooldownSeconds)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(null)
    }
  }

  async function enterLocal(): Promise<void> {
    setEnteringLocal(true)
    setError(null)
    try {
      const session = await call<AuthSession>(Ipc.authUseLocal)
      setAuth(session)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setEnteringLocal(false)
    }
  }

  async function submitEmail(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!email.trim()) {
      setError('请输入邮箱')
      return
    }
    await send(email)
  }

  async function submitCode(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!code.trim()) {
      setError('请输入验证码')
      return
    }
    setBusy('verify')
    setError(null)
    try {
      const session = await call<AuthSession>(Ipc.authVerify, { email: sent?.email ?? email, code })
      setAuth(session)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="flex h-full flex-col bg-frame text-ink">
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-8">
        <div className="flex w-full max-w-[440px] flex-col gap-6 rounded-2xl bg-panel p-8">
          <PageHeader title="登录 MossStudio" description="输入邮箱，我们会发送一封验证码邮件；首次登录会自动为你创建一个专属项目。" />
          {guide ? (
            <div data-login-guide className="flex flex-col gap-3 rounded-lg bg-well p-3">
              <div data-login-guide-title className="text-section font-semibold text-ink">
                {guide.title || '新手指引'}
              </div>
              {guide.imagePath ? (
                <img
                  data-login-guide-image
                  src={cloverUrl(guide.imagePath, guide.imageUpdatedAt ? Date.parse(guide.imageUpdatedAt) : undefined)}
                  alt={guide.title || '引导图'}
                  className="max-h-48 w-full rounded-md object-contain"
                />
              ) : null}
              {guide.description ? (
                <p data-login-guide-description className="whitespace-pre-wrap text-caption text-ink-2">
                  {guide.description}
                </p>
              ) : null}
            </div>
          ) : null}
          {auth?.configError ? (
            auth.isAdmin ? (
              <Notice
                tone="warn"
                action={
                  <Button size="xs" tone="secondary" onClick={() => navigate('/admin?tab=config')}>
                    去配置
                  </Button>
                }
              >
                {auth.configError}
              </Notice>
            ) : (
              <Notice tone="warn">登录暂不可用，请联系管理员</Notice>
            )
          ) : null}
          {error ? <Notice tone="danger">{error}</Notice> : null}

          {stage === 'email' ? (
            <form className="flex flex-col gap-4" onSubmit={(event) => void submitEmail(event)}>
              <Field label="邮箱" hint="用于接收登录验证码">
                <Input
                  type="email"
                  autoFocus
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="name@example.com"
                  autoComplete="email"
                  disabled={busy !== null}
                />
              </Field>
              <Button type="submit" tone="primary" size="lg" block disabled={busy !== null || !email.trim()}>
                {busy === 'send' ? '正在发送…' : '发送验证码'}
              </Button>
            </form>
          ) : (
            <form className="flex flex-col gap-4" onSubmit={(event) => void submitCode(event)}>
              {sent ? (
                <Notice
                  tone="info"
                  action={
                    <Button size="xs" tone="secondary" disabled={busy !== null || cooldown > 0} onClick={() => void send(sent.email)}>
                      {cooldown > 0 ? `${cooldown} 秒后可重发` : '重新发送'}
                    </Button>
                  }
                >
                  验证码已发送到 {sent.email}，{sent.ttlMinutes} 分钟内有效。
                </Notice>
              ) : null}
              <Field label={`验证码（${sent?.codeLength ?? 6} 位数字）`}>
                <Input
                  autoFocus
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={code}
                  maxLength={sent?.codeLength ?? 6}
                  onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
                  placeholder="请输入邮箱里的验证码"
                  disabled={busy !== null}
                />
              </Field>
              <Button type="submit" tone="primary" size="lg" block disabled={busy !== null || !code.trim()}>
                {busy === 'verify' ? '正在验证…' : '登录'}
              </Button>
              <Button
                tone="ghost"
                block
                disabled={busy !== null}
                onClick={() => {
                  setStage('email')
                  setSent(null)
                  setCode('')
                  setError(null)
                }}
              >
                换一个邮箱
              </Button>
            </form>
          )}
          {auth?.isAdmin && auth.owner ? (
            <div className="flex flex-col gap-3 rounded-lg bg-well p-3">
              <p className="text-caption text-ink-2">本机主人可以不登录直接进入出片；没填发件邮箱时也能先在管理页完成配置。</p>
              <Button tone="secondary" block disabled={enteringLocal} onClick={() => void enterLocal()}>
                {enteringLocal ? '正在进入…' : '本机使用（免登录）'}
              </Button>
              <Button tone="secondary" block onClick={() => navigate('/admin')}>
                本机管理设置
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
