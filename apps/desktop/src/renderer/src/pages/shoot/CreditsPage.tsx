import { ArrowLeft, ExternalLink } from 'lucide-react'
import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { Ipc } from '@shared/channels'
import { call } from '../../lib/api'
import { Button, Group, LoadingRow, PageHeader, PageScroll, Row, Section } from '../../components/ui'
import { Notice } from '../../components/common/Notice'
import { useShootStore } from './shootStore'

/**
 * 素材来源与许可 (`/shoot/credits`): one block per remote source with its author,
 * license, terms link and the app's usage practice, plus a plain-language note on
 * why no image is bundled and how safe mode works.
 */
export function CreditsPage(): React.JSX.Element {
  const navigate = useNavigate()
  const index = useShootStore((state) => state.assetIndex)
  const stale = useShootStore((state) => state.assetIndexStale)
  const loading = useShootStore((state) => state.assetIndexLoading)
  const load = useShootStore((state) => state.loadAssetIndex)

  useEffect(() => {
    if (!index && !loading) void load()
  }, [index, loading, load])

  return (
    <PageScroll width="max-w-[880px]">
      <div className="flex items-center justify-between gap-4">
        <Button tone="ghost" onClick={() => void navigate('/shoot')}>
          <ArrowLeft className="size-4" strokeWidth={1.6} />
          返回出片
        </Button>
      </div>
      <PageHeader
        title="素材来源与许可"
        description="出片素材来自以下公开图库，软件在运行时按各自许可逐张引用，不打包进安装包、也不做全库镜像；只有 CC0 1.0 的 anhao 人像与 Shisei 两个来源允许存本机离线包自用。"
      />
      {stale ? <Notice tone="warn">当前展示的是上次缓存的素材索引，素材列表可能过期。</Notice> : null}
      <Section title="应用的做法" description="这些约定对全部来源生效。">
        <Group>
          <Row
            title="运行时引用，不随软件分发"
            description="原图只在你选中某张素材时拉取一次并导入当前项目的 assets；缩略图只在打开素材库翻到时加载，缓存在本机只读目录并设容量上限。"
          />
          <Row
            title="标注作者与许可"
            description="每张素材卡片和详情都写明来源、作者与许可名称；生成图不强制烧录角标，用到的素材署名记录在批次任务的 credits 快照里。"
          />
          <Row
            title="安全模式与年龄确认"
            description="默认只展示 SFW 素材（shootSfwOnly 默认开）。关闭安全模式前会一次性要求确认已满 18 岁；确认记录保存在本机设置中。"
          />
          <Row
            title="内置画风预设"
            description="12 个画风预设的文字提示词随软件提供；画风卡片上的样片图保存在本机数据目录或由远端索引运行时引用，不随安装包分发。"
          />
          <Row
            title="CC0 离线包边界"
            description="仅许可为 CC0 1.0 的 anhao 人像（1,499 条）与 Shisei（57 条）可在设置里一键下载到本机数据目录，供断网浏览与导入原图；离线包不随软件、安装包、项目导出或任何分享物分发。其余 4,606 条条款明文禁止批量下载或镜像，始终只远程引用。"
          />
        </Group>
      </Section>
      {!index && loading ? <LoadingRow label="正在读取素材来源…" /> : null}
      {!index && !loading ? (
        <Notice tone="warn">素材索引暂时读不到。联网恢复后回到本页或重开素材库会再次尝试；本地图片上传始终可用。</Notice>
      ) : null}
      {index?.sources.map((source) => (
        <Section
          key={source.id}
          title={source.name}
          description={`作者/维护方：${source.author} · 来源评级：${source.rating.toUpperCase()}`}
        >
          <Group>
            <Row
              title={`许可：${source.license}`}
              description={
                source.bulkDownloadAllowed
                  ? source.notes
                  : source.license === 'CC0-1.0' && (source.id === 'anhao-portraits' || source.id === 'shisei-costumes')
                    ? `${source.notes}（CC0 1.0：可存入本机离线包自用，不随软件或分享物分发）`
                    : `${source.notes}（本软件不批量下载或镜像此来源）`
              }
            >
              <Button tone="ghost" onClick={() => void call(Ipc.openExternal, { url: source.licenseUrl }).catch(() => undefined)}>
                许可原文
                <ExternalLink className="size-4" strokeWidth={1.6} />
              </Button>
            </Row>
            <Row title="来源站点" description={source.homepage}>
              <Button tone="ghost" onClick={() => void call(Ipc.openExternal, { url: source.homepage }).catch(() => undefined)}>
                打开站点
                <ExternalLink className="size-4" strokeWidth={1.6} />
              </Button>
            </Row>
          </Group>
        </Section>
      ))}
    </PageScroll>
  )
}
