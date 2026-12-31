import { integerInRange } from '../../lib/settingsDraft'
import { useApp } from '../../store'
import { Group, Row, Section, Select } from '../../components/ui'
import { SwitchRow, TextSetting, useSaveSettings } from './fields'

/** 设置 › 功能 › 出片: concurrency, asset cache cap and safe mode. */
export function ShootSettings(): React.JSX.Element {
  const settings = useApp((state) => state.settings)!
  const save = useSaveSettings()

  return (
    <Section title="出片" description="人像 × 服装 × 姿势 × 画风批量组合出图的运行参数和素材缓存。">
      <Group>
        <SwitchRow
          title="安全模式（只显示 SFW 素材）"
          description="开启时隐藏成人向素材。关闭前需要确认已满 18 岁，确认后不再重复询问。"
          checked={settings.shootSfwOnly}
          onChange={(next) => {
            if (next) void save({ shootSfwOnly: true })
            else if (settings.shootAdultConfirmed) void save({ shootSfwOnly: false })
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
      </Group>
    </Section>
  )
}
