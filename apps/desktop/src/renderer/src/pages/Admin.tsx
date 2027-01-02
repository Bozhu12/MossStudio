import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Ipc } from '@shared/channels'
import type { AdminAllowedRow, AdminConfigEntry, AdminGuideRecord, AdminUserRow } from '@shared/account'
import { call } from '../lib/api'
import { cloverUrl } from '../lib/clover'
import { bytes, dateTime, relative } from '../lib/format'
import { useApp } from '../store'
import {
  Button,
  ConfirmDialog,
  EmptyState,
  Field,
  Group,
  IconButton,
  Input,
  LoadingRow,
  PageHeader,
  PageScroll,
  Pill,
  Row,
  Switch,
  Section,
  Tabs,
  Textarea,
  useToast,
} from '../components/ui'
import { Notice } from '../components/common/Notice'

type AdminTab = 'users' | 'config'

function errorText(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}

function UsersTab(): React.JSX.Element {
  const toast = useToast()
  const [rows, setRows] = useState<AdminUserRow[] | null>(null)
  const [allowed, setAllowed] = useState<AdminAllowedRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busyUser, setBusyUser] = useState<string | null>(null)
  const [addText, setAddText] = useState('')
  const [addNote, setAddNote] = useState('')
  const [adding, setAdding] = useState(false)
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [busyAllowed, setBusyAllowed] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<AdminAllowedRow | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const [nextRows, nextAllowed] = await Promise.all([call<AdminUserRow[]>(Ipc.adminUsers), call<AdminAllowedRow[]>(Ipc.adminAllowed)])
      setRows(nextRows)
      setAllowed(nextAllowed)
      setNotes(Object.fromEntries(nextAllowed.map((row) => [row.email, row.note])))
    } catch (caught) {
      setError(errorText(caught))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  function applyAllowed(next: AdminAllowedRow[]): void {
    setAllowed(next)
    setNotes(Object.fromEntries(next.map((row) => [row.email, row.note])))
  }

  async function setUserStatus(row: AdminUserRow, status: 'active' | 'disabled'): Promise<void> {
    setBusyUser(row.email)
    setError(null)
    try {
      const updated = await call<AdminUserRow>(Ipc.adminUserStatus, { email: row.email, status })
      setRows((previous) => (previous ?? []).map((item) => (item.recordId === updated.recordId ? updated : item)))
      toast.push(status === 'disabled' ? `已停用 ${row.email}` : `已启用 ${row.email}`, 'success')
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setBusyUser(null)
    }
  }

  async function addAllowed(): Promise<void> {
    if (!addText.trim()) return
    setAdding(true)
    setError(null)
    try {
      const next = await call<AdminAllowedRow[]>(Ipc.adminAllowedAdd, { text: addText, note: addNote.trim() || undefined })
      applyAllowed(next)
      setAddText('')
      setAddNote('')
      toast.push('授权邮箱已保存', 'success')
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setAdding(false)
    }
  }

  async function updateAllowed(row: AdminAllowedRow, patch: { note?: string; enabled?: boolean }): Promise<void> {
    setBusyAllowed(row.email)
    setError(null)
    try {
      const next = await call<AdminAllowedRow[]>(Ipc.adminAllowedUpdate, { email: row.email, ...patch })
      applyAllowed(next)
      toast.push(
        patch.enabled === undefined ? `${row.email} 的备注已保存` : patch.enabled ? `已授权 ${row.email}` : `已停用 ${row.email}`,
        'success',
      )
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setBusyAllowed(null)
    }
  }

  async function deleteAllowed(row: AdminAllowedRow): Promise<void> {
    setBusyAllowed(row.email)
    setError(null)
    try {
      const next = await call<AdminAllowedRow[]>(Ipc.adminAllowedDelete, { email: row.email })
      applyAllowed(next)
      setPendingDelete(null)
      toast.push(`已删除 ${row.email}`, 'success')
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setBusyAllowed(null)
    }
  }

  return (
    <>
      <Section
        title="用户"
        description="所有用邮箱验证码登录过的账号。用量只统计各自项目目录里的图片张数与占用空间，不展示图片内容。"
        actions={
          <IconButton label="刷新用户" onClick={() => void load()}>
            <RefreshCw className="size-4" strokeWidth={1.6} aria-hidden="true" />
          </IconButton>
        }
      >
        {error ? (
          <Notice
            tone="danger"
            action={
              <Button size="xs" onClick={() => void load()}>
                重试
              </Button>
            }
          >
            {error}
          </Notice>
        ) : null}
        {!rows && !error ? <LoadingRow label="正在读取用户…" /> : null}
        {rows && rows.length === 0 ? (
          <EmptyState size="section" title="还没有用户" description="有人用邮箱验证码登录后，这里会出现他们的账号。" />
        ) : null}
        {rows && rows.length > 0 ? (
          <Group>
            {rows.map((row) => (
              <Row
                key={row.recordId}
                title={
                  <span className="flex items-center gap-2">
                    {row.email}
                    <Pill tone={row.status === 'active' ? 'ok' : row.status === 'disabled' ? 'danger' : 'warn'}>{row.statusLabel}</Pill>
                  </span>
                }
                description={
                  <div className="flex flex-col gap-0.5">
                    <span>
                      项目 {row.projectId || '未创建'} · 用量 {row.usage.images} 张图 · {bytes(row.usage.bytes)}
                    </span>
                    <span>
                      激活 {row.activatedAt ? dateTime(row.activatedAt) : '未激活'} · 最近登录{' '}
                      {row.lastLogin ? `${relative(row.lastLogin)}（${dateTime(row.lastLogin)}）` : '从未'}
                    </span>
                  </div>
                }
              >
                {row.status === 'disabled' ? (
                  <Button
                    size="xs"
                    tone="secondary"
                    aria-label={`启用用户 ${row.email}`}
                    disabled={busyUser === row.email}
                    onClick={() => void setUserStatus(row, 'active')}
                  >
                    启用
                  </Button>
                ) : (
                  <Button
                    size="xs"
                    tone="ghost-danger"
                    aria-label={`停用用户 ${row.email}`}
                    disabled={busyUser === row.email}
                    onClick={() => void setUserStatus(row, 'disabled')}
                  >
                    停用
                  </Button>
                )}
              </Row>
            ))}
          </Group>
        ) : null}
      </Section>

      <Section
        title="授权邮箱"
        description="名单非空时，只有名单内且启用的邮箱可以请求验证码并登录；名单为空时不限制，所有邮箱都可以登录。本机使用（免登录）不受名单影响。"
      >
        <Group>
          <div className="flex flex-col gap-3 p-4">
            <Field label="邮箱" hint="单个输入，或用换行、逗号分隔一次粘贴多个">
              <Textarea
                aria-label="授权邮箱"
                rows={3}
                value={addText}
                onChange={(event) => setAddText(event.target.value)}
                placeholder="name@example.com"
              />
            </Field>
            <Field label="备注（可选）">
              <Input
                aria-label="授权备注"
                value={addNote}
                onChange={(event) => setAddNote(event.target.value)}
                placeholder="例如：同事小王"
              />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" tone="secondary" disabled={!addText.trim() || adding} onClick={() => void addAllowed()}>
                {adding ? '正在添加…' : '添加授权'}
              </Button>
              <span className="text-caption text-ink-2">
                已授权 {allowed?.length ?? 0} 个邮箱{allowed?.length === 0 ? '（名单为空，不限制登录）' : ''}
              </span>
            </div>
          </div>
        </Group>
        {!allowed && !error ? <LoadingRow label="正在读取授权邮箱…" /> : null}
        {allowed && allowed.length === 0 ? (
          <EmptyState
            size="section"
            title="还没有授权邮箱"
            description="名单为空时不限制登录；添加邮箱后，只有名单里的邮箱可以请求验证码并登录。"
          />
        ) : null}
        {allowed && allowed.length > 0 ? (
          <Group>
            {allowed.map((row) => (
              <Row
                key={row.recordId}
                title={
                  <span className="flex items-center gap-2">
                    {row.email}
                    <Pill tone={row.enabled ? 'ok' : 'warn'}>{row.statusLabel}</Pill>
                    {row.loggedIn ? <Pill tone="accent">已登录过</Pill> : null}
                  </span>
                }
                description={row.note || '未填写备注'}
              >
                <Input
                  className="w-40"
                  aria-label={`${row.email} 的备注`}
                  value={notes[row.email] ?? ''}
                  placeholder="备注"
                  onChange={(event) => setNotes((previous) => ({ ...previous, [row.email]: event.target.value }))}
                />
                <Button
                  size="xs"
                  tone="secondary"
                  aria-label={`保存 ${row.email} 的备注`}
                  disabled={busyAllowed === row.email || (notes[row.email] ?? '') === row.note}
                  onClick={() => void updateAllowed(row, { note: notes[row.email] ?? '' })}
                >
                  保存备注
                </Button>
                <Button
                  size="xs"
                  tone="secondary"
                  aria-label={`${row.enabled ? '停用' : '启用'}授权 ${row.email}`}
                  disabled={busyAllowed === row.email}
                  onClick={() => void updateAllowed(row, { enabled: !row.enabled })}
                >
                  {row.enabled ? '停用' : '启用'}
                </Button>
                <Button
                  size="xs"
                  tone="ghost-danger"
                  aria-label={`删除授权 ${row.email}`}
                  disabled={busyAllowed === row.email}
                  onClick={() => setPendingDelete(row)}
                >
                  <Trash2 className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
                  删除
                </Button>
              </Row>
            ))}
          </Group>
        ) : null}
      </Section>
      <ConfirmDialog
        open={pendingDelete !== null}
        title="删除授权邮箱"
        description={`将从授权名单中删除 ${pendingDelete?.email ?? ''}；删除后该邮箱无法再请求验证码或登录。`}
        confirmLabel="删除"
        onClose={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) void deleteAllowed(pendingDelete)
        }}
      />
    </>
  )
}

