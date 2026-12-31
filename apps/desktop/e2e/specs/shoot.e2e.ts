/**
 * 快速出片 (`/shoot`): feature flag on the rail, selecting a 1x2x2 matrix and
 * running its 4 cards through 排队中 -> 正在画 -> 完成, pause/cancel semantics,
 * batchPolicy retry countdown, age gate hiding r18, credits page, settings items,
 * and light/dark screenshots passing the visual audit.
 */
import { expect, describe, it } from 'vitest'
import type { Page } from 'playwright-core'
import { useApp, settle } from '../support/app'
import { expectVisualRules, type AuditAllowance } from '../support/visual'

const AXIS_STRIP_ALLOW: AuditAllowance[] = [
  {
    selector: '[data-axis-strip]',
    rules: ['overflow'],
    reason: 'Each axis strip scrolls horizontally inside its own container; partially clipped items stay within the page scroll box.',
  },
]

/** Keep index thumbs as origin https URLs so any direct origin `<img>` is caught by specs; add r18 fixtures. */
function seedShootCatalog(): void {
  // Electron keeps localStorage across page reloads in one app: start every case with a fresh draft recipe.
  localStorage.removeItem('mossstudio.shoot.recipe.v1')
  const mock = window.__mock
  for (const item of mock.state.shootIndex.items) {
    item.thumb = `https://assets.shoot.test/portraits/${item.id}-thumb.jpg`
    item.full = `https://assets.shoot.test/portraits/${item.id}-full.png`
  }
  const source = mock.state.shootIndex.sources[0]!
  mock.state.shootIndex.items.push({
    id: 'r18-portrait-sample',
    sourceId: source.id,
    name: 'R18 专属人像未过闸',
    category: 'portrait',
    thumb: 'clover://local?path=/fixture/shoot/r18-512x512.png',
    full: 'clover://local?path=/fixture/shoot/r18-1024x1024.png',
    author: source.author,
    license: source.license,
    licenseUrl: source.licenseUrl,
    sourceUrl: source.homepage,
    rating: 'r18',
    tags: ['r18'],
    nsfw: true,
    attribution: false,
    attributionNote: 'Adult fixture',
    createdAt: '2026-12-31',
  })
}

async function openShoot(
  app: ReturnType<typeof useApp>,
  options: { theme?: 'light' | 'dark'; settings?: Record<string, unknown>; seed?: () => void } = {},
): Promise<Page> {
  const page = await app.open({
    scenario: 'ready',
    route: '/shoot',
    theme: options.theme ?? 'light',
    size: { width: 1440, height: 900 },
    settings: { shootEnabled: true, ...options.settings },
    defer: true,
  })
  await page.evaluate(seedShootCatalog)
  if (options.seed) await page.evaluate(options.seed)
  await app.start()
  const root = page.locator('[data-page="/shoot"]')
  await root.getByRole('heading', { name: '快速出片' }).waitFor()
  await expect
    .poll(() => page.evaluate(() => window.__mock.state.shoot.length >= 0 && Boolean(localStorage.getItem('mossstudio.shoot.projectId'))))
    .toBe(true)
  return page
}

async function selectBasicMatrix(page: Page, outfits = 2): Promise<void> {
  const root = page.locator('[data-page="/shoot"]')
  const drawer = page.getByRole('dialog', { name: '素材库' })

  await root.getByRole('button', { name: '选人像' }).click()
  await drawer.getByRole('button', { name: '选择 人像 01' }).click()
  await drawer.getByRole('button', { name: '选好了' }).click()
  await expect.poll(() => drawer.count()).toBe(0)

  if (outfits > 0) {
    await root.getByRole('button', { name: '选服装' }).click()
    await drawer.getByRole('button', { name: '选择 服装 01' }).click()
    if (outfits > 1) await drawer.getByRole('button', { name: '选择 服装 02' }).click()
    await drawer.getByRole('button', { name: '选好了' }).click()
    await expect.poll(() => drawer.count()).toBe(0)
  }

  // Default 写实人像写真 plus one more style -> 2 styles.
  await root.locator('[data-axis-strip="style"]').getByRole('button', { name: '日系二次元', exact: true }).click()
}

async function finishRunningTasks(page: Page): Promise<void> {
  for (let round = 0; round < 10; round += 1) {
    const ids = await page
      .locator('[data-shoot-task][data-task-state="running"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-job-id')).filter((id): id is string => Boolean(id)))
    if (!ids.length) return
    await page.evaluate((jobIds) => {
      for (const id of jobIds) window.__mock.finishJob(id)
    }, ids)
    await settle(page, 80)
  }
}

