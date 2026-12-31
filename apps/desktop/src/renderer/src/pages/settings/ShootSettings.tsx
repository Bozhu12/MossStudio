import { integerInRange } from '../../lib/settingsDraft'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Ipc } from '@shared/channels'
import { SHOOT_MIRROR_LICENSE, SHOOT_MIRROR_TOTAL_ASSETS } from '@shared/shootIndex'
import type { ShootMirrorStatus } from '@shared/types'
import { useApp } from '../../store'
import { call } from '../../lib/api'
import { bytes, thousands } from '../../lib/format'
import { Button, ConfirmDialog, Group, ProgressBar, Row, Section, Select, useToast } from '../../components/ui'
import { SwitchRow, TextSetting, useSaveSettings } from './fields'
import { AgeGate } from '../shoot/AgeGate'
import { StyleSampleManager } from '../shoot/StyleSampleManager'

function sizeText(value: number): string {
  return value > 0 ? bytes(value) : '0 MB'
}

const MIRROR_STATE_LABELS: Record<ShootMirrorStatus['state'], string> = {
  idle: '未开始',
  running: '正在下载',
  paused: '已暂停',
  done: '已完成',
  error: '已停止',
}

/** 设置 › 功能 › 出片: concurrency, asset cache cap, CC0 offline pack and safe mode. */
export function ShootSettings(): React.JSX.Element {
  const settings = useApp((state) => state.settings)!
  const save = useSaveSettings()
  const navigate = useNavigate()
  const toast = useToast()
  const [ageOpen, setAgeOpen] = useState(false)
  const [samplesOpen, setSamplesOpen] = useState(false)
  const [mirror, setMirror] = useState<ShootMirrorStatus | null>(null)
  const [mirrorBusy, setMirrorBusy] = useState(false)
  const [clearOpen, setClearOpen] = useState(false)

  useEffect(() => {
    let alive = true
    const load = async (): Promise<void> => {
      try {
        const reply = await call<ShootMirrorStatus>(Ipc.shootMirrorStatus)
        if (alive) setMirror(reply)
      } catch {
        // Status polling is best effort; controls still work.
      }
    }
    void load()
    const timer = setInterval(() => void load(), 700)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])

  async function mirrorAction(channel: string, payload?: unknown): Promise<void> {
    if (mirrorBusy) return
    setMirrorBusy(true)
    try {
      const reply = await call<ShootMirrorStatus>(channel, payload)
      setMirror(reply)
    } catch (error) {
      toast.push(error instanceof Error ? error.message : '离线包操作失败', 'error')
    } finally {
      setMirrorBusy(false)
    }
  }

  const state = mirror?.state ?? 'idle'
  const downloaded = mirror?.downloaded ?? 0
  const total = mirror?.total ?? SHOOT_MIRROR_TOTAL_ASSETS
  const usedBytes = mirror?.bytes ?? 0
  const limitBytes = mirror?.limitBytes ?? settings.shootMirrorLimitMb * 1024 * 1024
  const hasPack = downloaded > 0 || usedBytes > 0 || mirror?.catalogSaved === true
  const controlsDisabled = !settings.shootOfflinePackEnabled || mirrorBusy

  return (
    <Section
      title="出片"
      description="人像 × 服装 × 姿势 × 画风批量组合出图的运行参数和素材缓存。"
      actions={
        <Button size="xs" tone="ghost" onClick={() => void navigate('/shoot/credits')}>
          素材来源与许可
        </Button>
      }
    >
      <Group>
        <SwitchRow
          title="安全模式（只显示 SFW 素材）"
          description="开启时隐藏成人向素材。关闭前需要确认已满 18 岁，确认后不再重复询问。"
          checked={settings.shootSfwOnly}
          onChange={(next) => {
            if (next) void save({ shootSfwOnly: true })
            else if (settings.shootAdultConfirmed) void save({ shootSfwOnly: false })
            else setAgeOpen(true)
          }}
        />
        <Row
          title="同时画几张"
          description="同时交给引擎的出片任务数（1–4，默认 2）。出片页同时向引擎提交的在途任务不超过并发 + 2，最多 6。"
        >
          <Select
            aria-label="同时画几张（设置）"
            className="w-28"
            value={String(settings.shootConcurrency)}
            options={[1, 2, 3, 4].map((value) => ({ value: String(value), label: `${value} 张` }))}
            onValueChange={(value) => void save({ shootConcurrency: Number(value) })}
          />
        </Row>
        <TextSetting<number>
          inline
          title="素材缩略图缓存上限（MB）"
          description="远端素材缩略图保存在本机只读缓存里，容量超过上限后自动清理最久未使用的部分（32–4096 MB，默认 256）。"
          value={settings.shootAssetCacheMb}
          validate={integerInRange(32, 4096)}
          parse={(text) => Number(text)}
          type="number"
          inputClassName="w-24"
          onSave={(shootAssetCacheMb) => save({ shootAssetCacheMb })}
        />
        <SwitchRow
          title="离线包（CC0 素材离线可用）"
          description={`只下载许可为 ${SHOOT_MIRROR_LICENSE} 的两个来源（anhao 人像 1,499 条 + Shisei 57 条，共 1,556 条），保存在本机数据目录，不随软件、安装包或分享物分发；其他来源条款禁止镜像，只能联网引用。`}
          checked={settings.shootOfflinePackEnabled}
          onChange={(next) => void save({ shootOfflinePackEnabled: next })}
        />
        <Row title="CC0 离线包" description="一键下载后断网也能在素材库浏览这 1,556 条、加载缩略图并导入原图；其余素材仍标为「需联网」。">
          <div className="flex flex-col items-end gap-2" data-mirror-controls data-mirror-state={state}>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {state === 'running' ? (
                <Button size="xs" data-mirror-pause disabled={mirrorBusy} onClick={() => void mirrorAction(Ipc.shootMirrorPause)}>
                  暂停
                </Button>
              ) : null}
              {state === 'paused' ? (
                <Button
                  size="xs"
                  data-mirror-resume
                  disabled={controlsDisabled}
                  onClick={() => void mirrorAction(Ipc.shootMirrorStart, {})}
                >
                  继续
                </Button>
              ) : null}
              {state === 'running' || state === 'paused' ? (
                <Button
                  size="xs"
                  tone="ghost"
                  data-mirror-cancel
                  disabled={mirrorBusy}
                  onClick={() => void mirrorAction(Ipc.shootMirrorCancel)}
                >
                  取消
                </Button>
              ) : (
                <Button size="xs" data-mirror-start disabled={controlsDisabled} onClick={() => void mirrorAction(Ipc.shootMirrorStart, {})}>
                  一键下载
                </Button>
              )}
              <Button size="xs" tone="ghost" data-mirror-clear disabled={mirrorBusy || !hasPack} onClick={() => setClearOpen(true)}>
                清理
              </Button>
            </div>
            <div className="flex flex-col items-end gap-0.5 text-caption text-ink-2">
              <span data-mirror-count={downloaded} data-mirror-total={total}>
                已下载 {thousands(downloaded)} / {thousands(total)} 条 · {MIRROR_STATE_LABELS[state]}
              </span>
              <span data-mirror-bytes={usedBytes}>
                占用 {sizeText(usedBytes)} / {sizeText(limitBytes)}
              </span>
              {state === 'running' ? (
                <div className="w-44">
                  <ProgressBar value={total > 0 ? downloaded / total : null} label="正在下载 CC0 离线包" />
                </div>
              ) : null}
              {mirror?.error ? (
                <span role="alert" className="text-caption text-danger" data-mirror-error>
                  {mirror.error}
                </span>
              ) : null}
            </div>
          </div>
        </Row>
        <TextSetting<number>
          inline
          title="离线包体积上限（MB）"
          description="离线包最多占用多少空间，超过后停止下载，可调大上限后继续（64–8192 MB，默认 512）。"
          value={settings.shootMirrorLimitMb}
          validate={integerInRange(64, 8192)}
          parse={(text) => Number(text)}
          type="number"
          inputClassName="w-24"
          onSave={(shootMirrorLimitMb) => save({ shootMirrorLimitMb })}
        />
        <Row title="画风样片管理" description="上传、替换、删除、调整顺序和设置封面。样片保存在本机数据目录，不随软件打包。">
          <Button size="xs" onClick={() => setSamplesOpen(true)} data-open-style-manager>
            管理样片
          </Button>
        </Row>
      </Group>
      <StyleSampleManager open={samplesOpen} onClose={() => setSamplesOpen(false)} />
      <AgeGate
        open={ageOpen}
        onClose={() => setAgeOpen(false)}
        onConfirm={() => useApp.getState().saveSettings({ shootAdultConfirmed: true, shootSfwOnly: false })}
      />
      <ConfirmDialog
        open={clearOpen}
        title="清理离线包？"
        description="会删除本机数据目录里的 CC0 离线包素材和目录，不影响项目里已经导入的图片。"
        confirmLabel="清理"
        onClose={() => setClearOpen(false)}
        onConfirm={() => {
          setClearOpen(false)
          void mirrorAction(Ipc.shootMirrorClear)
        }}
      />
    </Section>
  )
}