function ConfigTab(): React.JSX.Element {
  const toast = useToast()
  const [guideOpen, setGuideOpen] = useState(false)
  const [guide, setGuide] = useState<AdminGuideRecord[] | null>(null)
  const [entries, setEntries] = useState<AdminConfigEntry[] | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const [config, records] = await Promise.all([call<AdminConfigEntry[]>(Ipc.adminConfig), call<AdminGuideRecord[]>(Ipc.adminGuide)])
      setEntries(config)
      setGuide(records)
    } catch (caught) {
      setError(errorText(caught))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function save(entry: AdminConfigEntry): Promise<void> {
    const value = drafts[entry.key] ?? (entry.sensitive ? '' : entry.value)
    if (entry.sensitive && value === '') {
      toast.push(`${entry.key} 留空，保持原值`, 'info')
      return
    }
    setSaving(entry.key)
    setError(null)
    try {
      const next = await call<AdminConfigEntry[]>(Ipc.adminConfigSave, { key: entry.key, value })
      setEntries(next)
      setDrafts((previous) => ({ ...previous, [entry.key]: '' }))
      toast.push(`${entry.key} 已保存`, 'success')
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setSaving(null)
    }
  }

  return (
    <>
      <Section
        title="系统配置"
        description="读写本机账号数据库里的系统配置，改完立即生效。敏感项只显示掩码，输入框留空表示保持原值。"
        actions={
          <IconButton label="刷新配置" onClick={() => void load()}>
            <RefreshCw className="size-4" strokeWidth={1.6} aria-hidden="true" />
          </IconButton>
        }
      >
        {error ? (
          <Notice
            tone="danger"
            action={
              <Button size="xs" onClick={() => void load()}>
                重试
              </Button>
            }
          >
            {error}
          </Notice>
        ) : null}
        {!entries && !error ? <LoadingRow label="正在读取系统配置…" /> : null}
        {entries ? (
          <Group>
            {entries.map((entry) => {
              const draft = drafts[entry.key]
              const value = draft ?? (entry.sensitive ? '' : entry.value)
              const placeholder = entry.sensitive
                ? entry.configured
                  ? `已配置（${entry.maskedValue ?? '••••••'}），留空保持不变`
                  : '未配置'
                : entry.configured
                  ? entry.value
                  : '未配置'
              return (
                <Row
                  key={entry.key}
                  title={
                    <span className="flex items-center gap-2">
                      {entry.key}
                      {entry.sensitive ? <Pill tone="neutral">敏感</Pill> : null}
                      {!entry.configured ? <Pill tone="warn">未配置</Pill> : null}
                    </span>
                  }
                  description={entry.description || undefined}
                >
                  <div className="flex items-center gap-2">
                    <Input
                      className="w-56"
                      type={entry.sensitive ? 'password' : 'text'}
                      aria-label={`${entry.key} 的值`}
                      value={value}
                      placeholder={placeholder}
                      onChange={(event) => setDrafts((previous) => ({ ...previous, [entry.key]: event.target.value }))}
                    />
                    <Button
                      size="sm"
                      tone="secondary"
                      aria-label={`保存 ${entry.key}`}
                      disabled={saving === entry.key}
                      onClick={() => void save(entry)}
                    >
                      {saving === entry.key ? '正在保存…' : '保存'}
                    </Button>
                  </div>
                </Row>
              )
            })}
          </Group>
        ) : null}
      </Section>
      <Section
        title={
          guide === null
            ? '引导内容'
            : guide.some((record) => record.enabled)
              ? `引导内容（已启用 ${guide.filter((record) => record.enabled).length} 条）`
              : '引导内容（已停用）'
        }
        description="登录页默认不再显示引导内容；需要恢复时展开这里，启用或编辑一条引导。"
      >
        <Group>
          <div className="flex flex-col gap-3 p-4">
            <div className="flex items-center justify-between gap-4">
              <span className="text-ui text-ink-2">引导默认关闭，不会出现在登录页；展开后可重新启用并编辑。</span>
              <Button size="sm" tone="secondary" aria-expanded={guideOpen} onClick={() => setGuideOpen((open) => !open)}>
                {guideOpen ? '收起引导内容' : '展开引导内容'}
              </Button>
            </div>
            {guideOpen ? <GuideTab onRecordsChange={setGuide} /> : null}
          </div>
        </Group>
      </Section>
    </>
  )
}

