/**
 * 快速出片 (`/shoot`): feature flag on the rail, selecting a 1x2x2 matrix and
 * running its 4 cards through 排队中 -> 正在画 -> 完成, pause/cancel semantics,
 * batchPolicy retry countdown, age gate hiding r18, credits page, the stale-index
 * notice (reason, cached time, dead-address thumbs, reload), settings items,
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
  {
    selector: '[data-facet-strip]',
    rules: ['overflow'],
    reason: 'The secondary-category chip strip scrolls horizontally inside the drawer; clipped chips stay within the drawer scroll box.',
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
    await root.getByText('标准参数 · 20 步 / CFG 3').waitFor()
    await expectVisualRules(page, 'shoot recipe light', AXIS_STRIP_ALLOW)

    // 配方详情 shows the effective standard recipe and only the portrait reference.
    await root.getByRole('button', { name: '配方详情' }).click()
    const details = root.locator('[data-testid="recipe-details"]')
    const detailsText = await details.innerText()
    expect(detailsText).toContain('步数：20')
    expect(detailsText).toContain('CFG：3')
    expect(detailsText).toContain('尺寸：832 × 1216')
    expect(detailsText).toContain('参考图（共 1 张）')
    expect(detailsText).toContain('人像')
    expect(detailsText).not.toContain('服装 ')
    expect(detailsText).not.toContain('姿势 ')
    // Draft is an explicit toggle and keeps the chosen size.
    await root.locator('[aria-label="草稿模式"]').first().click()
    await root.getByText('草稿参数 · 8 步 / CFG 1').waitFor()
    expect(await details.innerText()).toContain('步数：8')
    expect(await details.innerText()).toContain('尺寸：832 × 1216')
    await root.locator('[aria-label="草稿模式"]').first().click()
    await root.getByText('标准参数 · 20 步 / CFG 3').waitFor()
    await root.getByRole('button', { name: '收起配方详情' }).click()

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

  it('announces a stale index with its reason, marks dead thumbs as dead addresses and reloads into a fresh list', async () => {
    const page = await openShoot(app, {
      seed: () => {
        window.__mock.state.shootIndexStale = true
        window.__mock.state.shootThumbFailIds = ['anhao-portrait-001']
      },
    })
    const root = page.locator('[data-page="/shoot"]')
    const drawer = page.getByRole('dialog', { name: '素材库' })
    await root.getByRole('button', { name: '选人像' }).click()

    // The offline fallback is never shown as a healthy list: title, reason and cached time are visible.
    const staleNotice = drawer.locator('[data-stale-notice]')
    await staleNotice.waitFor()
    expect(await staleNotice.innerText()).toContain('素材列表已过期')
    expect(await staleNotice.innerText()).toContain('缓存到本机的旧列表')
    // A thumb that fails under a stale list is reported as a dead address, not as "offline".
    const deadCard = drawer.locator('[data-asset-card="anhao-portrait-001"]')
    await deadCard.getByText('地址可能已失效').waitFor()
    expect(await deadCard.getByText('离线或未加载').count()).toBe(0)
    await app.screenshot('shoot-drawer-stale-light')

    // 重新加载 asks main again; a fresh answer drops the notice and the card asks for its thumb again.
    await page.evaluate(() => {
      window.__mock.state.shootIndexStale = false
      window.__mock.state.shootThumbFailIds = []
    })
    await staleNotice.getByRole('button', { name: '重新加载' }).click()
    await expect.poll(() => staleNotice.count()).toBe(0)
    await expect
      .poll(() =>
        deadCard.locator('img').evaluate((el) => {
          const image = el as HTMLImageElement
          return image.complete && image.naturalWidth > 0
        }),
      )
      .toBe(true)
    expect(await deadCard.getByText('地址可能已失效').count()).toBe(0)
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

  it('shows style cover thumbnails, 暂无样片 placeholders and a keyboard-switchable sample lightbox', async () => {
    const page = await openShoot(app, {
      theme: 'light',
      seed: () => {
        const mock = window.__mock
        mock.state.shootStyles = {
          realistic: [1, 2, 3].map((n) => {
            const id = `img-000${n}`
            const path = `/fixture/data/shoot/styles/realistic/images/${id}-800x1000.png`
            return {
              id,
              file: `images/${id}.png`,
              source: 'generated' as const,
              author: 'moss-infer',
              license: 'CC0-1.0',
              createdAt: '2026-12-31',
              path,
              url: `clover://local?path=${encodeURIComponent(path)}`,
            }
          }),
        }
        mock.state.shootIndex.items.push({
          id: 'realistic-ref-01',
          sourceId: mock.state.shootIndex.sources[0]!.id,
          name: '写实画风远端参考',
          category: 'style',
          thumb: 'https://assets.shoot.test/style/realistic-ref-01-thumb.jpg',
          full: 'https://assets.shoot.test/style/realistic-ref-01-full.png',
          author: 'anhao',
          license: 'CC0-1.0',
          licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          sourceUrl: 'https://ai-pose-gallery.anhao.app/style/realistic-ref-01',
          rating: 'sfw',
          tags: ['style', 'realistic'],
          nsfw: false,
          attribution: true,
          attributionNote: 'Remote style sample credit',
          createdAt: '2026-12-31',
        })
      },
    })
    const root = page.locator('[data-page="/shoot"]')
    await root.getByRole('button', { name: '选风格' }).click()
    const drawer = page.getByRole('dialog', { name: '素材库' })
    await drawer.locator('[data-asset-card="realistic"]').waitFor()

    // Cover thumbnail loads from local clover:// and shows merged count (3 local + 1 remote reference).
    const coverImg = drawer.locator('[data-style-cover="realistic"] img').first()
    await coverImg.waitFor()
    await expect
      .poll(() =>
        coverImg.evaluate((el) => {
          const img = el as HTMLImageElement
          return (img.getAttribute('src') ?? '').startsWith('clover://') && img.complete && img.naturalWidth > 0
        }),
      )
      .toBe(true)
    await expect(drawer.locator('[data-style-sample-count="realistic"]').innerText()).resolves.toBe('4 张样片')

    // A preset with no samples degrades to a non-clickable placeholder.
    const emptyCard = drawer.locator('[data-asset-card="retro-film"]')
    await emptyCard.getByText('暂无样片').first().waitFor()
    expect(await emptyCard.locator('[data-style-cover-open]').count()).toBe(0)
    await expectVisualRules(page, 'shoot style cards with covers light', AXIS_STRIP_ALLOW)
    await app.screenshot('shoot-style-covers-light')

    // Click cover -> lightbox opens on image 1; mouse button and keyboard switch samples; Esc closes only lightbox.
    await drawer.getByRole('button', { name: '放大查看 写实人像写真 样片' }).click()
    const lightbox = page.getByRole('dialog', { name: '写实人像写真 · 画风样片' })
    await lightbox.waitFor()
    await expect(lightbox.locator('[data-style-lightbox-counter]').innerText()).resolves.toBe('第 1 / 4 张')
    await expect.poll(() => lightbox.locator('[data-style-lightbox-image="img-0001"]').count()).toBe(1)
    await lightbox.locator('img[data-style-lightbox-image]').evaluate((el) => (el as HTMLImageElement).decode())
    await app.screenshot('shoot-style-lightbox-light')
    await expectVisualRules(page, 'shoot style lightbox light', AXIS_STRIP_ALLOW)

    await lightbox.locator('[data-style-lightbox-next]').click()
    await expect(lightbox.locator('[data-style-lightbox-counter]').innerText()).resolves.toBe('第 2 / 4 张')
    await expect.poll(() => lightbox.locator('[data-style-lightbox-image="img-0002"]').count()).toBe(1)

    await page.keyboard.press('ArrowRight')
    await expect(lightbox.locator('[data-style-lightbox-counter]').innerText()).resolves.toBe('第 3 / 4 张')
    await expect.poll(() => lightbox.locator('[data-style-lightbox-image="img-0003"]').count()).toBe(1)

    await page.keyboard.press('ArrowRight')
    await expect(lightbox.locator('[data-style-lightbox-counter]').innerText()).resolves.toBe('第 4 / 4 张')
    await lightbox.getByText('作者：anhao').waitFor()
    await lightbox.getByText('许可：CC0-1.0').waitFor()
    // Remote style items stay display-only and cannot be sent as a local style reference picture.
    await expect(lightbox.locator('[data-style-lightbox-use]').isDisabled()).resolves.toBe(true)

    await page.keyboard.press('ArrowLeft')
    await expect(lightbox.locator('[data-style-lightbox-counter]').innerText()).resolves.toBe('第 3 / 4 张')
    await lightbox.getByRole('button', { name: '上一张' }).first().click()
    await expect(lightbox.locator('[data-style-lightbox-counter]').innerText()).resolves.toBe('第 2 / 4 张')

    // Clicking 选用 switches recipe style, or Esc keeps drawer open for selection.
    await lightbox.getByRole('button', { name: '选用「写实人像写真」画风' }).click()
    await expect.poll(() => lightbox.count()).toBe(0)
    await expect.poll(() => drawer.count()).toBe(1)
    await drawer.getByRole('button', { name: '选择 日系二次元' }).click()
    await expect
      .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mossstudio.shoot.recipe.v1') ?? '{}').styleIds))
      .toEqual(['realistic', 'anime'])

    // Remote category='style' entry was only referenced at runtime, never persisted into local sample list.
    expect(await page.evaluate(() => window.__mock.state.shootStyles.realistic.every((item) => item.source !== 'remote'))).toBe(true)
  })

  it('sends the chosen style sample as a style reference while runs without one stay unchanged', async () => {
    const page = await openShoot(app, {
      theme: 'light',
      seed: () => {
        localStorage.removeItem('mossstudio.shoot.recipe.v1')
        window.__mock.state.shootStyles = {
          realistic: [1, 2, 3].map((n) => {
            const id = `img-000${n}`
            const path = `/fixture/data/shoot/styles/realistic/images/${id}-800x1000.png`
            return {
              id,
              file: `images/${id}.png`,
              source: 'generated' as const,
              author: 'moss-infer',
              license: 'CC0-1.0',
              createdAt: '2026-12-31',
              path,
              url: `clover://local?path=${encodeURIComponent(path)}`,
            }
          }),
        }
      },
    })
    const root = page.locator('[data-page="/shoot"]')
    const drawer = page.getByRole('dialog', { name: '素材库' })

    // Pick one portrait; the default 写实人像写真 style is already selected.
    await root.getByRole('button', { name: '选人像' }).click()
    await drawer.getByRole('button', { name: '选择 人像 01' }).click()
    await drawer.getByRole('button', { name: '选好了' }).click()
    await expect.poll(() => drawer.count()).toBe(0)

    // 1) No sample chosen: the engine job carries only the portrait reference, as before.
    await root.getByRole('button', { name: '开始出片（1 张）' }).click()
    await expect.poll(() => app.calls('http:POST /api/engine-jobs').then((calls) => calls.length)).toBe(1)
    const firstBody = (await app.calls<Record<string, unknown>>('http:POST /api/engine-jobs'))[0]!
    const firstPaths = (firstBody['visionReferences'] as { paths: string[] }).paths
    expect(firstPaths).toHaveLength(1)
    expect(firstPaths[0]).toContain('anhao-portrait-001.png')
    const firstTask = page.locator('[data-shoot-task]').first()
    await firstTask.waitFor()
    await expect.poll(() => firstTask.getAttribute('data-task-style-reference')).toBe('')
    await finishRunningTasks(page)
    await expect(page.locator('[data-shoot-task][data-task-state="done"]').count()).resolves.toBe(1)

    // 2) Open the style drawer and lightbox; a missing sample file shows a readable error.
    await root.getByRole('button', { name: '选风格' }).click()
    await drawer.locator('[data-asset-card="realistic"]').waitFor()
    await drawer.getByRole('button', { name: '放大查看 写实人像写真 样片' }).click()
    const lightbox = page.getByRole('dialog', { name: '写实人像写真 · 画风样片' })
    await lightbox.waitFor()
    await lightbox.locator('[data-style-lightbox-next]').click()
    await expect.poll(() => lightbox.locator('[data-style-lightbox-image="img-0002"]').count()).toBe(1)
    await page.evaluate(() => {
      window.__mock.state.shootStyleMissingFileIds = ['img-0002']
    })
    await lightbox.locator('[data-style-lightbox-use="img-0002"]').click()
    await page.getByText('样片文件已不在本机上').waitFor()
    expect(await lightbox.count()).toBe(1)
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('mossstudio.shoot.recipe.v1') ?? '{}').styleReference)).toBeUndefined()

    // 3) With the file present, 选用 stores the sample, closes the lightbox and echoes it on the strip and combo row.
    await page.evaluate(() => {
      window.__mock.state.shootStyleMissingFileIds = []
    })
    await lightbox.locator('[data-style-lightbox-use="img-0002"]').click()
    await expect.poll(() => lightbox.count()).toBe(0)
    const samplePath = '/fixture/data/shoot/styles/realistic/images/img-0002-800x1000.png'
    await expect
      .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mossstudio.shoot.recipe.v1') ?? '{}').styleReference))
      .toMatchObject({ styleId: 'realistic', imageId: 'img-0002', path: samplePath })
    await drawer.getByRole('button', { name: '选好了' }).click()
    await expect.poll(() => drawer.count()).toBe(0)
    await expect(root.locator('[data-axis-item="style-ref:realistic:img-0002"]').count()).resolves.toBe(1)
    await root.locator('[data-combo-style-reference="img-0002"]').waitFor()
    await expectVisualRules(page, 'shoot style reference light', AXIS_STRIP_ALLOW)
    await app.screenshot('shoot-style-reference-light')

    // 4) Starting again sends the style sample as a vision reference and shows it on the task card.
    await root.getByRole('button', { name: '开始出片（1 张）' }).click()
    await expect.poll(() => app.calls('http:POST /api/engine-jobs').then((calls) => calls.length)).toBe(2)
    const secondBody = (await app.calls<Record<string, unknown>>('http:POST /api/engine-jobs'))[1]!
    const secondPaths = (secondBody['visionReferences'] as { paths: string[] }).paths
    expect(secondPaths).toHaveLength(2)
    expect(secondPaths[0]).toContain('anhao-portrait-001.png')
    expect(secondPaths[1]).toBe(samplePath)
    const secondTask = page.locator('[data-shoot-task]').first()
    await secondTask.waitFor()
    await expect.poll(() => secondTask.getAttribute('data-task-style-reference')).toBe('img-0002')
    await secondTask.getByText('风格参考 img-0002').waitFor()
  })

  it('edits style samples from settings admin entry and updates card cover immediately (dark theme)', async () => {
    const page = await openShoot(app, {
      theme: 'dark',
      seed: () => {
        window.__mock.state.shootStyles = {
          realistic: [1, 2, 3].map((n) => {
            const id = `img-000${n}`
            const path = `/fixture/data/shoot/styles/realistic/images/${id}-800x1000.png`
            return {
              id,
              file: `images/${id}.png`,
              source: 'uploaded' as const,
              author: '本地用户',
              license: '本地上传',
              createdAt: '2026-12-31',
              path,
              url: `clover://local?path=${encodeURIComponent(path)}`,
            }
          }),
        }
      },
    })

    await page.locator('[data-route="/settings"]').click()
    await page.getByRole('navigation', { name: '设置分区' }).getByRole('button', { name: '功能' }).click()
    await page.locator('[data-open-style-manager]').click()
    const manager = page.getByRole('dialog', { name: '画风样片管理' })
    await manager.locator('[data-style-manager="realistic"]').waitFor()
    await expect(manager.locator('[data-style-manager-item]').count()).resolves.toBe(3)

    // Upload from a chosen local file: immediately visible at the end of the grid.
    await page.evaluate(() => {
      window.__mock.state.pickedImages = ['/fixture/uploads/brand-new-sample.png']
    })
    await manager.locator('[data-style-upload]').click()
    await expect(manager.locator('[data-style-manager-item]').count()).resolves.toBe(4)
    const newItem = manager.locator('[data-style-manager-item="img-0004"]')
    await newItem.waitFor()

    // Reorder: move img-0004 up once -> index 2 (third position).
    await newItem.getByRole('button', { name: '上移' }).click()
    await expect
      .poll(() =>
        manager.locator('[data-style-manager-item]').evaluateAll((els) => els.map((el) => el.getAttribute('data-style-manager-item'))),
      )
      .toEqual(['img-0001', 'img-0002', 'img-0004', 'img-0003'])

    // Set img-0004 as cover -> moves to front and carries 封面 pill.
    await manager.locator('[data-style-manager-item="img-0004"]').getByRole('button', { name: '设为封面' }).click()
    await expect
      .poll(() =>
        manager.locator('[data-style-manager-item]').evaluateAll((els) => els.map((el) => el.getAttribute('data-style-manager-item'))),
      )
      .toEqual(['img-0004', 'img-0001', 'img-0002', 'img-0003'])

    // Delete img-0003 through the confirm dialog.
    await manager.locator('[data-style-manager-item="img-0003"]').getByRole('button', { name: '删除' }).click()
    const confirm = page.getByRole('dialog', { name: /删除样片 img-0003/ })
    await confirm.getByRole('button', { name: '删除' }).click()
    await expect(manager.locator('[data-style-manager-item]').count()).resolves.toBe(3)

    await expectVisualRules(page, 'style sample manager dark')
    await app.screenshot('shoot-style-manager-dark')
    await manager.getByRole('button', { name: '完成' }).click()
    await expect.poll(() => manager.count()).toBe(0)

    // Back on 出片, the realistic card shows the new cover (img-0004 path) immediately.
    await page.locator('[data-route="/shoot"]').click()
    const root = page.locator('[data-page="/shoot"]')
    await root.getByRole('heading', { name: '快速出片' }).waitFor()
    await root.getByRole('button', { name: '选风格' }).click()
    const drawer = page.getByRole('dialog', { name: '素材库' })
    const newCoverImg = drawer.locator('[data-style-cover="realistic"] img').first()
    await newCoverImg.waitFor()
    await expect.poll(() => newCoverImg.evaluate((el) => (el as HTMLImageElement).getAttribute('src') ?? '')).toContain('brand-new-sample')
    await expect(drawer.locator('[data-style-sample-count="realistic"]').innerText()).resolves.toBe('3 张样片')
    await expectVisualRules(page, 'shoot style cards after admin dark', AXIS_STRIP_ALLOW)
  })

  it('browses a large runtime catalog with facet chips, cross-field search, incremental paging and counts', async () => {
    const page = await openShoot(app, {
      theme: 'light',
      seed: () => {
        const mock = window.__mock
        const base = mock.state.shootIndex
        const portraitSource = base.sources[0]!
        const outfitSource = base.sources[1]!
        const mk = (overrides: Record<string, unknown>) => ({
          author: 'ギア (@giaaibusi)',
          license: 'CC0-1.0',
          licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          sourceUrl: 'https://ai-pose-gallery.anhao.app/placeholder/item',
          rating: 'sfw',
          tags: [],
          nsfw: false,
          attribution: false,
          attributionNote: 'fixture',
          createdAt: '2026-12-31',
          ...overrides,
        })
        const items: Array<Record<string, unknown>> = []
        for (let i = 1; i <= 130; i += 1) {
          const hairLength = i % 2 === 1 ? '短发' : '长发'
          const section = i % 3 === 0 ? '造型氛围' : '正脸参考'
          const hairstyle = i % 5 === 0 ? '空气刘海' : '标准基础款'
          items.push(
            mk({
              id: `p-${String(i).padStart(3, '0')}`,
              sourceId: portraitSource.id,
              name: `人像 ${i}`,
              category: 'portrait',
              thumb: `https://assets.shoot.test/portraits/p-${i}-thumb.jpg`,
              full: `https://assets.shoot.test/portraits/p-${i}-full.png`,
              tags: ['人像', section, hairLength, hairstyle],
              facets: { hairLength: [hairLength], section: [section], hairstyle: [hairstyle] },
            }),
          )
        }
        for (let i = 1; i <= 30; i += 1) {
          const category = i % 2 === 0 ? '春季穿搭' : '夏季穿搭'
          items.push(
            mk({
              id: `o-${String(i).padStart(3, '0')}`,
              sourceId: outfitSource.id,
              name: i % 5 === 0 ? `象牙白针织衫 ${i}` : `日常穿搭 ${i}`,
              category: 'outfit',
              thumb: `https://assets.shoot.test/outfits/o-${i}-thumb.jpg`,
              full: `https://assets.shoot.test/outfits/o-${i}-full.png`,
              author: 'あぎ / ギア (@giaaibusi)',
              license: 'AI-Reference-Only',
              licenseUrl: 'https://ai-costume-gallery.pages.dev/',
              sourceUrl: `https://ai-costume-gallery.pages.dev/#o-${i}`,
              tags: ['服装', category, 'ギア 写实', i % 5 === 0 ? 'ivory knit' : 'casual'],
              facets: { category: [category], origin: ['ギア 写实'] },
            }),
          )
        }
        for (let i = 1; i <= 20; i += 1) {
          const angle = i % 2 === 0 ? '侧面' : '正面'
          items.push(
            mk({
              id: `s-${String(i).padStart(3, '0')}`,
              sourceId: portraitSource.id,
              name: `站姿・S形站姿 ${i}（${angle}）`,
              category: 'pose',
              thumb: `https://assets.shoot.test/poses/s-${i}-thumb.jpg`,
              full: `https://assets.shoot.test/poses/s-${i}-full.png`,
              tags: ['姿势', '站姿', angle, '全身单人・标准系'],
              facets: { angle: [angle], system: ['全身单人・标准系'], poseType: ['站姿'] },
            }),
          )
        }
        mock.state.shootIndex = { ...base, items: items as unknown as typeof base.items }
      },
    })
    const root = page.locator('[data-page="/shoot"]')
    await root.getByRole('button', { name: '选人像' }).click()
    const drawer = page.getByRole('dialog', { name: '素材库' })
    await drawer.locator('[data-asset-card]').first().waitFor()

    // First page only, with total/shown counts.
    await expect(drawer.locator('[data-asset-card]').count()).resolves.toBe(60)
    await expect(drawer.locator('[data-asset-count]').innerText()).resolves.toBe('共 130 条 / 已显示 60 条')
    expect(await drawer.locator('[data-asset-card="p-130"]').count()).toBe(0)

    // Secondary categories come from the real facet fields and show counts.
    const shortChip = drawer.locator('[data-facet-dim="hairLength"][data-facet-value="短发"]')
    await expect(shortChip.innerText()).resolves.toContain('短发')
    await expect(shortChip.innerText()).resolves.toContain('65')
    await expect(drawer.locator('[data-facet-dim="section"][data-facet-value="造型氛围"]').innerText()).resolves.toContain('43')
    await shortChip.click()
    await expect(drawer.locator('[data-asset-count]').innerText()).resolves.toBe('共 65 条 / 已显示 60 条')
    expect(await drawer.locator('[data-asset-card="p-001"]').count()).toBe(1)
    expect(await drawer.locator('[data-asset-card="p-002"]').count()).toBe(0)

    // Search stacks on top of the selected secondary category (Chinese hairstyle name).
    await drawer.getByLabel('搜索素材').fill('空气刘海')
    await expect(drawer.locator('[data-asset-count]').innerText()).resolves.toBe('共 13 条 / 已显示 13 条')
    expect(await drawer.locator('[data-asset-card="p-005"]').count()).toBe(1)
    expect(await drawer.locator('[data-asset-card="p-010"]').count()).toBe(0)

    // Clear search and facet, then scroll near the bottom to load the next batch.
    await drawer.getByLabel('搜索素材').fill('')
    await drawer.locator('[data-facet-all]').click()
    await expect(drawer.locator('[data-asset-count]').innerText()).resolves.toBe('共 130 条 / 已显示 60 条')
    await drawer.locator('[data-load-more]').scrollIntoViewIfNeeded()
    await expect.poll(() => drawer.locator('[data-asset-count]').innerText()).toBe('共 130 条 / 已显示 120 条')
    await drawer.locator('[data-load-more]').scrollIntoViewIfNeeded()
    await expect.poll(() => drawer.locator('[data-asset-count]').innerText()).toBe('共 130 条 / 已显示 130 条')
    expect(await drawer.locator('[data-asset-card="p-130"]').count()).toBe(1)
    await expectVisualRules(page, 'shoot catalog facets and paging light', AXIS_STRIP_ALLOW)
    await app.screenshot('shoot-catalog-facets-light')

    // Outfit axis: source + category facets and English keyword search.
    await drawer.locator('[data-drawer-axis="outfit"]').click()
    await expect(drawer.locator('[data-facet-dim="origin"][data-facet-value="ギア 写实"]').innerText()).resolves.toContain('30')
    await expect(drawer.locator('[data-facet-dim="category"][data-facet-value="春季穿搭"]').innerText()).resolves.toContain('15')
    await drawer.getByLabel('搜索素材').fill('ivory knit')
    await expect(drawer.locator('[data-asset-count]').innerText()).resolves.toBe('共 6 条 / 已显示 6 条')
    await expect(drawer.locator('[data-asset-credit="o-005"]').innerText()).resolves.toContain('あぎ / ギア (@giaaibusi)')
    await expect(drawer.locator('[data-asset-credit="o-005"]').innerText()).resolves.toContain('AI-Reference-Only')
    await drawer.getByLabel('搜索素材').fill('')

    // Pose axis: angle/system/poseType facets and Chinese description search.
    await drawer.locator('[data-drawer-axis="pose"]').click()
    await expect(drawer.locator('[data-facet-dim="angle"][data-facet-value="侧面"]').innerText()).resolves.toContain('10')
    await expect(drawer.locator('[data-facet-dim="poseType"][data-facet-value="站姿"]').innerText()).resolves.toContain('20')
    await drawer.getByLabel('搜索素材').fill('S形站姿')
    await expect(drawer.locator('[data-asset-count]').innerText()).resolves.toBe('共 20 条 / 已显示 20 条')
    await drawer.locator('[data-facet-dim="angle"][data-facet-value="侧面"]').click()
    await expect(drawer.locator('[data-asset-count]').innerText()).resolves.toBe('共 10 条 / 已显示 10 条')
    await drawer.getByRole('button', { name: '选好了' }).click()
    await expect.poll(() => drawer.count()).toBe(0)
  })

  it('explains the bundled 26-entry offline fallback and retries with force', async () => {
    const page = await openShoot(app, {
      theme: 'light',
      seed: () => {
        window.__mock.state.shootIndexStale = true
        window.__mock.state.shootIndexFallback = 'bundled'
      },
    })
    const root = page.locator('[data-page="/shoot"]')
    await root.getByRole('button', { name: '选人像' }).click()
    const drawer = page.getByRole('dialog', { name: '素材库' })
    const notice = drawer.locator('[data-bundled-notice]')
    await notice.waitFor()
    await expect(notice.innerText()).resolves.toContain('随包自带的 26 条兜底素材')
    await expect(notice.innerText()).resolves.toContain('不代表素材库只有这么多')
    await expect(notice.innerText()).resolves.toContain('素材列表可能过期')
    // Not a blank screen: the bundled entries still render.
    expect(await drawer.locator('[data-asset-card]').count()).toBeGreaterThan(0)

    await page.evaluate(() => {
      window.__mock.state.shootIndexStale = false
      window.__mock.state.shootIndexFallback = undefined
    })
    await notice.getByRole('button', { name: '重试' }).click()
    await expect.poll(() => notice.count()).toBe(0)
    const calls = await app.calls<{ force?: boolean }>('shoot:asset-index')
    expect(calls.at(-1)).toEqual({ force: true })
  })

  it('offers the CC0 offline pack switch, download, pause/cancel, size limit and clear in 设置 › 功能 › 出片', async () => {
    const page = await app.open({
      scenario: 'ready',
      route: '/settings',
      theme: 'light',
      settings: { shootEnabled: true, shootOfflinePackEnabled: false, shootMirrorLimitMb: 512 },
    })
    await page.getByRole('navigation', { name: '设置分区' }).getByRole('button', { name: '功能' }).click()
    const root = page.locator('[data-page="/settings"]')
    const toggle = root.getByRole('switch', { name: '离线包（CC0 素材离线可用）' })
    await toggle.waitFor()
    const start = root.locator('[data-mirror-start]')
    await start.waitFor()
    expect(await start.isDisabled()).toBe(true)

    await toggle.click()
    await expect.poll(() => page.evaluate(() => window.__mock.state.settings.shootOfflinePackEnabled)).toBe(true)
    expect(await start.isDisabled()).toBe(false)
    await root
      .locator('[data-mirror-count]')
      .getByText(/已下载 0 \/ 1,556 条/)
      .waitFor()

    // One-click download enters running; pause leaves it paused.
    await start.click()
    await expect.poll(() => app.calls('shoot:mirror-start').then((calls) => calls.length)).toBe(1)
    await expect.poll(() => root.locator('[data-mirror-controls]').getAttribute('data-mirror-state')).toBe('running')
    await root.locator('[data-mirror-pause]').click()
    await expect.poll(() => root.locator('[data-mirror-controls]').getAttribute('data-mirror-state')).toBe('paused')
    await expect.poll(() => app.calls('shoot:mirror-pause').then((calls) => calls.length)).toBe(1)
    await root.locator('[data-mirror-resume]').waitFor()
    await root.locator('[data-mirror-cancel]').click()
    await expect.poll(() => root.locator('[data-mirror-controls]').getAttribute('data-mirror-state')).toBe('idle')

    // Completed pack shows downloaded count and disk usage; clearing asks once and clears.
    await page.evaluate(() => {
      const current = window.__mock.state.shootMirror
      if (!current) throw new Error('missing mock mirror state')
      window.__mock.state.shootMirror = {
        ...current,
        state: 'done',
        downloaded: 1556,
        total: 1556,
        downloadedFiles: 3112,
        bytes: 248_500_000,
        catalogSaved: true,
        sources: current.sources.map((source) => ({ ...source, downloaded: source.total })),
      }
    })
    await expect.poll(() => root.locator('[data-mirror-count]').getAttribute('data-mirror-count')).toBe('1556')
    await root.getByText(/已下载 1,556 \/ 1,556 条/).waitFor()
    expect(await root.locator('[data-mirror-bytes]').innerText()).toContain('237 MB')

    const limit = root.getByLabel('离线包体积上限（MB）')
    await limit.fill('1024')
    await limit.blur()
    await expect
      .poll(() =>
        app.calls<Partial<Record<string, unknown>>>('settings:update').then((calls) => calls.some((c) => c['shootMirrorLimitMb'] === 1024)),
      )
      .toBe(true)

    await root.locator('[data-mirror-clear]').click()
    const confirm = page.getByRole('dialog', { name: '清理离线包？' })
    await confirm.getByRole('button', { name: '清理' }).click()
    await expect.poll(() => app.calls('shoot:mirror-clear').then((calls) => calls.length)).toBe(1)
    await expect.poll(() => root.locator('[data-mirror-count]').getAttribute('data-mirror-count')).toBe('0')
    await expectVisualRules(page, 'settings shoot offline pack light')
    await app.screenshot('shoot-offline-settings-light')
  })

  it('marks CC0 mirrored items 离线包内 and other sources 需联网, including during the offline fallback notice', async () => {
    const page = await openShoot(app, {
      theme: 'light',
      seed: () => {
        const mock = window.__mock
        mock.state.shootIndexStale = true
        mock.state.shootIndexFallback = 'offline'
        const mirrored = mock.state.shootIndex.items.find((item) => item.id === 'anhao-portrait-001')
        if (mirrored) mirrored.offlinePack = true
        const other = mock.state.shootIndex.items.find((item) => item.id === 'anhao-portrait-002')
        if (other) other.offlinePack = false
      },
    })
    const root = page.locator('[data-page="/shoot"]')
    await root.getByRole('button', { name: '选人像' }).click()
    const drawer = page.getByRole('dialog', { name: '素材库' })
    const offsetNotice = drawer.locator('[data-offline-fallback]')
    await offsetNotice.waitFor()
    expect(await offsetNotice.innerText()).toContain('正在使用本机离线包')
    expect(await offsetNotice.innerText()).toContain('1,556')

    const offlineCard = drawer.locator('[data-asset-card="anhao-portrait-001"]')
    await expect.poll(() => offlineCard.getAttribute('data-asset-offline')).toBe('offline')
    expect(await offlineCard.locator('[data-asset-offline-badge]').innerText()).toBe('离线包内')
    const onlineCard = drawer.locator('[data-asset-card="anhao-portrait-002"]')
    await expect.poll(() => onlineCard.getAttribute('data-asset-offline')).toBe('online')
    expect(await onlineCard.locator('[data-asset-offline-badge]').innerText()).toBe('需联网')
    await expectVisualRules(page, 'shoot drawer offline badges light', AXIS_STRIP_ALLOW)
    await app.screenshot('shoot-drawer-offline-badges-light')

    await drawer.locator('[data-drawer-axis="outfit"]').click()
    const outfitCard = drawer.locator('[data-asset-card="curated-outfit-001"]')
    await outfitCard.waitFor()
    await expect.poll(() => outfitCard.getAttribute('data-asset-offline')).toBe('online')
    expect(await outfitCard.locator('[data-asset-offline-badge]').innerText()).toBe('需联网')
  })
})
