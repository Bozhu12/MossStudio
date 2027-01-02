/**
 * Local account database (`<data root>/account/account.db`), built on Node's
 * built-in SQLite (node:sqlite): no native build step and no network. Tables:
 * account_meta (owner flag, login session, schema version), users, config,
 * guide, allowed_users (the admin's email whitelist).
 */
import { mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { normalizeEmail, type AccountStatus } from '@shared/account'
import { paths } from '../../lib/paths'
import { CONFIG_SEEDS, getConfigText, type ConfigRecord } from './config'
import { removeGuideImage, SEED_GUIDE_FILE_NAME, seedGuideImage, type GuideImageMeta } from './guide'

export interface UserRecord {
  email: string
  status: AccountStatus
  projectId: string
  machineCode: string
  activatedAt: number | null
  lastLogin: number | null
  createdAt: number
}

export interface AllowedUserRecord {
  email: string
  note: string
  enabled: boolean
  createdAt: number
  updatedAt: number
}

export interface AllowedUserPatch {
  note?: string
  enabled?: boolean
}

export interface GuideRecord {
  id: string
  title: string
  description: string
  enabled: boolean
  imagePath: string | null
  imageName: string | null
  imageWidth: number | null
  imageHeight: number | null
  imageSize: number | null
  imageUpdatedAt: number | null
  createdAt: number
  updatedAt: number
}

export interface UserPatch {
  status?: AccountStatus
  projectId?: string
  machineCode?: string
  activatedAt?: number | null
  lastLogin?: number | null
}

export interface GuideSaveInput {
  id: string | null
  title: string
  description: string
  enabled: boolean
}

export interface AccountDbOptions {
  /** Database file path; defaults to `<data root>/account/account.db`. Tests pass a temp file. */
  file?: string
  /** Folder holding account.db and guide images; defaults to `<data root>/account`. */
  accountDir?: string
  now?: () => number
  /** Source image copied into the guide folder when the guide seed has no image yet. */
  seedGuideImage?: string | null
}

export const GUIDE_SEED = {
  id: 'guide-default',
  title: '登录与首次出片引导',
  description: [
    '【怎么登录】打开 MossStudio，在登录页输入常用邮箱 → 点「发送验证码」→ 去邮箱查收 6 位数字验证码（10 分钟内有效）→ 填进输入框，验证通过后自动登录并进入属于你的专属项目（一人一项目，无需手动新建；换设备用同一邮箱登录即可找回）。',
    '【首次出片三步】① 选素材：在「快速出片」页点开素材库，选择人像、姿势、服装（可多选，姿势可留空），再在「风格」里挑一种画风；② 一键铺开：点生成后，人像 × 姿势 × 服装 × 风格 自动铺开成一批任务，后台排队出图；③ 挑选并导出：点开大图逐张比较，满意的选用或导出，不满意的换组合再铺一批。',
    '【常见问题】验证码收不到：先查垃圾邮件/广告邮件，核对邮箱地址，60 秒后重试，验证码 10 分钟内有效，仍收不到请联系管理员检查发信配置。项目在哪：登录后自动进入专属项目，历史作品在左侧「作品」。素材从哪来：人像/姿势/服装来自公开素材图库，运行时按需加载并标注原作者与许可；画风样片由本机引擎生成，可在后台编辑；素材不打包进安装包。',
  ].join('\n\n'),
} as const

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export class AccountDatabase {
  readonly connection: DatabaseSync
  readonly file: string
  readonly accountDir: string
  readonly guideDir: string
  private readonly now: () => number

  constructor(options: AccountDbOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.accountDir = options.accountDir ?? paths.account()
    this.guideDir = join(this.accountDir, 'guide')
    this.file = options.file ?? join(this.accountDir, 'account.db')
    mkdirSync(this.accountDir, { recursive: true })
    mkdirSync(this.guideDir, { recursive: true })
    this.connection = new DatabaseSync(this.file)
    this.connection.exec('PRAGMA busy_timeout = 3000')
    this.migrate()
    this.seed(options.seedGuideImage)
  }

  /**
   * Versioned, idempotent schema migration. Version 1 is the original four
   * tables (created IF NOT EXISTS, so an old database keeps every row and only
   * gains the version marker); version 2 adds allowed_users.
   */
  private migrate(): void {
    this.connection.exec(`
      CREATE TABLE IF NOT EXISTS account_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `)
    let version = Number(this.meta('schema.version') ?? '0') || 0
    if (version < 1) {
      this.connection.exec(`
        CREATE TABLE IF NOT EXISTS users (
          email TEXT PRIMARY KEY,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'disabled')),
          project_id TEXT NOT NULL DEFAULT '',
          machine_code TEXT NOT NULL DEFAULT '',
          activated_at INTEGER,
          last_login INTEGER,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS config (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL DEFAULT '',
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS guide (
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
      `)
      version = 1
      this.setMeta('schema.version', String(version))
    }
    if (version < 2) {
      this.connection.exec(`
        CREATE TABLE IF NOT EXISTS allowed_users (
          email TEXT PRIMARY KEY,
          note TEXT NOT NULL DEFAULT '',
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `)
      version = 2
      this.setMeta('schema.version', String(version))
    }
    if (version < 3) {
      // The seeded guide is off by default; an untouched seed from an older build is turned off too.
      // Timestamps alone can collide with an edit made in the same instant, so also require the default content.
      const seed = this.connection
        .prepare("SELECT title, description, image_path, created_at, updated_at FROM guide WHERE id = 'guide-default'")
        .get() as { title?: unknown; description?: unknown; image_path?: unknown; created_at?: unknown; updated_at?: unknown } | undefined
      const defaultImage = seed ? asString(seed.image_path) : ''
      const untouched =
        seed !== undefined &&
        seed.created_at === seed.updated_at &&
        asString(seed.title) === GUIDE_SEED.title &&
        asString(seed.description) === GUIDE_SEED.description &&
        (defaultImage === '' || basename(defaultImage) === SEED_GUIDE_FILE_NAME)
      if (untouched) {
        this.connection.prepare("UPDATE guide SET enabled = 0, updated_at = ? WHERE id = 'guide-default'").run(this.now())
      }
      version = 3
      this.setMeta('schema.version', String(version))
    }
  }

  /** Idempotent seed: missing config keys are added, existing values are kept. */
  private seed(seedGuideSource: string | null | undefined): void {
    const now = this.now()
    const source = seedGuideSource !== undefined ? seedGuideSource : (process.env['MOSSSTUDIO_GUIDE_SEED_IMAGE'] ?? null)
    this.connection.exec('BEGIN')
    try {
      this.connection.prepare('INSERT OR IGNORE INTO account_meta (key, value) VALUES (?, ?)').run('owner', '1')
      const insertConfig = this.connection.prepare('INSERT OR IGNORE INTO config (key, value, description, updated_at) VALUES (?, ?, ?, ?)')
      for (const seed of CONFIG_SEEDS) insertConfig.run(seed.key, seed.value, seed.description, now)

      const guideCount = Number((this.connection.prepare('SELECT COUNT(*) AS count FROM guide').get() as { count: number }).count)
      if (guideCount === 0) {
        const image = seedGuideImage(this.guideDir, source, now)
        this.connection
          .prepare(
            `INSERT INTO guide (id, title, description, enabled, image_path, image_name, image_width, image_height, image_size, image_updated_at, created_at, updated_at)
             VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            GUIDE_SEED.id,
            GUIDE_SEED.title,
            GUIDE_SEED.description,
            image?.path ?? '',
            image?.name ?? '',
            image?.width ?? null,
            image?.height ?? null,
            image?.size ?? null,
            image?.updatedAt ?? null,
            now,
            now,
          )
      }
      this.connection.exec('COMMIT')
    } catch (error) {
      this.connection.exec('ROLLBACK')
      throw error
    }
  }

  close(): void {
    this.connection.close()
  }

  /* ----------------------------- meta / owner ----------------------------- */

  meta(key: string): string | null {
    const row = this.connection.prepare('SELECT value FROM account_meta WHERE key = ?').get(key) as { value?: unknown } | undefined
    return row ? asString(row.value) : null
  }

  setMeta(key: string, value: string): void {
    this.connection
      .prepare('INSERT INTO account_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value)
  }

  deleteMeta(key: string): void {
    this.connection.prepare('DELETE FROM account_meta WHERE key = ?').run(key)
  }

  isOwner(): boolean {
    return this.meta('owner') === '1'
  }

  /* ------------------------------- config -------------------------------- */

  listConfig(): ConfigRecord[] {
    const rows = this.connection.prepare('SELECT key, value, description, updated_at FROM config ORDER BY rowid ASC').all() as Array<
      Record<string, unknown>
    >
    return rows.map((row) => ({
      key: asString(row['key']),
      value: asString(row['value']),
      description: asString(row['description']),
      updatedAt: asNumber(row['updated_at']) ?? 0,
    }))
  }

  saveConfig(key: string, value: string): void {
    const now = this.now()
    const result = this.connection.prepare('UPDATE config SET value = ?, updated_at = ? WHERE key = ?').run(value, now, key)
    if (Number(result.changes) === 0) {
      this.connection.prepare('INSERT INTO config (key, value, description, updated_at) VALUES (?, ?, ?, ?)').run(key, value, '', now)
    }
  }

  getConfigText(key: string): string {
    return getConfigText(this.listConfig(), key)
  }

  /* -------------------------------- users -------------------------------- */

  private toUser(row: Record<string, unknown>): UserRecord {
    return {
      email: asString(row['email']),
      status: (asString(row['status']) || 'pending') as AccountStatus,
      projectId: asString(row['project_id']),
      machineCode: asString(row['machine_code']),
      activatedAt: asNumber(row['activated_at']),
      lastLogin: asNumber(row['last_login']),
      createdAt: asNumber(row['created_at']) ?? 0,
    }
  }

  listUsers(): UserRecord[] {
    const rows = this.connection
      .prepare(
        `SELECT email, status, project_id, machine_code, activated_at, last_login, created_at
         FROM users
         ORDER BY CASE WHEN last_login IS NULL THEN 1 ELSE 0 END, last_login DESC, email ASC`,
      )
      .all() as Array<Record<string, unknown>>
    return rows.map((row) => this.toUser(row))
  }

  findUser(email: string): UserRecord | null {
    const row = this.connection
      .prepare('SELECT email, status, project_id, machine_code, activated_at, last_login, created_at FROM users WHERE email = ?')
      .get(normalizeEmail(email)) as Record<string, unknown> | undefined
    return row ? this.toUser(row) : null
  }

  ensureUser(email: string, now = this.now()): UserRecord {
    const normalized = normalizeEmail(email)
    const existing = this.findUser(normalized)
    if (existing) return existing
    this.connection
      .prepare(
        `INSERT INTO users (email, status, project_id, machine_code, activated_at, last_login, created_at)
         VALUES (?, 'pending', '', '', NULL, NULL, ?)`,
      )
      .run(normalized, now)
    return {
      email: normalized,
      status: 'pending',
      projectId: '',
      machineCode: '',
      activatedAt: null,
      lastLogin: null,
      createdAt: now,
    }
  }

  updateUser(email: string, patch: UserPatch): void {
    const sets: string[] = []
    const values: Array<string | number | null> = []
    const add = (column: string, value: string | number | null | undefined): void => {
      if (value === undefined) return
      sets.push(`${column} = ?`)
      values.push(value)
    }
    add('status', patch.status)
    add('project_id', patch.projectId)
    add('machine_code', patch.machineCode)
    add('activated_at', patch.activatedAt)
    add('last_login', patch.lastLogin)
    if (!sets.length) return
    values.push(normalizeEmail(email))
    this.connection.prepare(`UPDATE users SET ${sets.join(', ')} WHERE email = ?`).run(...values)
  }

  /* ----------------------------- allowed users ---------------------------- */

  private toAllowedUser(row: Record<string, unknown>): AllowedUserRecord {
    return {
      email: asString(row['email']),
      note: asString(row['note']),
      enabled: Boolean(row['enabled']),
      createdAt: asNumber(row['created_at']) ?? 0,
      updatedAt: asNumber(row['updated_at']) ?? 0,
    }
  }

  listAllowedUsers(): AllowedUserRecord[] {
    const rows = this.connection
      .prepare('SELECT email, note, enabled, created_at, updated_at FROM allowed_users ORDER BY created_at ASC, email ASC')
      .all() as Array<Record<string, unknown>>
    return rows.map((row) => this.toAllowedUser(row))
  }

  findAllowedUser(email: string): AllowedUserRecord | null {
    const row = this.connection
      .prepare('SELECT email, note, enabled, created_at, updated_at FROM allowed_users WHERE email = ?')
      .get(normalizeEmail(email)) as Record<string, unknown> | undefined
    return row ? this.toAllowedUser(row) : null
  }

  /** Insert or update one whitelist entry; undefined fields on an existing row keep their value. */
  saveAllowedUser(email: string, patch: AllowedUserPatch = {}, now = this.now()): AllowedUserRecord {
    const normalized = normalizeEmail(email)
    const existing = this.findAllowedUser(normalized)
    if (existing) {
      const note = patch.note === undefined ? existing.note : patch.note
      const enabled = patch.enabled === undefined ? existing.enabled : patch.enabled
      this.connection
        .prepare('UPDATE allowed_users SET note = ?, enabled = ?, updated_at = ? WHERE email = ?')
        .run(note, enabled ? 1 : 0, now, normalized)
    } else {
      this.connection
        .prepare('INSERT INTO allowed_users (email, note, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(normalized, patch.note ?? '', patch.enabled === false ? 0 : 1, now, now)
    }
    return this.findAllowedUser(normalized)!
  }

  deleteAllowedUser(email: string): boolean {
    const result = this.connection.prepare('DELETE FROM allowed_users WHERE email = ?').run(normalizeEmail(email))
    return Number(result.changes) > 0
  }

  /* -------------------------------- guide -------------------------------- */

  private toGuide(row: Record<string, unknown>): GuideRecord {
    return {
      id: asString(row['id']),
      title: asString(row['title']),
      description: asString(row['description']),
      enabled: Boolean(row['enabled']),
      imagePath: asString(row['image_path']) || null,
      imageName: asString(row['image_name']) || null,
      imageWidth: asNumber(row['image_width']),
      imageHeight: asNumber(row['image_height']),
      imageSize: asNumber(row['image_size']),
      imageUpdatedAt: asNumber(row['image_updated_at']),
      createdAt: asNumber(row['created_at']) ?? 0,
      updatedAt: asNumber(row['updated_at']) ?? 0,
    }
  }

  listGuide(): GuideRecord[] {
    const rows = this.connection.prepare('SELECT * FROM guide ORDER BY created_at ASC, id ASC').all() as Array<Record<string, unknown>>
    return rows.map((row) => this.toGuide(row))
  }

  getGuide(id: string): GuideRecord | null {
    const row = this.connection.prepare('SELECT * FROM guide WHERE id = ?').get(id) as Record<string, unknown> | undefined
    return row ? this.toGuide(row) : null
  }

  saveGuide(input: GuideSaveInput): GuideRecord {
    const now = this.now()
    if (input.id) {
      const existing = this.getGuide(input.id)
      if (!existing) throw new Error('引导内容记录不存在')
      this.connection
        .prepare('UPDATE guide SET title = ?, description = ?, enabled = ?, updated_at = ? WHERE id = ?')
        .run(input.title, input.description, input.enabled ? 1 : 0, now, input.id)
      return this.getGuide(input.id)!
    }
    const id = `guide-${now}`
    this.connection
      .prepare(
        `INSERT INTO guide (id, title, description, enabled, image_path, image_name, image_width, image_height, image_size, image_updated_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, '', '', NULL, NULL, NULL, NULL, ?, ?)`,
      )
      .run(id, input.title, input.description, input.enabled ? 1 : 0, now, now)
    return this.getGuide(id)!
  }

  setGuideImage(id: string, image: GuideImageMeta): GuideRecord {
    const existing = this.getGuide(id)
    if (!existing) throw new Error('引导内容记录不存在')
    this.connection
      .prepare(
        `UPDATE guide
         SET image_path = ?, image_name = ?, image_width = ?, image_height = ?, image_size = ?, image_updated_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(image.path, image.name, image.width, image.height, image.size, image.updatedAt, image.updatedAt, id)
    if (existing.imagePath && existing.imagePath !== image.path) removeGuideImage(this.guideDir, existing.imagePath)
    return this.getGuide(id)!
  }
}

export function openAccountDb(options: AccountDbOptions = {}): AccountDatabase {
  return new AccountDatabase(options)
}
