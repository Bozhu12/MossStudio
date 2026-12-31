import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { EngineFeatures } from '@shared/types'
import { Notice } from '../../components/common/Notice'
import { Button, PageHeader, Switch } from '../../components/ui'
import { useApp } from '../../store'
import { AgeGate } from './AgeGate'
import { AssetDrawer } from './AssetDrawer'
import { AxisStrip } from './AxisStrip'
import { ComboBar } from './ComboBar'
import { CreditsPage } from './CreditsPage'
import { QueuePanel } from './QueuePanel'
import { useShootStore } from './shootStore'
import { useShootQueue } from './useShootQueue'

/**
 * 快速出片 (`/shoot`): four axis strips (人像 / 服装 / 姿势 / 风格), the combo bar,
 * and the shared queue + result wall. `/shoot/credits` renders `CreditsPage` in
 * the same route root so Rail keeps 出片 active.
 */
export function ShootPage(): React.JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const runner = useShootQueue()
  const settings = useApp((state) => state.settings)
  const saveSettings = useApp((state) => state.saveSettings)
  const ensureProjectId = useShootStore((state) => state.ensureProjectId)
  const loadIndex = useShootStore((state) => state.loadAssetIndex)
  const [ageOpen, setAgeOpen] = useState(false)
  const [features, setFeatures] = useState<EngineFeatures | null>(null)

  const projectId = useShootStore((state) => state.projectId)

  useEffect(() => {
    void ensureProjectId().catch(() => undefined)
    void loadIndex()
  }, [ensureProjectId, loadIndex])

  useEffect(() => {
    let alive = true
    void runner.features().then((value) => {
      if (alive) setFeatures(value)
    })
    return () => {
      alive = false
    }
  }, [runner])

  const isCredits = location.pathname.replace(/\/+$/, '') === '/shoot/credits'
  if (isCredits) return <CreditsPage />

  const sfwOnly = settings?.shootSfwOnly !== false
  const onSafeModeChange = (nextSafe: boolean): void => {
    if (nextSafe) {
      void saveSettings({ shootSfwOnly: true }).catch(() => undefined)
      return
    }
    if (settings?.shootAdultConfirmed) {
      void saveSettings({ shootSfwOnly: false }).catch(() => undefined)
    } else {
      setAgeOpen(true)
    }
  }

  return (
    <div className="h-full overflow-y-auto bg-surface text-ink" data-page="shoot">
      <div className="mx-auto flex max-w-[1760px] flex-col gap-4 px-6 py-5">
        <PageHeader
          title="快速出片"
          description="人像、服装、姿势和画风各选几张，按组合一次性铺开画；风格已默认选第一张，姿势可留空。"
          actions={
            <>
              <Button tone="ghost" onClick={() => void navigate('/shoot/credits')}>
                素材来源与许可
              </Button>
              <div className="flex items-center gap-2 rounded-lg bg-panel px-3 py-1.5">
                <Switch checked={sfwOnly} aria-label="安全模式" onCheckedChange={onSafeModeChange} />
                <span className="text-ui text-ink-2">安全模式 {sfwOnly ? '开' : '关'}</span>
              </div>
            </>
          }
        />

        {features && !features.visionReferences ? (
          <Notice tone="info">当前引擎不支持图片参考，出片只能用文字描述；选中的图片不会作为参考图送入引擎。</Notice>
        ) : null}
        {projectId ? null : <Notice tone="info">正在准备出片项目，项目就绪后即可保存素材原图和生成结果。</Notice>}

        <div className="flex flex-col gap-2">
          <AxisStrip axis="portrait" />
          <AxisStrip axis="outfit" />
          <AxisStrip axis="pose" />
          <AxisStrip axis="style" />
        </div>

        <ComboBar runner={runner} />
        <QueuePanel runner={runner} />
      </div>

      <AssetDrawer />
      <AgeGate
        open={ageOpen}
        onClose={() => setAgeOpen(false)}
        onConfirm={() => saveSettings({ shootAdultConfirmed: true, shootSfwOnly: false })}
      />
    </div>
  )
}
