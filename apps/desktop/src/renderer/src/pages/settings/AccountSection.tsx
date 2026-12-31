import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Ipc } from '@shared/channels'
import type { AuthSession } from '@shared/account'
import { call } from '../../lib/api'
import { useApp } from '../../store'
import { Button, Group, Row, Section, useToast } from '../../components/ui'
import { SectionBody } from './fields'

/** 账号: current account, email and the logout entry. */
export function AccountSection(): React.JSX.Element {
  const auth = useApp((state) => state.auth)
  const setAuth = useApp((state) => state.setAuth)
  const toast = useToast()
  const navigate = useNavigate()
  const [leaving, setLeaving] = useState(false)
  const label = auth?.email ?? (auth?.owner ? '本机使用（免登录）' : '未登录')

  async function logout(): Promise<void> {
    setLeaving(true)
    try {
      await call<boolean>(Ipc.authLogout)
      setAuth(await call<AuthSession>(Ipc.authStatus))
      void navigate('/studio')
    } catch (caught) {
      toast.push(caught instanceof Error ? caught.message : String(caught), 'error')
    } finally {
      setLeaving(false)
    }
  }

  return (
    <SectionBody>
      <Section title="账号" description="当前登录的账号。退出后会回到登录页，可以换一个邮箱登录。">
        <Group>
          <Row title="当前账号" description={<span data-account-email>{label}</span>}>
            <Button tone="secondary" data-account-logout disabled={leaving || !auth?.authenticated} onClick={() => void logout()}>
              {leaving ? '正在退出…' : '退出登录'}
            </Button>
          </Row>
        </Group>
      </Section>
    </SectionBody>
  )
}
