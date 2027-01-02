import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { CONFIG_SEEDS } from '@main/services/account/config'
import { openAccountDb, type AccountDatabase } from '@main/services/account/db'
import { useTempDir } from '@test/helpers/tempDir'

const tempDir = useTempDir('moss-account-db-')

function tinyPng(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0)
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  return bytes
}

function accountDir(): string {
  return join(tempDir(), 'account')
}

describe('local account database', () => {
  it('creates tables and writes the seed config, owner flag and guide on first open', () => {
    const db = openAccountDb({ accountDir: accountDir(), now: () => 1000 })
    try {
      expect(db.file).toBe(join(accountDir(), 'account.db'))
      expect(existsSync(db.file)).toBe(true)
      expect(db.isOwner()).toBe(true)
      const config = db.listConfig()
      expect(config.map((row) => row.key)).toEqual(CONFIG_SEEDS.map((seed) => seed.key))
      expect(config.find((row) => row.key === 'smtp.host')).toMatchObject({ value: 'smtp.qq.com' })
      expect(config.find((row) => row.key === 'smtp.port')).toMatchObject({ value: '465' })
      expect(config.find((row) => row.key === 'smtp.secure')).toMatchObject({ value: 'true' })
      expect(config.find((row) => row.key === 'code.ttlMinutes')).toMatchObject({ value: '10' })
      expect(config.find((row) => row.key === 'code.length')).toMatchObject({ value: '6' })
      for (const key of ['smtp.user', 'smtp.pass', 'smtp.from', 'admin.emails']) {
        expect(config.find((row) => row.key === key)?.value).toBe('待填写')
      }

      const guide = db.listGuide()
      expect(guide).toHaveLength(1)
      expect(guide[0]).toMatchObject({ id: 'guide-default', title: '登录与首次出片引导', enabled: false, imagePath: null })
      expect(guide[0]?.description).toContain('怎么登录')
    } finally {
      db.close()
    }
  })

  it('is idempotent across reopens and preserves edits and users', () => {
    const dir = accountDir()
    const first = openAccountDb({ accountDir: dir, now: () => 1000 })
    first.saveConfig('smtp.user', 'owner@example.com')
    first.saveConfig('admin.emails', 'owner@example.com')
    first.ensureUser('friend@example.com', 1000)
    first.updateUser('friend@example.com', {
      status: 'active',
      projectId: 'user-friend-1',
      machineCode: 'M1',
      activatedAt: 10,
      lastLogin: 20,
    })
    first.saveGuide({ id: 'guide-default', title: '改过的标题', description: '说明', enabled: false })
    first.close()

    const second = openAccountDb({ accountDir: dir, now: () => 2000 })
    try {
      expect(second.listConfig().filter((row) => row.key === 'smtp.user')).toEqual([
        expect.objectContaining({ value: 'owner@example.com' }),
      ])
      expect(second.listConfig()).toHaveLength(CONFIG_SEEDS.length)
      expect(second.findUser('friend@example.com')).toMatchObject({ status: 'active', projectId: 'user-friend-1', machineCode: 'M1' })
      expect(second.listGuide()).toHaveLength(1)
      expect(second.listGuide()[0]).toMatchObject({ title: '改过的标题', enabled: false })
      expect(second.isOwner()).toBe(true)
    } finally {
      second.close()
    }
  })

  it('migrates an existing database by restoring missing seeds without overwriting custom values', () => {
    const dir = accountDir()
    const first = openAccountDb({ accountDir: dir, now: () => 1000 })
    first.saveConfig('smtp.host', 'smtp.custom.example')
    first.connection.prepare('DELETE FROM config WHERE key = ?').run('admin.emails')
    first.connection.prepare('DELETE FROM account_meta WHERE key = ?').run('owner')
    first.close()

    const second = openAccountDb({ accountDir: dir, now: () => 2000 })
    try {
      expect(second.isOwner()).toBe(true)
      expect(second.listConfig().find((row) => row.key === 'smtp.host')?.value).toBe('smtp.custom.example')
      expect(second.listConfig().find((row) => row.key === 'admin.emails')?.value).toBe('待填写')
      expect(second.listConfig()).toHaveLength(CONFIG_SEEDS.length)
    } finally {
      second.close()
    }
  })

  it('migrates an untouched enabled default guide seed to disabled while keeping a customized record enabled', () => {
    const dir = accountDir()
    const first = openAccountDb({ accountDir: dir, now: () => 1000 })
    first.connection.prepare("UPDATE guide SET enabled = 1, updated_at = created_at WHERE id = 'guide-default'").run()
    first.connection.prepare("UPDATE account_meta SET value = '2' WHERE key = 'schema.version'").run()
    first.close()
    const second = openAccountDb({ accountDir: dir, now: () => 2000 })
    try {
      expect(second.meta('schema.version')).toBe('3')
      expect(second.listGuide()[0]).toMatchObject({ id: 'guide-default', enabled: false })
    } finally {
      second.close()
    }

    const custom = openAccountDb({ accountDir: dir, now: () => 3000 })
    custom.saveGuide({ id: 'guide-default', title: '自己改过', description: '保留', enabled: true })
    custom.connection.prepare("UPDATE account_meta SET value = '2' WHERE key = 'schema.version'").run()
    custom.close()
    const third = openAccountDb({ accountDir: dir, now: () => 4000 })
    try {
      expect(third.listGuide()[0]).toMatchObject({ title: '自己改过', enabled: true })
    } finally {
      third.close()
    }
  })

  it('keeps a customized guide enabled during the v3 migration even when its timestamps are equal', () => {
    const dir = join(tempDir(), 'same-clock-account')
    const first = openAccountDb({ accountDir: dir, now: () => 1000 })
    first.saveGuide({ id: 'guide-default', title: '同一毫秒改过', description: '保留', enabled: true })
    // Force the column timestamps to collide, as an edit in the same instant would.
    first.connection.prepare("UPDATE guide SET created_at = updated_at WHERE id = 'guide-default'").run()
    first.connection.prepare("UPDATE account_meta SET value = '2' WHERE key = 'schema.version'").run()
    first.close()
    const migrated = openAccountDb({ accountDir: dir, now: () => 2000 })
    try {
      expect(migrated.meta('schema.version')).toBe('3')
      expect(migrated.listGuide()[0]).toMatchObject({ title: '同一毫秒改过', description: '保留', enabled: true })
    } finally {
      migrated.close()
    }
  })

  it('seeds the guide image by copying the source into the account guide folder and reading its metadata', () => {
    const dir = accountDir()
    const source = join(tempDir(), 'onboarding.png')
    writeFileSync(source, tinyPng(1080, 5189))
    const db = openAccountDb({ accountDir: dir, now: () => 3000, seedGuideImage: source })
    try {
      const guide = db.listGuide()[0]!
      expect(guide.imagePath).toBe(join(dir, 'guide', 'mossstudio-onboarding-guide.png'))
      expect(existsSync(guide.imagePath!)).toBe(true)
      expect(guide).toMatchObject({
        imageName: 'mossstudio-onboarding-guide.png',
        imageWidth: 1080,
        imageHeight: 5189,
        imageSize: 24,
        imageUpdatedAt: 3000,
      })
    } finally {
      db.close()
    }
  })

  it('reads and writes users with status, project, machine code and timestamps', () => {
    const db = openAccountDb({ accountDir: accountDir(), now: () => 1000 })
    try {
      expect(db.listUsers()).toEqual([])
      const pending = db.ensureUser('NewUser@Example.com', 111)
      expect(pending).toMatchObject({
        email: 'newuser@example.com',
        status: 'pending',
        projectId: '',
        machineCode: '',
        activatedAt: null,
        lastLogin: null,
      })
      expect(db.ensureUser('newuser@example.com', 222).createdAt).toBe(111)
      db.updateUser('newuser@example.com', {
        status: 'active',
        projectId: 'user-newuser-12345678',
        machineCode: 'MACHINE-1',
        activatedAt: 333,
        lastLogin: 444,
      })
      expect(db.findUser('newuser@example.com')).toMatchObject({
        status: 'active',
        projectId: 'user-newuser-12345678',
        machineCode: 'MACHINE-1',
        activatedAt: 333,
        lastLogin: 444,
      })
      db.ensureUser('other@example.com', 555)
      db.updateUser('other@example.com', { status: 'disabled' })
      expect(db.listUsers().map((user) => user.email)).toEqual(['newuser@example.com', 'other@example.com'])
      expect(db.listUsers().find((user) => user.email === 'other@example.com')?.status).toBe('disabled')
    } finally {
      db.close()
    }
  })

  it('updates existing config values in place and inserts new keys', () => {
    const db: AccountDatabase = openAccountDb({ accountDir: accountDir(), now: () => 1000 })
    try {
      db.saveConfig('smtp.host', 'smtp.changed.example')
      expect(db.listConfig()).toHaveLength(CONFIG_SEEDS.length)
      expect(db.listConfig().find((row) => row.key === 'smtp.host')).toMatchObject({
        value: 'smtp.changed.example',
        description: 'QQ 邮箱 SMTP 服务器地址',
      })
      db.saveConfig('custom.key', 'custom-value')
      expect(db.listConfig().find((row) => row.key === 'custom.key')).toMatchObject({ value: 'custom-value', description: '' })
    } finally {
      db.close()
    }
  })

  it('upgrades an existing v1 database to the allowlist schema without losing rows', () => {
    const dir = accountDir()
    mkdirSync(dir, { recursive: true })
    const legacy = new DatabaseSync(join(dir, 'account.db'))
    legacy.exec(`
      CREATE TABLE account_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE users (
        email TEXT PRIMARY KEY,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'disabled')),
        project_id TEXT NOT NULL DEFAULT '',
        machine_code TEXT NOT NULL DEFAULT '',
        activated_at INTEGER,
        last_login INTEGER,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE guide (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        image_path TEXT NOT NULL DEFAULT '',
        image_name TEXT NOT NULL DEFAULT '',
        image_width INTEGER,
        image_height INTEGER,
        image_size INTEGER,
        image_updated_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO account_meta (key, value) VALUES ('owner', '1');
      INSERT INTO users (email, status, project_id, machine_code, activated_at, last_login, created_at)
        VALUES ('old@example.com', 'active', 'user-old-12345678', 'M1', 10, 20, 5);
      INSERT INTO config (key, value, description, updated_at) VALUES ('smtp.user', 'old@qq.com', '', 5);
    `)
    legacy.close()

    const db = openAccountDb({ accountDir: dir, now: () => 3000 })
    try {
      expect(db.meta('schema.version')).toBe('3')
      expect(db.findUser('old@example.com')).toMatchObject({ status: 'active', projectId: 'user-old-12345678', lastLogin: 20 })
      expect(db.getConfigText('smtp.user')).toBe('old@qq.com')
      expect(db.listAllowedUsers()).toEqual([])
      db.saveAllowedUser('new@example.com', { note: '同事', enabled: true }, 3000)
      expect(db.listAllowedUsers()).toHaveLength(1)
      expect(db.isOwner()).toBe(true)
    } finally {
      db.close()
    }
  })

  it('stores whitelist entries with note, enabled flag and timestamps', () => {
    const db = openAccountDb({ accountDir: accountDir(), now: () => 1000 })
    try {
      expect(db.listAllowedUsers()).toEqual([])
      const saved = db.saveAllowedUser('Friend@Example.com', { note: '同事', enabled: true }, 1000)
      expect(saved).toEqual({ email: 'friend@example.com', note: '同事', enabled: true, createdAt: 1000, updatedAt: 1000 })
      const edited = db.saveAllowedUser('friend@example.com', { note: '老同学' }, 2000)
      expect(edited).toMatchObject({ note: '老同学', enabled: true, createdAt: 1000, updatedAt: 2000 })
      const paused = db.saveAllowedUser('friend@example.com', { enabled: false }, 3000)
      expect(paused).toMatchObject({ note: '老同学', enabled: false, updatedAt: 3000 })
      expect(db.listAllowedUsers()).toHaveLength(1)
      expect(db.deleteAllowedUser('friend@example.com')).toBe(true)
      expect(db.deleteAllowedUser('friend@example.com')).toBe(false)
      expect(db.listAllowedUsers()).toEqual([])
    } finally {
      db.close()
    }
  })

  it('creates and updates guide records and their image metadata', () => {
    const db = openAccountDb({ accountDir: accountDir(), now: () => 1000 })
    try {
      const created = db.saveGuide({ id: null, title: '第二条', description: '说明', enabled: false })
      expect(created).toMatchObject({ title: '第二条', description: '说明', enabled: false, imagePath: null })
      expect(db.listGuide()).toHaveLength(2)
      const updated = db.saveGuide({ id: created.id, title: '改标题', description: '改说明', enabled: true })
      expect(updated).toMatchObject({ id: created.id, title: '改标题', description: '改说明', enabled: true })
      const imagePath = join(db.guideDir, 'guide-5000.png')
      mkdirSync(db.guideDir, { recursive: true })
      writeFileSync(imagePath, tinyPng(640, 480))
      const withImage = db.setGuideImage(created.id, {
        path: imagePath,
        name: 'chosen.png',
        width: 640,
        height: 480,
        size: 24,
        updatedAt: 5000,
      })
      expect(withImage).toMatchObject({
        imagePath,
        imageName: 'chosen.png',
        imageWidth: 640,
        imageHeight: 480,
        imageSize: 24,
        imageUpdatedAt: 5000,
      })
    } finally {
      db.close()
    }
  })
})
