import { existsSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAccountDb } from '@main/services/account/db'
import { AccountService } from '@main/services/account/service'
import { useTempDataRoot } from '@test/helpers/tempDir'

const dataRoot = useTempDataRoot()

function png(width: number, height: number, extraBytes = 0): Buffer {
  const bytes = Buffer.alloc(24 + extraBytes)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0)
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  return bytes
}

function setup(options: { owner?: boolean } = {}) {
  const accountDir = join(dataRoot(), 'account')
  if (options.owner === false) {
    const db = openAccountDb({ accountDir })
    db.setMeta('owner', '0')
    db.saveConfig('smtp.host', 'smtp.example.com')
    db.saveConfig('smtp.port', '465')
    db.saveConfig('smtp.secure', 'true')
    db.saveConfig('smtp.user', 'sender@example.com')
    db.saveConfig('smtp.pass', 'auth-code-secret')
    db.saveConfig('smtp.from', 'sender@example.com')
    db.saveConfig('admin.emails', 'admin@example.com')
    db.close()
  }
  const sent: Array<{ to: string; code: string; ttlMinutes: number }> = []
  let now = Date.parse('2026-12-31T12:00:00.000Z')
  const serviceFor = (machine = 'MACHINE-TEST') =>
    new AccountService({
      accountDir: () => accountDir,
      machine: () => machine,
      now: () => now,
      codes: { now: () => now, digit: () => 7, cooldownSeconds: 0 },
      sendMail: async (_smtp, input) => {
        sent.push(input)
      },
    })
  return {
    accountDir,
    sent,
    service: serviceFor(),
    serviceFor,
    advance: (ms: number) => {
      now += ms
    },
  }
}