describe('shoot page', () => {
  const app = useApp()

  it('hides 出片 on the rail by default and shows it with settings concurrency/cache once shootEnabled is on', async () => {
    const page = await app.open({ scenario: 'ready', route: '/studio', theme: 'light' })
    await expect(page.locator('[data-route="/shoot"]').count()).resolves.toBe(0)

    await page.locator('[data-route="/settings"]').click()
    await page.getByRole('navigation', { name: '设置分区' }).getByRole('button', { name: '功能' }).click()
    const settingsRoot = page.locator('[data-page="/settings"]')
    const toggle = settingsRoot.getByRole('switch', { name: '出片', exact: true })
    await toggle.click()

    await expect(page.locator('[data-route="/shoot"]').count()).resolves.toBe(1)
    await expectVisualRules(page, 'settings features with shoot on')

    await settingsRoot.getByLabel('同时画几张（设置）').selectOption('3')
    await settingsRoot.getByLabel('素材缩略图缓存上限（MB）').fill('512')
    await settingsRoot.getByLabel('素材缩略图缓存上限（MB）').blur()
    await expect
      .poll(async () =>
        (await app.calls<Partial<Record<string, unknown>>>('settings:update')).some((call) => call['shootAssetCacheMb'] === 512),
      )
      .toBe(true)
    expect(
      await app.calls<Partial<Record<string, unknown>>>('settings:update').then((calls) => calls.some((c) => c['shootConcurrency'] === 3)),
    ).toBe(true)

    await page.locator('[data-route="/shoot"]').click()
    await page.locator('[data-page="/shoot"]').getByRole('heading', { name: '快速出片' }).waitFor()
  })

  it('runs 1 portrait x 2 outfits x 2 styles (共 4 张) from 排队中 through 正在画 to 完成 and into the result wall', async () => {
    const page = await openShoot(app, { theme: 'light', settings: { shootConcurrency: 1 } })
    const root = page.locator('[data-page="/shoot"]')
    await selectBasicMatrix(page, 2)

    await expect(root.locator('[data-combo-total]').innerText()).resolves.toBe('共 4 张')
    await expectVisualRules(page, 'shoot recipe light', AXIS_STRIP_ALLOW)

    // Record every task card state the DOM commits so transitions are proven, not raced.
    await page.evaluate(() => {
      const log: Record<string, string[]> = {}
      ;(window as unknown as { __shootStateLog: Record<string, string[]> }).__shootStateLog = log
      const pushState = (el: Element) => {
        const id = el.getAttribute('data-shoot-task')
        const state = el.getAttribute('data-task-state')
        if (!id || !state) return
        const list = (log[id] ??= [])
        if (list.at(-1) !== state) list.push(state)
      }
      const observer = new MutationObserver((mutations) => {
        for (const m of mutations) {
          if (m.type === 'attributes' && m.target instanceof Element) pushState(m.target)
          m.addedNodes.forEach((node) => {
            if (node instanceof Element) {
              if (node.matches('[data-shoot-task]')) pushState(node)
              node.querySelectorAll('[data-shoot-task]').forEach(pushState)
            }
          })
        }
      })
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['data-task-state'],
      })
    })

    await root.getByRole('button', { name: '开始出片（4 张）' }).click()

    await expect(page.locator('[data-shoot-task]').count()).resolves.toBe(4)
    await page.locator('[data-task-state="running"]').first().waitFor()
    // Window at concurrency 1 is 3 in flight, so at least one card is still 排队中.
    expect(await page.locator('[data-task-state="queued"]').count()).toBeGreaterThanOrEqual(1)
    expect(await page.getByText('排队中', { exact: true }).count()).toBeGreaterThanOrEqual(1)
    await expectVisualRules(page, 'shoot queue running light', AXIS_STRIP_ALLOW)
    const runningShot = await app.screenshot('shoot-queue-running-light')

    const firstRunning = page.locator('[data-task-state="running"]').first()
    const jobId = await firstRunning.getAttribute('data-job-id')
    const firstTaskId = await firstRunning.getAttribute('data-shoot-task')
    expect(jobId).toBeTruthy()
    const firstCardById = page.locator(`[data-shoot-task="${firstTaskId}"]`)
    await page.evaluate((id) => window.__mock.progressJob(id), jobId!)
    await expect(firstCardById.getAttribute('data-task-state')).resolves.toBe('running')
    await expect(firstCardById.getByRole('progressbar').getAttribute('aria-valuenow')).resolves.toBe('50')

    // Finish one card first: its slot refills from the 排队中 card before the rest finish.
    await page.evaluate((id) => window.__mock.finishJob(id), jobId!)
    await expect.poll(() => page.locator('[data-task-state="done"]').count()).toBe(1)
    await expect.poll(() => page.locator('[data-task-state="running"]').count()).toBe(3)

    await finishRunningTasks(page)
    await expect(page.locator('[data-task-state="done"]').count()).resolves.toBe(4)
    await expect(root.getByText('完成', { exact: true }).count()).resolves.toBe(4)

    const logs = await page.evaluate(() => (window as unknown as { __shootStateLog: Record<string, string[]> }).__shootStateLog)
    const sequences = Object.values(logs)
    expect(sequences).toHaveLength(4)
    for (const seq of sequences) {
      expect(seq[0]).toBe('queued')
      expect(seq.at(-1)).toBe('done')
      const firstRunningIdx = seq.findIndex((s) => s === 'running' || s === 'sending')
      expect(firstRunningIdx).toBeGreaterThan(0)
    }

    // Persistence went through shoot:save without unknown-id failures: main holds 4 done tasks.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const batch = window.__mock.state.shoot[0]
          return batch ? batch.tasks.filter((task) => task.state === 'done').length : 0
        }),
      )
      .toBe(4)
    expect(
      await app
        .calls<Record<string, unknown>>('shoot:save')
        .then((calls) => calls.every((call, index) => (index === 0 ? !('id' in call) : 'id' in call))),
    ).toBe(true)

    // Result actions: heart keep, lightbox, then send-to-board available.
    const firstCard = page.locator('[data-shoot-task]').first()
    await firstCard.getByRole('button', { name: '保留这张' }).click()
    await expect(firstCard.getByRole('button', { name: '保留这张' }).getAttribute('aria-pressed')).resolves.toBe('true')
    await firstCard.getByRole('button', { name: '看大图' }).click()
    await page.locator('[data-preview-stage]').waitFor()
    await page.keyboard.press('Escape')

    const resultShot = await app.screenshot('shoot-results-light')
    await expectVisualRules(page, 'shoot results light', AXIS_STRIP_ALLOW)
    expect(runningShot).toBeTruthy()
    expect(resultShot).toBeTruthy()
  })

  it('stops new tasks from entering 正在画 while paused, resumes, and clears queued on 全部取消', async () => {
    const page = await openShoot(app, { settings: { shootConcurrency: 1 } })
    const root = page.locator('[data-page="/shoot"]')
    await selectBasicMatrix(page, 2)
    await root.getByRole('button', { name: '开始出片（4 张）' }).click()

    await expect.poll(() => page.locator('[data-task-state="running"]').count()).toBe(3)
    await expect.poll(() => page.locator('[data-task-state="queued"]').count()).toBe(1)

    const queueSection = root.locator('section[aria-label="出片队列"]')
    await queueSection.getByRole('button', { name: '暂停', exact: true }).click()
    await queueSection.getByRole('button', { name: '继续', exact: true }).waitFor()
    await root.getByText(/画完当前的 3 张后停下/).waitFor()

    const runningIds = await page
      .locator('[data-shoot-task][data-task-state="running"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-job-id')).filter((id): id is string => Boolean(id)))
    await page.evaluate((ids) => {
      for (const id of ids) window.__mock.finishJob(id)
    }, runningIds)

    await expect.poll(() => page.locator('[data-task-state="done"]').count(), { timeout: 5000 }).toBe(3)
    await settle(page, 400)
    expect(await page.locator('[data-task-state="running"], [data-task-state="sending"]').count()).toBe(0)
    expect(await page.locator('[data-task-state="queued"]').count()).toBe(1)

    // Resume lets the held task into 正在画; pause again, then cancel everything.
    await queueSection.getByRole('button', { name: '继续', exact: true }).click()
    await expect.poll(() => page.locator('[data-task-state="running"]').count(), { timeout: 5000 }).toBe(1)

    await queueSection.getByRole('button', { name: '全部取消' }).click()
    const confirm = page.getByRole('dialog', { name: '全部取消这批出片？' })
    await confirm.getByRole('button', { name: '全部取消' }).click()

    await expect.poll(() => page.locator('[data-task-state="queued"]').count(), { timeout: 5000 }).toBe(0)
    await expect.poll(() => root.getByText('排队中', { exact: true }).count(), { timeout: 5000 }).toBe(0)
    // The 3 tasks finished before cancelling stay done (已完成保留); the 1 running task is cancelled.
    await expect.poll(() => page.locator('[data-task-state="cancelled"]').count(), { timeout: 5000 }).toBe(1)
    await expect.poll(() => page.locator('[data-task-state="done"]').count(), { timeout: 5000 }).toBe(3)
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            window.__mock.state.shoot.some((batch) => batch.tasks.every((task) => task.state !== 'queued' && task.state !== 'waiting')),
          ),
        { timeout: 5000 },
      )
      .toBe(true)
  })

  it('shows 「15 秒后重试」 after a task fails, following batchPolicy backoff', async () => {
    const page = await openShoot(app, { settings: { shootConcurrency: 2 } })
    const root = page.locator('[data-page="/shoot"]')
    await root.getByRole('button', { name: '选人像' }).click()
    const drawer = page.getByRole('dialog', { name: '素材库' })
    await drawer.getByRole('button', { name: '选择 人像 01' }).click()
    await drawer.getByRole('button', { name: '选好了' }).click()

    // Default style is already selected: 1 portrait x 1 style = 1 task.
    await expect(root.locator('[data-combo-total]').innerText()).resolves.toBe('共 1 张')
    await root.getByRole('button', { name: '开始出片（1 张）' }).click()
    const runningCard = page.locator('[data-shoot-task][data-task-state="running"]').first()
    await runningCard.waitFor()
    const jobId = await runningCard.getAttribute('data-job-id')
    const taskId = await runningCard.getAttribute('data-shoot-task')
    expect(jobId).toBeTruthy()
    const card = page.locator(`[data-shoot-task="${taskId}"]`)

    await page.evaluate((id) => {
      window.__mock.finishJob(id, { fail: { code: 'E_OOM', message: 'CUDA out of memory. Tried to allocate 2.00 GiB' } })
      // Re-broadcast the failed job explicitly too, as a real engine failure event does.
      const failed = window.__mock.state.jobs.find((job) => job.id === id)
      if (failed) window.__mock.emit(window.__mock.Events.job, failed)
    }, jobId!)

    await card.getByText('15 秒后重试', { exact: true }).waitFor()
    await expect(card.getAttribute('data-task-state')).resolves.toBe('waiting')

    // Not retried immediately: still waiting right after the failure.
    expect(await card.getByText('正在画', { exact: true }).count()).toBe(0)
    await app.screenshot('shoot-retry-waiting')
  })

  it('keeps r18 hidden before the age gate and shows it only after 我已满 18 岁, with drawer credits and lightbox', async () => {
    const page = await openShoot(app, { settings: { shootSfwOnly: true, shootAdultConfirmed: false } })
    const root = page.locator('[data-page="/shoot"]')
    const drawer = page.getByRole('dialog', { name: '素材库' })

    await root.getByRole('button', { name: '选人像' }).click()
    await drawer.getByRole('button', { name: '选择 人像 01' }).waitFor()

    // Thumbnails load through main's kind:'thumb' channel into clover:// cached URLs, never item.thumb origin URLs.
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__mock.callsTo('shoot:asset-fetch').filter((call) => (call as { kind?: string })?.kind === 'thumb').length,
        ),
      )
      .toBeGreaterThan(0)
    const thumbCardImg = drawer.locator('[data-asset-card="anhao-portrait-001"] img').first()
    await thumbCardImg.waitFor()
    await expect
      .poll(() =>
        thumbCardImg.evaluate((el) => {
          const image = el as HTMLImageElement
          return image.complete && image.naturalWidth > 0
        }),
      )
      .toBe(true)
    const directRemoteImgs = await page.evaluate(
      () =>
        [...document.querySelectorAll<HTMLImageElement>('dialog img')].filter((img) => /^https?:/i.test(img.getAttribute('src') ?? ''))
          .length,
    )
    expect(directRemoteImgs).toBe(0)

    expect(await drawer.locator('[data-asset-card="r18-portrait-sample"]').count()).toBe(0)
    expect(await drawer.getByText('R18 专属人像未过闸').count()).toBe(0)
    expect(await drawer.getByText(/素材来自公开图库并在界面标注作者与许可/).isVisible()).toBe(true)

    // Author and license shown per item before selecting; search and category capsules work.
    expect(await drawer.locator('[data-asset-credit="anhao-portrait-001"]').innerText()).toContain('CC0')
    await drawer.getByLabel('搜索素材').fill('人像 02')
    await expect(drawer.locator('[data-asset-card]').count()).resolves.toBe(1)
    await drawer.getByLabel('搜索素材').fill('')
    await drawer.locator('[data-drawer-axis="outfit"]').click()
    await drawer.getByRole('button', { name: '选择 服装 01' }).waitFor()
    await drawer.locator('[data-drawer-axis="portrait"]').click()
    await drawer.getByRole('button', { name: '选择 人像 01' }).waitFor()
    await drawer.getByRole('button', { name: '选好了' }).click()
    await expect.poll(() => drawer.count()).toBe(0)

    // Turning safe mode off asks once; cancelling leaves r18 hidden.
    await root.getByRole('switch', { name: '安全模式' }).click()
    const gate = page.getByRole('dialog', { name: '年龄确认' })
    await gate.getByText('部分素材仅适合成年人。请确认你已满 18 岁。').waitFor()
    const gateShot = await app.screenshot('shoot-age-gate-light')
    expect(gateShot).toContain('shoot-age-gate-light')
    await gate.getByRole('button', { name: '取消' }).click()
    await expect.poll(() => gate.count()).toBe(0)
    expect(await page.evaluate(() => window.__mock.state.settings.shootSfwOnly)).toBe(true)
    expect(await page.evaluate(() => window.__mock.state.settings.shootAdultConfirmed)).toBe(false)

    // Confirm -> adult flag and shootSfwOnly=false persist; r18 becomes visible.
    await root.getByRole('switch', { name: '安全模式' }).click()
    await gate.getByRole('button', { name: '我已满 18 岁' }).click()
    await expect.poll(() => gate.count()).toBe(0)
    expect(await page.evaluate(() => window.__mock.state.settings.shootAdultConfirmed)).toBe(true)
    expect(await page.evaluate(() => window.__mock.state.settings.shootSfwOnly)).toBe(false)

    await root.getByRole('button', { name: '选人像' }).click()
    await drawer.locator('[data-asset-card="r18-portrait-sample"]').waitFor()
    await app.screenshot('shoot-drawer-after-age-light')

    // Asset detail lightbox shows license, attribution and runtime-reference notice.
    await drawer.locator('[data-asset-card="anhao-portrait-001"]').getByRole('button', { name: '详情' }).click()
    const lightbox = page.getByRole('dialog', { name: '人像 01' })
    await lightbox.getByText('本软件在运行时引用该图，不随软件分发。').waitFor()
    await lightbox.locator('footer').getByRole('button', { name: '关闭' }).click()
    await expect.poll(() => lightbox.count()).toBe(0)
    await app.screenshot('shoot-drawer-light')
    await expectVisualRules(page, 'shoot drawer after age light', AXIS_STRIP_ALLOW)
  })

  it('opens 素材来源与许可 at /shoot/credits and returns to /shoot', async () => {
    const page = await openShoot(app, { theme: 'light' })
    const root = page.locator('[data-page="/shoot"]')
    await root.getByRole('button', { name: '素材来源与许可' }).first().click()

    await root.getByRole('heading', { name: '素材来源与许可' }).waitFor()
    expect(await page.evaluate(() => window.location.hash)).toBe('#/shoot/credits')
    await root.getByRole('heading', { name: 'anhao 人像库' }).waitFor()
    expect(await page.locator('[data-route="/shoot"]').getAttribute('aria-current')).toBe('page')
    await expectVisualRules(page, 'shoot credits light')
    await app.screenshot('shoot-credits-light')

    await root.getByRole('button', { name: '返回出片' }).click()
    await root.getByRole('heading', { name: '快速出片' }).waitFor()
    expect(await page.evaluate(() => window.location.hash)).toBe('#/shoot')
  })

  it('renders dark theme recipe, drawer and completed results with clean visual audit and screenshots', async () => {
    const page = await openShoot(app, { theme: 'dark', settings: { shootConcurrency: 1 } })
    const root = page.locator('[data-page="/shoot"]')
    await selectBasicMatrix(page, 1)
    await expect(root.locator('[data-combo-total]').innerText()).resolves.toBe('共 2 张')

    await root.getByRole('button', { name: '选人像' }).click()
    const drawer = page.getByRole('dialog', { name: '素材库' })
    await drawer.getByRole('button', { name: '选择 人像 01' }).waitFor()
    await expectVisualRules(page, 'shoot drawer dark', AXIS_STRIP_ALLOW)
    await app.screenshot('shoot-drawer-dark')
    await drawer.getByRole('button', { name: '选好了' }).click()
    await expect.poll(() => drawer.count()).toBe(0)

    await expectVisualRules(page, 'shoot recipe dark', AXIS_STRIP_ALLOW)
    await app.screenshot('shoot-recipe-dark')

    await root.getByRole('button', { name: '开始出片（2 张）' }).click()
    await page.locator('[data-shoot-task]').first().waitFor()
    await finishRunningTasks(page)
    await expect(page.locator('[data-task-state="done"]').count()).resolves.toBe(2)
    await expectVisualRules(page, 'shoot results dark', AXIS_STRIP_ALLOW)
    await app.screenshot('shoot-results-dark')
  })
})