function GuideTab({ onRecordsChange }: { onRecordsChange?: (records: AdminGuideRecord[]) => void }): React.JSX.Element {
  const toast = useToast()
  const [records, setRecords] = useState<AdminGuideRecord[] | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [enabled, setEnabled] = useState(true)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const selectedRef = useRef<string | null>(null)

  const choose = useCallback((record: AdminGuideRecord | null) => {
    selectedRef.current = record?.recordId ?? null
    setSelectedId(record?.recordId ?? null)
    setTitle(record?.title ?? '')
    setDescription(record?.description ?? '')
    setEnabled(record?.enabled ?? true)
  }, [])

  const load = useCallback(async () => {
    setError(null)
    try {
      const list = await call<AdminGuideRecord[]>(Ipc.adminGuide)
      setRecords(list)
      onRecordsChange?.(list)
      const preferred = list.find((record) => record.recordId === selectedRef.current) ?? list[0] ?? null
      choose(preferred)
    } catch (caught) {
      setError(errorText(caught))
    }
  }, [choose, onRecordsChange])

  useEffect(() => {
    void load()
  }, [load])

  const selected = records?.find((record) => record.recordId === selectedId) ?? null

  async function save(): Promise<void> {
    setSaving(true)
    setError(null)
    try {
      const saved = await call<AdminGuideRecord>(Ipc.adminGuideSave, {
        recordId: selectedId,
        title: title.trim(),
        description,
        enabled,
      })
      const current = records ?? []
      const exists = current.some((record) => record.recordId === saved.recordId)
      const list = exists ? current.map((record) => (record.recordId === saved.recordId ? saved : record)) : [...current, saved]
      setRecords(list)
      onRecordsChange?.(list)
      setSelectedId(saved.recordId)
      selectedRef.current = saved.recordId
      toast.push('引导内容已保存', 'success')
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setSaving(false)
    }
  }

  async function upload(): Promise<void> {
    if (!selectedId) return
    setError(null)
    try {
      const path = await call<string | null>(Ipc.pickDialog, { kind: 'image', title: '选择引导图' })
      if (!path) return
      setUploading(true)
      const updated = await call<AdminGuideRecord>(Ipc.adminGuideUpload, { recordId: selectedId, path })
      const list = (records ?? []).map((record) => (record.recordId === updated.recordId ? updated : record))
      setRecords(list)
      onRecordsChange?.(list)
      toast.push('引导图已上传', 'success')
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setUploading(false)
    }
  }

  return (
    <Section
      title="引导内容"
      description="读写本机引导内容与引导图文件：标题、说明、启用状态，以及保存在数据根里的引导图。"
      actions={
        <>
          <Button
            size="xs"
            tone="secondary"
            onClick={() => {
              choose(null)
              setError(null)
            }}
          >
            <Plus className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
            新建一条
          </Button>
          <IconButton label="刷新引导内容" onClick={() => void load()}>
            <RefreshCw className="size-4" strokeWidth={1.6} aria-hidden="true" />
          </IconButton>
        </>
      }
    >
      {error ? (
        <Notice
          tone="danger"
          action={
            <Button size="xs" onClick={() => void load()}>
              重试
            </Button>
          }
        >
          {error}
        </Notice>
      ) : null}
      {!records && !error ? <LoadingRow label="正在读取引导内容…" /> : null}
      {records && records.length === 0 ? (
        <EmptyState size="section" title="还没有引导内容" description="点「新建一条」添加面向用户的引导内容与引导图。" />
      ) : null}
      {records && records.length > 0 ? (
        <Group>
          {records.map((record) => (
            <Row
              key={record.recordId}
              title={
                <span className="flex items-center gap-2">
                  {record.title || '未命名引导'}
                  <Pill tone={record.enabled ? 'ok' : 'neutral'}>{record.enabled ? '已启用' : '未启用'}</Pill>
                  {record.imagePath ? <Pill tone="accent">有引导图</Pill> : null}
                </span>
              }
              description={record.description || undefined}
              selected={record.recordId === selectedId}
              onClick={() => choose(record)}
            />
          ))}
        </Group>
      ) : null}
      <Section title={selected ? '编辑这条引导' : '新建引导'}>
        <Group>
          <div className="flex flex-col gap-4 p-4">
            {selected?.imagePath ? (
              <div className="flex flex-col gap-2 rounded-lg bg-well p-3">
                <img
                  src={cloverUrl(selected.imagePath, selected.imageUpdatedAt ? Date.parse(selected.imageUpdatedAt) : undefined)}
                  alt="引导图预览"
                  className="max-h-80 w-full rounded-md object-contain"
                />
                <div className="text-caption text-ink-2">
                  {selected.imageName ?? '引导图'}
                  {selected.imageWidth && selected.imageHeight ? ` · ${selected.imageWidth} × ${selected.imageHeight}` : ''}
                  {selected.imageSize ? ` · ${bytes(selected.imageSize)}` : ''}
                </div>
                <div className="text-caption text-ink-2 [overflow-wrap:anywhere]">{selected.imagePath}</div>
              </div>
            ) : null}
            <Field label="标题">
              <Input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="例如：第一次出图" />
            </Field>
            <Field label="说明">
              <Textarea
                rows={4}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="告诉用户这一步怎么做"
              />
            </Field>
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-control text-ink">启用</div>
                <div className="text-caption text-ink-2">打开后，用户会在引导里看到这条内容。</div>
              </div>
              <Switch checked={enabled} onCheckedChange={setEnabled} aria-label="启用引导内容" />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button tone="primary" disabled={!title.trim() || saving} onClick={() => void save()}>
                {saving ? '正在保存…' : '保存'}
              </Button>
              <Button tone="secondary" disabled={!selectedId || uploading} onClick={() => void upload()}>
                {uploading ? '正在上传…' : '上传引导图'}
              </Button>
              <span className="text-caption text-ink-2">
                {selectedId ? (selected?.imagePath ? '已有引导图，重新上传会替换' : '还没有引导图') : '先保存，再上传引导图'}
              </span>
            </div>
          </div>
        </Group>
      </Section>
    </Section>
  )
}

/** 管理: admin-only backend page. Users and usage, system config. */
export function AdminPage(): React.JSX.Element {
  const location = useLocation()
  const requested = new URLSearchParams(location.search).get('tab')
  const [tab, setTab] = useState<AdminTab>(requested === 'config' ? requested : 'users')
  const auth = useApp((state) => state.auth)
  const navigate = useNavigate()
  return (
    <PageScroll width="max-w-[960px]">
      <PageHeader
        title="管理"
        description="管理员后台：用户清单与用量、系统配置。这里只看清单与用量，不展示用户生成的图片。"
        actions={
          <Button size="sm" tone="secondary" onClick={() => navigate('/studio')}>
            {auth && !auth.authenticated ? '返回登录' : '返回工作台'}
          </Button>
        }
      />
      <Tabs
        label="管理分区"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'users', label: '用户' },
          { value: 'config', label: '系统配置' },
        ]}
      />
      {tab === 'users' ? <UsersTab /> : null}
      {tab === 'config' ? <ConfigTab /> : null}
    </PageScroll>
  )
}