describe('local account service: login, projects and admin backend', () => {
  it('opens the admin page as local owner without login, and explains missing SMTP config', async () => {
    const { service } = setup()
    const status = await service.status()
    expect(status).toMatchObject({ authenticated: false, owner: true, isAdmin: true })
    expect(status.configError).toContain('尚未完成发件配置')
    expect(status.configError).toContain('管理页「系统配置」')

    expect(await service.adminListUsers()).toEqual([])
    const config = await service.adminGetConfig()
    expect(config.find((entry) => entry.key === 'smtp.host')).toMatchObject({ value: 'smtp.qq.com', configured: true })
    expect(config.find((entry) => entry.key === 'smtp.pass')).toMatchObject({ value: '', configured: false, sensitive: true })
    await expect(service.startLogin({ email: 'user@example.com' })).rejects.toMatchObject({ code: 'E_ACCOUNT_CONFIG' })
  })

  it('walks a new user through code login, activation, one-person-one-project and auto-login', async () => {
    const { sent, service, serviceFor, accountDir } = setup()
    await service.adminSaveConfig({ key: 'smtp.user', value: 'sender@example.com' })
    await service.adminSaveConfig({ key: 'smtp.pass', value: 'auth-code-secret' })
    await service.adminSaveConfig({ key: 'smtp.from', value: 'sender@example.com' })
    await service.adminSaveConfig({ key: 'admin.emails', value: 'admin@example.com' })
    const masked = await service.adminSaveConfig({ key: 'smtp.pass', value: '' })
    const pass = masked.find((entry) => entry.key === 'smtp.pass')
    expect(pass).toMatchObject({ value: '', configured: true })
    expect(pass?.maskedValue).toMatch(/^•+$/)

    const started = await service.startLogin({ email: 'NewUser@Example.com' })
    expect(started).toMatchObject({ email: 'newuser@example.com', codeLength: 6, ttlMinutes: 10 })
    expect(sent).toHaveLength(1)
    expect(sent[0]?.to).toBe('newuser@example.com')
    expect(sent[0]?.code).toBe('777777')

    const checkDb = openAccountDb({ accountDir })
    try {
      expect(checkDb.findUser('newuser@example.com')).toMatchObject({ status: 'pending' })
    } finally {
      checkDb.close()
    }

    await expect(service.verifyLogin({ email: 'newuser@example.com', code: '000000' })).rejects.toMatchObject({ code: 'E_CODE' })
    const session = await service.verifyLogin({ email: 'newuser@example.com', code: sent[0]!.code })
    expect(session).toMatchObject({
      authenticated: true,
      email: 'newuser@example.com',
      owner: true,
      isAdmin: false,
      machineCode: 'MACHINE-TEST',
    })
    expect(session.projectId).toMatch(/^user-newuser-[0-9a-f]{8}$/)
    expect(existsSync(join(dataRoot(), 'projects', session.projectId!, 'project.json'))).toBe(true)

    const db = openAccountDb({ accountDir })
    try {
      const user = db.findUser('newuser@example.com')
      expect(user).toMatchObject({ status: 'active', projectId: session.projectId, machineCode: 'MACHINE-TEST' })
      expect(typeof user?.activatedAt).toBe('number')
      expect(typeof user?.lastLogin).toBe('number')
    } finally {
      db.close()
    }

    expect(await service.status()).toMatchObject({ authenticated: true, email: 'newuser@example.com', projectId: session.projectId })
    expect((await serviceFor('OTHER-MACHINE').status()).authenticated).toBe(false)
    await service.logout()
    expect((await service.status()).authenticated).toBe(false)
  })

  it('edits config and guide content locally and replaces the guide image file', async () => {
    const { service, accountDir } = setup()
    await service.adminSaveConfig({ key: 'smtp.user', value: 'sender@example.com' })
    await service.adminSaveConfig({ key: 'smtp.pass', value: 'auth-code-secret' })
    await service.adminSaveConfig({ key: 'admin.emails', value: 'admin@example.com' })

    // Blank sensitive value keeps the stored secret.
    const config = await service.adminSaveConfig({ key: 'smtp.pass', value: '' })
    expect(config.find((entry) => entry.key === 'smtp.pass')).toMatchObject({ configured: true, value: '' })

    const guides = await service.adminListGuide()
    expect(guides).toHaveLength(1)
    expect(guides[0]).toMatchObject({ recordId: 'guide-default', title: '登录与首次出片引导', enabled: true, imagePath: null })

    const created = await service.adminSaveGuide({ recordId: null, title: '第二条引导', description: '照着做', enabled: true })
    const firstImage = join(dataRoot(), 'guide-1.png')
    writeFileSync(firstImage, png(640, 480, 10))
    const uploaded = await service.adminUploadGuide({ recordId: created.recordId, path: firstImage })
    expect(uploaded.imagePath).toBeTruthy()
    expect(basename(uploaded.imagePath!)).toMatch(/^guide-\d+-[0-9a-f]{8}\.png$/)
    expect(dirname(uploaded.imagePath!)).toBe(join(accountDir, 'guide'))
    expect(uploaded).toMatchObject({ imageName: 'guide-1.png', imageWidth: 640, imageHeight: 480, imageSize: 34 })
    expect(existsSync(uploaded.imagePath!)).toBe(true)

    // Uploading a replacement removes the previous guide image.
    const secondImage = join(dataRoot(), 'guide-2.png')
    writeFileSync(secondImage, png(800, 600))
    const replaced = await service.adminUploadGuide({ recordId: created.recordId, path: secondImage })
    expect(replaced.imagePath).not.toBe(uploaded.imagePath)
    expect(existsSync(replaced.imagePath!)).toBe(true)
    expect(existsSync(uploaded.imagePath!)).toBe(false)
    expect(replaced).toMatchObject({ imageName: 'guide-2.png', imageWidth: 800, imageHeight: 600, imageSize: 24 })

    const edited = await service.adminSaveGuide({ recordId: created.recordId, title: '新标题', description: '改过', enabled: false })
    expect(edited).toMatchObject({ title: '新标题', description: '改过', enabled: false, imagePath: replaced.imagePath })
    expect(await service.adminListGuide()).toHaveLength(2)
  })

  it('lets the local owner enter without signing in and replaces that session on email login', async () => {
    const { service, sent } = setup()
    const local = await service.useLocalOwner()
    expect(local).toMatchObject({
      authenticated: true,
      email: null,
      owner: true,
      isAdmin: true,
      projectId: 'owner-local',
      machineCode: 'MACHINE-TEST',
    })
    expect(existsSync(join(dataRoot(), 'projects', 'owner-local', 'project.json'))).toBe(true)
    expect(await service.status()).toMatchObject({ authenticated: true, owner: true, isAdmin: true, projectId: 'owner-local' })
    expect(await service.adminGetConfig()).not.toHaveLength(0)

    await service.adminSaveConfig({ key: 'smtp.user', value: 'sender@example.com' })
    await service.adminSaveConfig({ key: 'smtp.pass', value: 'auth-code-secret' })
    await service.adminSaveConfig({ key: 'admin.emails', value: 'owner@example.com' })
    await service.startLogin({ email: 'owner@example.com' })
    const emailSession = await service.verifyLogin({ email: 'owner@example.com', code: sent.at(-1)!.code })
    expect(emailSession).toMatchObject({ authenticated: true, email: 'owner@example.com', owner: true, isAdmin: true })
    await service.logout()
    expect(await service.status()).toMatchObject({ authenticated: false, owner: true, isAdmin: true })
  })

  it('grants admin to the local no-login session without any admin email', async () => {
    const { service } = setup()
    const local = await service.useLocalOwner()
    expect(local).toMatchObject({ authenticated: true, email: null, owner: true, isAdmin: true })
    expect(await service.adminListUsers()).toEqual([])
    expect(await service.adminGetConfig()).not.toHaveLength(0)
  })

  it('keeps admin calls closed to ordinary email accounts on the owner machine', async () => {
    const { sent, service } = setup()
    await service.adminSaveConfig({ key: 'smtp.user', value: 'sender@example.com' })
    await service.adminSaveConfig({ key: 'smtp.pass', value: 'auth-code-secret' })
    await service.adminSaveConfig({ key: 'smtp.from', value: 'sender@example.com' })
    await service.adminSaveConfig({ key: 'admin.emails', value: 'admin@example.com' })
    await service.startLogin({ email: 'other@example.com' })
    const session = await service.verifyLogin({ email: 'other@example.com', code: sent.at(-1)!.code })
    expect(session).toMatchObject({ authenticated: true, email: 'other@example.com', owner: true, isAdmin: false })
    await expect(service.adminListUsers()).rejects.toMatchObject({ code: 'E_FORBIDDEN' })
    await expect(service.adminGetConfig()).rejects.toMatchObject({ code: 'E_FORBIDDEN' })
    await expect(service.adminSaveConfig({ key: 'smtp.host', value: 'evil.example.com' })).rejects.toMatchObject({
      code: 'E_FORBIDDEN',
    })
  })

  it('keeps admin calls closed to non-admin accounts when the local owner flag is off', async () => {
    const { sent, service } = setup({ owner: false })
    const anonymous = await service.status()
    expect(anonymous).toMatchObject({ authenticated: false, owner: false, isAdmin: false })
    await expect(service.useLocalOwner()).rejects.toMatchObject({ code: 'E_FORBIDDEN' })
    await expect(service.adminListUsers()).rejects.toMatchObject({ code: 'E_FORBIDDEN' })

    await service.startLogin({ email: 'admin@example.com' })
    const adminSession = await service.verifyLogin({ email: 'admin@example.com', code: sent.at(-1)!.code })
    expect(adminSession).toMatchObject({ authenticated: true, owner: false, isAdmin: true })
    expect(await service.adminListUsers()).toHaveLength(1)

    await service.logout()
    await service.startLogin({ email: 'other@example.com' })
    const otherSession = await service.verifyLogin({ email: 'other@example.com', code: sent.at(-1)!.code })
    expect(otherSession).toMatchObject({ authenticated: true, owner: false, isAdmin: false })
    await expect(service.adminListUsers()).rejects.toMatchObject({ code: 'E_FORBIDDEN' })
  })

  it('refuses disabled accounts and reports a readable missing-config error', async () => {
    const { service, accountDir } = setup()
    const db = openAccountDb({ accountDir })
    db.ensureUser('blocked@example.com', 1000)
    db.updateUser('blocked@example.com', { status: 'disabled' })
    db.close()
    await expect(service.startLogin({ email: 'blocked@example.com' })).rejects.toMatchObject({ code: 'E_ACCOUNT_CONFIG' })

    await service.adminSaveConfig({ key: 'smtp.user', value: 'sender@example.com' })
    await service.adminSaveConfig({ key: 'smtp.pass', value: 'auth-code-secret' })
    await expect(service.startLogin({ email: 'blocked@example.com' })).rejects.toMatchObject({ code: 'E_ACCOUNT_DISABLED' })
    await expect(service.startLogin({ email: 'not-an-email' })).rejects.toMatchObject({ code: 'E_ACCOUNT_INPUT' })
  })
})
