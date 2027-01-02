import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest'
import type { Page } from 'playwright-core'
import { Ipc } from '@shared/channels'
import { useApp } from '../support/app'
import { startWebFixture, type WebFixture } from '../support/webServer'

describe('LAN web Studio', () => {
  const app = useApp()
  let fixture: WebFixture | null = null
  let page: Page | null = null

  beforeEach(() => {
    fixture = null
    page = null
  })
  afterEach(async () => {
    await page?.close().catch(() => undefined)
    await fixture?.close()
  })

  async function open(options: { size?: { width: number; height: number }; token?: string; query?: string } = {}) {
    fixture = await startWebFixture(inject('e2eWebDir') as string, { projects: [], token: options.token })
    page = await app.openUrl(fixture.url + (options.query ?? ''), options.size)
    await page.locator('[data-project-switcher]').waitFor({ state: 'visible', timeout: 20_000 })
    await page.locator('[data-studio-generate]').waitFor({ state: 'visible', timeout: 20_000 })
    return { page, fixture }
  }

  it('renders the desktop Studio in the browser, lists the local INT8 model, and completes a generation', async () => {
    const { page: web, fixture: f } = await open()
    expect(await web.locator('nav[aria-label="主导航"]').isVisible()).toBe(true)
    expect(await web.getByRole('button', { name: '创作', exact: true }).isVisible()).toBe(true)
    expect(await web.locator('nav[aria-label="主导航"]').getByRole('button', { name: '管理' }).count()).toBe(0)
    expect(await web.locator('[data-login-guide]').count()).toBe(0)
    expect(await web.getByText('新手指引').count()).toBe(0)
    expect(await web.getByText('帮助我们改进 MossStudio').count()).toBe(0)
    expect(await web.getByRole('dialog').count()).toBe(0)
    await expect.poll(() => web.locator('[data-settings-summary]').innerText()).toContain('MOSS-Image SFT')
    expect(await web.locator('[data-settings-summary]').innerText()).toContain('INT8')
    await web.locator('[data-settings-summary]').click()
    await web.locator('[data-model-picker]').click()
    const items = web.locator('[role="menuitem"]')
    await expect.poll(() => items.count()).toBeGreaterThan(0)
    expect(await items.first().innerText()).toContain('INT8')
    await items.first().click()
    await web.locator('[data-settings-summary]').click()
    const description = web.getByRole('textbox', { name: '描述', exact: true })
    await description.fill('a quiet forest path')
    const generate = web.locator('[data-studio-generate]')
    await expect.poll(() => generate.isDisabled()).toBe(false)
    await generate.click()
    await expect.poll(() => f.engineJobs.length, { timeout: 8_000 }).toBe(1)
    const job = f.engineJobs[0]!
    expect(job).toMatchObject({ prompt: 'a quiet forest path', modelBinding: { bundleId: 'moss-sft-int8' }, mode: 'runner' })
    expect(job).not.toHaveProperty('instanceId')
    expect(job).not.toHaveProperty('workspace')
    expect(f.projects.size).toBe(1)
    const projectId = [...f.projects.keys()][0]!
    expect(job['projectId']).toBe(projectId)
    f.completeJob(String(f.jobs[0]!['id']))
    await expect
      .poll(
        () =>
          web
            .locator('article[data-canvas-card]')
            .getByRole('button', { name: /^第 1 张$/ })
            .count(),
        { timeout: 12_000 },
      )
      .toBeGreaterThan(0)
    await expect.poll(() => web.locator('img[src^="blob:"]').count(), { timeout: 8_000 }).toBeGreaterThan(0)
    expect(await web.locator('img[src*="token="]').count()).toBe(0)
    await expect.poll(() => web.locator('[data-card-status="queued"]').count(), { timeout: 8_000 }).toBe(0)
    expect(await web.locator('[data-card-status="running"]').count()).toBe(0)
    expect(await web.evaluate(() => location.hash)).toBe('#/studio')
    expect(await web.evaluate(() => location.search)).toBe('')
    await app.screenshot('web-desktop-parity', web)
  })

  it('serializes autosave and generate through the bridge without creating a second project', async () => {
    const { page: web, fixture: f } = await open()
    await web.getByRole('textbox', { name: '描述', exact: true }).fill('海边的灯塔')
    f.holdNextSave()
    await expect.poll(() => f.saves.length, { timeout: 8_000 }).toBe(1)
    const generate = web.locator('[data-studio-generate]')
    await expect.poll(() => generate.isDisabled()).toBe(false)
    await generate.click()
    await web.waitForTimeout(400)
    expect(f.saves.length).toBe(1)
    f.releaseSave()
    await expect.poll(() => f.engineJobs.length).toBe(1)
    expect(f.projects.size).toBe(1)
    const projectId = [...f.projects.keys()][0]!
    expect(f.engineJobs[0]!['projectId']).toBe(projectId)
    expect(f.saves.at(-1)!['id']).toBe(projectId)
    f.completeJob(String(f.jobs[0]!['id']))
    await expect
      .poll(
        () =>
          web
            .locator('article[data-canvas-card]')
            .getByRole('button', { name: /^第 1 张$/ })
            .count(),
        { timeout: 12_000 },
      )
      .toBeGreaterThan(0)
  })

  it('returns to the access-code screen when the token expires or is wrong', async () => {
    const { page: web, fixture: f } = await open()
    f.expire()
    await web.getByRole('textbox', { name: '描述', exact: true }).fill('猫')
    await expect.poll(() => web.getByRole('heading', { name: '连接到电脑' }).isVisible(), { timeout: 12_000 }).toBe(true)

    await page?.close().catch(() => undefined)
    await f.close()
    fixture = await startWebFixture(inject('e2eWebDir') as string, { projects: [], token: 'other-token' })
    page = await app.openUrl(fixture.url.replace('other-token', 'wrong-token'))
    await expect.poll(() => page!.getByRole('heading', { name: '连接到电脑' }).isVisible(), { timeout: 12_000 }).toBe(true)
  })

  it('keeps the canvas main area and left settings column on a 1024x768 viewport', async () => {
    const { page: web } = await open({ size: { width: 1024, height: 768 } })
    const main = web.locator('main[aria-label="画布"]')
    const settings = web.locator('aside[aria-label="生成设置"]')
    await expect.poll(() => settings.isVisible()).toBe(true)
    const mainBox = (await main.boundingBox())!
    const settingsBox = (await settings.boundingBox())!
    const surface = (await web.locator('[data-region-surface]').first().boundingBox())!
    expect(surface.width).toBeGreaterThan(150)
    expect(surface.height).toBeGreaterThan(150)
    expect(mainBox.x).toBeGreaterThanOrEqual(settingsBox.x + settingsBox.width - 1)
    expect(await web.locator('[data-studio-generate]').isVisible()).toBe(true)
    await app.screenshot('web-desktop-parity-1024', web)
  })
  it('rejects global settings changes from the web page and reports the refusal', async () => {
    const { page: web, fixture: f } = await open()
    const blocked = await web.evaluate(
      (channel) => window.clover.invoke<{ ok: boolean; error?: { message: string } }>(channel, { theme: 'light', modelsRoot: 'C:/evil' }),
      Ipc.settingsUpdate,
    )
    expect(blocked).toMatchObject({ ok: false, error: { message: expect.stringContaining('modelsRoot') } })
    const stored = await web.evaluate(
      (channel) => window.clover.invoke<{ ok: boolean; data: Record<string, unknown> }>(channel),
      Ipc.settingsGet,
    )
    expect(stored).toMatchObject({ ok: true, data: { theme: 'system', onboardingState: 'completed' } })
    for (const secret of [
      'gitMirror',
      'pipIndex',
      'hfEndpoint',
      'modelsRoot',
      'modelDirectories',
      'lanWebPort',
      'pythonPath',
      'torchIndex',
    ]) {
      expect(stored.data).not.toHaveProperty(secret)
    }
    expect(f.engineJobs).toEqual([])
  })

  it('refuses a stale project save and keeps the copy already on disk', async () => {
    const { page: web, fixture: f } = await open()
    const description = web.getByRole('textbox', { name: '描述', exact: true })
    await description.fill('第一版')
    await expect.poll(() => f.projects.size, { timeout: 8000 }).toBe(1)
    const id = [...f.projects.keys()][0]!
    const stored = f.projects.get(id)!
    const noVersion = await web.evaluate(
      ({ channel, projectId }) =>
        window.clover.invoke<{ ok: boolean; error?: { message: string } }>(channel, { id: projectId, name: '无版本', canvases: [] }),
      { channel: Ipc.projectSave, projectId: id },
    )
    expect(noVersion).toMatchObject({ ok: false, error: { message: expect.stringContaining('必须携带版本') } })
    expect(f.projects.get(id)!.canvases[0]!.prompt).toBe('第一版')
    f.projects.set(id, { ...stored, updatedAt: new Date(Date.parse(stored.updatedAt) + 60_000).toISOString(), name: '桌面改名' })
    await description.fill('浏览器第二版')
    await expect.poll(() => web.getByText(/项目已在其他窗口被修改/).count(), { timeout: 10_000 }).toBeGreaterThan(0)
    expect(f.projects.get(id)!.name).toBe('桌面改名')
    expect(f.projects.get(id)!.canvases[0]!.prompt).toBe('第一版')
    const copy = web.locator('[data-save-copy]')
    await expect.poll(() => copy.isVisible(), { timeout: 8_000 }).toBe(true)
    await copy.click()
    await expect.poll(() => f.projects.size, { timeout: 8_000 }).toBe(2)
    const copied = [...f.projects.values()].find((project) => project.id !== id)!
    expect(copied.canvases[0]!.prompt).toBe('浏览器第二版')
    expect(copied.name).toContain('副本')
    expect(f.projects.get(id)!.canvases[0]!.prompt).toBe('第一版')
  })

  it('logs out of owner-local web mode back to the access-code screen', async () => {
    const { page: web } = await open()
    await web.locator('nav[aria-label="主导航"]').getByRole('button', { name: '账号' }).click()
    await web.locator('[data-account-logout]').click()
    await expect.poll(() => web.getByRole('heading', { name: '连接到电脑' }).isVisible(), { timeout: 10_000 }).toBe(true)
    expect(await web.evaluate(() => sessionStorage.getItem('mossstudio.web.token'))).toBeNull()
    expect(await web.evaluate(() => localStorage.getItem('mossstudio.web.token'))).toBeNull()
  })
})
