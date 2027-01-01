/**
 * Email-code login and the admin page: logging in with a code from the
 * (mocked) main process, the local owner opening admin settings without
 * logging in, and the admin tabs for users and system config (secrets masked,
 * blank keeps the stored value).
 */
import { describe, expect, it } from 'vitest'
import type { Page } from 'playwright-core'
import { useApp } from '../support/app'
import type { MockAccountState } from '../../test/mocks/backend/account'

const rail = (page: Page) => page.getByRole('navigation', { name: '主导航' })

describe('account login and admin', () => {
  const app = useApp()

  it('logs in with an email code and keeps the admin page away from non-admins', async () => {
    const page = await app.open({ scenario: 'signedOut', route: '/studio', theme: 'dark', defer: true })
    await page.evaluate(() => {
      window.__mock.state.account.owner = false
      window.__mock.state.account.session = {
        ...window.__mock.state.account.session,
        owner: false,
        isAdmin: false,
        configError: '尚未完成发件配置：请在管理页「系统配置」填写 smtp.user、smtp.pass 后重试',
      }
    })
    await app.start()
    await expect.poll(() => page.getByRole('heading', { name: '登录 MossStudio' }).isVisible()).toBe(true)
    expect(await page.getByRole('button', { name: '本机管理设置' }).count()).toBe(0)
    expect(await page.getByRole('button', { name: '发送验证码' }).isDisabled()).toBe(true)
    expect(await page.getByText('登录暂不可用，请联系管理员').isVisible()).toBe(true)
    expect(await page.getByText(/尚未完成发件配置/).count()).toBe(0)
    expect(await page.getByRole('button', { name: '去配置' }).count()).toBe(0)
    // No onboarding guide card on the login screen: it stays one compact form.
    expect(await page.locator('[data-login-guide]').count()).toBe(0)
    expect(await page.getByText('新手指引').count()).toBe(0)

    await page.getByLabel('邮箱').fill('friend@example.com')
    await page.getByRole('button', { name: '发送验证码' }).click()
    await expect.poll(() => page.getByText(/验证码已发送到 friend@example.com/).isVisible()).toBe(true)
    expect(await app.calls('account:start')).toEqual([{ email: 'friend@example.com' }])

    await page.getByLabel(/验证码（6 位数字）/).fill('000000')
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect.poll(() => page.getByText('验证码不正确，请检查后重试').isVisible()).toBe(true)

    await page.getByLabel(/验证码（6 位数字）/).fill('123456')
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect.poll(() => rail(page).isVisible()).toBe(true)
    const session = await page.evaluate(() => window.__mock.state.account.session)
    expect(session).toMatchObject({ authenticated: true, email: 'friend@example.com', isAdmin: false })
    expect(session.projectId).toMatch(/^user-friend-/)
    expect(await rail(page).getByRole('button', { name: '管理' }).count()).toBe(0)
  })

  it('lets the local owner enter with one click and explains a missing mail configuration', async () => {
    const page = await app.open({ scenario: 'signedOut', route: '/studio', theme: 'light' })
    await expect.poll(() => page.getByRole('heading', { name: '登录 MossStudio' }).isVisible()).toBe(true)
    expect(await page.getByRole('button', { name: '本机使用（免登录）' }).isVisible()).toBe(true)

    await page.evaluate(() => {
      window.__mock.state.account.sendError = '尚未完成发件配置：请在管理页「系统配置」填写 smtp.user、smtp.pass 后重试'
    })
    await page.getByLabel('邮箱').fill('me@example.com')
    await page.getByRole('button', { name: '发送验证码' }).click()
    await expect.poll(() => page.getByText(/尚未完成发件配置/).isVisible()).toBe(true)

    await page.getByRole('button', { name: '本机使用（免登录）' }).click()
    await expect.poll(() => rail(page).isVisible()).toBe(true)
    expect(await rail(page).getByRole('button', { name: '管理' }).isVisible()).toBe(true)
    expect(await page.evaluate(() => window.__mock.state.account.session)).toMatchObject({
      authenticated: true,
      owner: true,
      isAdmin: true,
      projectId: 'owner-local',
    })

    await rail(page).getByRole('button', { name: '账号' }).click()
    await expect.poll(() => page.locator('[data-account-email]').textContent()).toContain('本机使用（免登录）')
    await page.locator('[data-account-logout]').click()
    await expect.poll(() => page.getByRole('heading', { name: '登录 MossStudio' }).isVisible()).toBe(true)
    expect(await page.evaluate(() => window.__mock.state.account.session.authenticated)).toBe(false)
  })

  it('shows missing mail details and a system-config shortcut to admins', async () => {
    const page = await app.open({ scenario: 'signedOut', route: '/studio', theme: 'light', defer: true })
    await page.evaluate(() => {
      window.__mock.state.account.session = {
        ...window.__mock.state.account.session,
        configError: '尚未完成发件配置：请在管理页「系统配置」填写 smtp.user、smtp.pass 后重试',
      }
    })
    await app.start()
    await expect.poll(() => page.getByRole('heading', { name: '登录 MossStudio' }).isVisible()).toBe(true)
    expect(await page.getByText(/尚未完成发件配置/).isVisible()).toBe(true)
    await page.getByRole('button', { name: '去配置' }).click()
    await expect.poll(() => page.getByRole('heading', { name: '管理' }).isVisible()).toBe(true)
    await expect.poll(() => page.getByLabel('smtp.host 的值').isVisible()).toBe(true)
  })

  it('lets the local owner open admin settings without logging in and return to login', async () => {
    const page = await app.open({ scenario: 'signedOut', route: '/studio', theme: 'light' })
    await expect.poll(() => page.getByRole('heading', { name: '登录 MossStudio' }).isVisible()).toBe(true)
    await page.getByRole('button', { name: '本机管理设置' }).click()
    await expect.poll(() => page.getByRole('heading', { name: '管理' }).isVisible()).toBe(true)
    expect(await rail(page).count()).toBe(0)

    await page.getByRole('tab', { name: '系统配置' }).click()
    await page.getByLabel('smtp.user 的值').fill('owner@qq.com')
    await page.getByRole('button', { name: '保存 smtp.user' }).click()
    await expect.poll(() => app.calls('admin:config-save')).toEqual([{ key: 'smtp.user', value: 'owner@qq.com' }])
    expect(
      await page.evaluate(() => (window.__mock.state.account as MockAccountState).config.find((item) => item.key === 'smtp.user')?.value),
    ).toBe('owner@qq.com')

    await page.getByRole('button', { name: '返回登录' }).click()
    await expect.poll(() => page.getByRole('heading', { name: '登录 MossStudio' }).isVisible()).toBe(true)
  })

  it('refuses an unlisted email at the code request and lets listed emails continue', async () => {
    const page = await app.open({ scenario: 'signedOut', route: '/studio', theme: 'light', defer: true })
    await page.evaluate(() => {
      window.__mock.state.account.allowed = [
        {
          recordId: 'ok@example.com',
          email: 'ok@example.com',
          note: '同事',
          enabled: true,
          statusLabel: '已授权',
          loggedIn: false,
          createdAt: '2026-12-31T00:00:00.000Z',
          updatedAt: '2026-12-31T00:00:00.000Z',
        },
      ]
    })
    await app.start()
    await expect.poll(() => page.getByRole('heading', { name: '登录 MossStudio' }).isVisible()).toBe(true)

    await page.getByLabel('邮箱').fill('stranger@example.com')
    await page.getByRole('button', { name: '发送验证码' }).click()
    await expect.poll(() => page.getByText('该邮箱未获授权，请联系管理员').isVisible()).toBe(true)
    expect(await app.calls('account:start')).toEqual([{ email: 'stranger@example.com' }])

    await page.getByLabel('邮箱').fill('ok@example.com')
    await page.getByRole('button', { name: '发送验证码' }).click()
    await expect.poll(() => page.getByText(/验证码已发送到 ok@example.com/).isVisible()).toBe(true)
  })

  it('manages allowed emails and disables or enables users from the admin users tab', async () => {
    const page = await app.open({ scenario: 'ready', route: '/admin', theme: 'light' })
    await expect.poll(() => page.getByRole('heading', { name: '管理' }).isVisible()).toBe(true)

    await expect.poll(() => page.getByText('还没有授权邮箱').isVisible()).toBe(true)
    expect(await page.getByText(/名单为空时不限制登录/).isVisible()).toBe(true)

    await page.getByLabel('授权邮箱').fill('alice@example.com\nalice@example.com, bob@example.com')
    await page.getByLabel('授权备注').fill('团队')
    await page.getByRole('button', { name: '添加授权' }).click()
    await expect.poll(() => page.evaluate(() => (window.__mock.state.account as MockAccountState).allowed.length)).toBe(2)
    expect(await page.evaluate(() => (window.__mock.state.account as MockAccountState).allowed.map((row) => row.email))).toEqual([
      'alice@example.com',
      'bob@example.com',
    ])
    expect(await page.getByText('alice@example.com').isVisible()).toBe(true)
    expect(await page.getByText('bob@example.com').isVisible()).toBe(true)
    await app.screenshot('admin-allowed-light')

    await page.getByRole('textbox', { name: 'alice@example.com 的备注' }).fill('小王')
    await page.getByRole('button', { name: '保存 alice@example.com 的备注' }).click()
    await expect
      .poll(() =>
        page.evaluate(
          () => (window.__mock.state.account as MockAccountState).allowed.find((row) => row.email === 'alice@example.com')?.note,
        ),
      )
      .toBe('小王')

    await page.getByRole('button', { name: '停用授权 alice@example.com' }).click()
    await expect
      .poll(() =>
        page.evaluate(
          () => (window.__mock.state.account as MockAccountState).allowed.find((row) => row.email === 'alice@example.com')?.enabled,
        ),
      )
      .toBe(false)
    expect(await page.getByRole('button', { name: '启用授权 alice@example.com' }).isVisible()).toBe(true)

    await page.getByRole('button', { name: '删除授权 bob@example.com' }).click()
    await page.getByRole('button', { name: '删除', exact: true }).click()
    await expect.poll(() => page.evaluate(() => (window.__mock.state.account as MockAccountState).allowed.length)).toBe(1)
    await expect.poll(() => page.getByRole('button', { name: '删除授权 bob@example.com' }).count()).toBe(0)

    await page.getByRole('button', { name: '停用用户 friend@example.com' }).click()
    await expect
      .poll(() =>
        page.evaluate(
          () => (window.__mock.state.account as MockAccountState).users.find((user) => user.email === 'friend@example.com')?.status,
        ),
      )
      .toBe('disabled')
    expect(await page.getByRole('button', { name: '启用用户 friend@example.com' }).isVisible()).toBe(true)
    await page.getByRole('button', { name: '启用用户 friend@example.com' }).click()
    await expect
      .poll(() =>
        page.evaluate(
          () => (window.__mock.state.account as MockAccountState).users.find((user) => user.email === 'friend@example.com')?.status,
        ),
      )
      .toBe('active')
  })

  it('shows users and edits masked config, with only a collapsed guide restore section', async () => {
    const page = await app.open({ scenario: 'ready', route: '/admin', theme: 'light' })
    await expect.poll(() => page.getByRole('heading', { name: '管理' }).isVisible()).toBe(true)

    // Users: list and usage, no user pictures.
    await expect.poll(() => page.getByText('owner@example.com').isVisible()).toBe(true)
    expect(await page.getByText('friend@example.com').isVisible()).toBe(true)
    expect(await page.getByText(/12 张图/).isVisible()).toBe(true)
    expect(await page.getByText(/待验证/).isVisible()).toBe(true)
    await app.screenshot('admin-users-light')

    // System config: secrets masked, blank keeps the stored value, edits write back.
    await page.getByRole('tab', { name: '系统配置' }).click()
    await expect.poll(() => page.getByLabel('smtp.host 的值').isVisible()).toBe(true)
    expect(await page.getByLabel('smtp.host 的值').inputValue()).toBe('smtp.qq.com')
    const passInput = page.getByLabel('smtp.pass 的值')
    expect(await passInput.getAttribute('type')).toBe('password')
    expect(await passInput.inputValue()).toBe('')
    expect(await passInput.getAttribute('placeholder')).toContain('已配置')
    expect(await page.getByRole('button', { name: '保存 smtp.pass' }).isDisabled()).toBe(false)
    await page.getByRole('button', { name: '保存 smtp.pass' }).click()
    await expect.poll(() => page.getByText(/留空，保持原值/).isVisible()).toBe(true)
    expect(
      await page.evaluate(
        () => (window.__mock.state.account as MockAccountState).config.find((item) => item.key === 'smtp.pass')?.configured,
      ),
    ).toBe(true)

    await page.getByLabel('smtp.from 的值').fill('new-from@qq.com')
    await page.getByRole('button', { name: '保存 smtp.from' }).click()
    await expect.poll(() => app.calls('admin:config-save')).toEqual([{ key: 'smtp.from', value: 'new-from@qq.com' }])
    expect(
      await page.evaluate(() => (window.__mock.state.account as MockAccountState).config.find((item) => item.key === 'smtp.from')?.value),
    ).toBe('new-from@qq.com')

    await passInput.fill('new-auth-code')
    await page.getByRole('button', { name: '保存 smtp.pass' }).click()
    await expect
      .poll(() =>
        page.evaluate(
          () => (window.__mock.state.account as MockAccountState).config.find((item) => item.key === 'smtp.pass')?.configured === true,
        ),
      )
      .toBe(true)
    expect(await passInput.inputValue()).toBe('')
    await app.screenshot('admin-config-light')

    // No guide tab and no editor until the default-collapsed restore section is opened.
    expect(await page.getByRole('tab', { name: '引导内容' }).count()).toBe(0)
    expect(await page.getByLabel('标题').count()).toBe(0)
    expect(await page.getByRole('button', { name: '展开引导内容' }).isVisible()).toBe(true)
    await page.getByRole('button', { name: '展开引导内容' }).click()
    await expect.poll(() => page.getByLabel('标题').inputValue()).toBe('登录与首次出片引导')
    expect(await page.getByRole('switch', { name: '启用引导内容' }).getAttribute('aria-checked')).toBe('false')

    // The hidden restore section still edits, creates and uploads guide pictures.
    await page.getByLabel('标题').fill('新引导标题')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => app.calls('admin:guide-save').then((calls) => calls.length)).toBe(1)
    expect(await page.evaluate(() => (window.__mock.state.account as MockAccountState).guide[0]?.title)).toBe('新引导标题')

    await page.getByRole('button', { name: '新建一条' }).click()
    await page.getByLabel('标题').fill('第二条引导')
    await page.getByLabel('说明').fill('照着做就行')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => page.evaluate(() => (window.__mock.state.account as MockAccountState).guide.length)).toBe(2)
    expect(await page.evaluate(() => (window.__mock.state.account as MockAccountState).guide[1]?.title)).toBe('第二条引导')

    await page.evaluate(() => {
      window.__mock.handle('dialog:pick', () => '/fixtures/guide.png')
    })
    await page.getByRole('button', { name: '上传引导图' }).click()
    await expect.poll(() => app.calls('admin:guide-upload').then((calls) => calls.length)).toBe(1)
    expect(await page.evaluate(() => (window.__mock.state.account as MockAccountState).guide[1]?.imagePath)).toBeTruthy()
    await expect.poll(() => page.getByText('已有引导图，重新上传会替换').isVisible()).toBe(true)
    await expect.poll(() => page.getByAltText('引导图预览').isVisible()).toBe(true)

    await app.screenshot('admin-guide-restore-light')
    await page.getByRole('button', { name: '收起引导内容' }).click()
    expect(await page.getByLabel('标题').count()).toBe(0)

    // The rail opens the admin page too.
    await rail(page).getByRole('button', { name: '管理' }).click()
    await expect.poll(() => page.getByRole('heading', { name: '管理' }).isVisible()).toBe(true)
  })
  it('keeps the login page free of the guide by default and restores it from the hidden admin section', async () => {
    const page = await app.open({ scenario: 'signedOut', route: '/studio', theme: 'light' })
    await expect.poll(() => page.getByRole('heading', { name: '登录 MossStudio' }).isVisible()).toBe(true)
    expect(await page.locator('[data-login-guide]').count()).toBe(0)

    await page.getByRole('button', { name: '本机管理设置' }).click()
    await expect.poll(() => page.getByRole('heading', { name: '管理' }).isVisible()).toBe(true)
    await page.getByRole('tab', { name: '系统配置' }).click()
    await expect.poll(() => page.getByText('引导内容（已停用）').isVisible()).toBe(true)
    expect(await page.getByLabel('标题').count()).toBe(0)
    await page.getByRole('button', { name: '展开引导内容' }).click()
    await expect.poll(() => page.getByLabel('标题').inputValue()).toBe('登录与首次出片引导')
    const toggle = page.getByRole('switch', { name: '启用引导内容' })
    expect(await toggle.getAttribute('aria-checked')).toBe('false')
    await toggle.click()
    expect(await toggle.getAttribute('aria-checked')).toBe('true')
    await page.getByLabel('标题').fill('恢复的引导')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => page.evaluate(() => (window.__mock.state.account as MockAccountState).guide[0]?.enabled)).toBe(true)
    await expect.poll(() => page.evaluate(() => (window.__mock.state.account as MockAccountState).guide[0]?.title)).toBe('恢复的引导')
    await expect.poll(() => page.getByText('引导内容（已启用 1 条）').isVisible()).toBe(true)

    await page.getByRole('button', { name: '返回登录' }).click()
    await expect.poll(() => page.getByRole('heading', { name: '登录 MossStudio' }).isVisible()).toBe(true)
    await expect.poll(() => page.locator('[data-login-guide-title]').textContent()).toContain('恢复的引导')
  })
  it('opens a fresh install on Login without a guide, then 本机使用（免登录） lands on the Studio without any wizard', async () => {
    const page = await app.open({ scenario: 'firstRun', route: '/studio', theme: 'light', defer: true })
    await page.evaluate(() => {
      // Fresh data root: no account session, default guide disabled, diagnostics consent still unanswered, onboarding pending.
      window.__mock.state.account.session = {
        authenticated: false,
        email: null,
        isAdmin: true,
        owner: true,
        projectId: null,
        machineCode: '',
        configError: null,
      }
      window.__mock.state.settings.diagnosticsConsentAsked = false
    })
    await app.start()
    await expect.poll(() => page.getByRole('heading', { name: '登录 MossStudio' }).isVisible()).toBe(true)
    expect(await page.getByRole('button', { name: '本机使用（免登录）' }).isVisible()).toBe(true)
    expect(await page.locator('[data-login-guide]').count()).toBe(0)
    expect(await page.getByText('新手指引').count()).toBe(0)

    await page.getByRole('button', { name: '本机使用（免登录）' }).click()
    // The desktop's own first-launch diagnostics consent may appear, but never the onboarding guide or wizard.
    await expect.poll(() => page.getByText('帮助我们改进 MossStudio').isVisible(), { timeout: 8_000 }).toBe(true)
    await page.getByRole('button', { name: '全部关闭' }).click()
    await expect.poll(() => rail(page).isVisible(), { timeout: 8_000 }).toBe(true)
    expect(await page.locator('[data-project-switcher]').isVisible()).toBe(true)
    expect(await page.evaluate(() => window.location.hash)).not.toContain('/setup')
    expect(await page.locator('[data-login-guide]').count()).toBe(0)
  })
})
