import { Events } from '@shared/channels'
import { schemas } from '@shared/schemas'
import type { ManagedHost } from '@shared/types'
import {
  webControlAdaptersView,
  webEngineReadinessView,
  webMossInferDownloadView,
  webSettingsPatch,
  webSettingsView,
} from '@shared/webPolicy'
import { codedError } from '../lib/codedError'
import { emit } from '../lib/events'
import { DENY_SOURCE_POLICY, resolveLocalPathStatus } from '../lib/localPath'
import { activeJobInputPaths } from './supervisor'
import { pruneProjectMasks } from './studioAssets'
import { getEngineFeatures } from './engineFeatures'
import { engineReadiness, invalidateEngineReadiness } from './engineReadiness'
import { getGpuInventory, listDevices, refreshGpuInventory } from './devices'
import { studioPicturePathForWeb } from './gallery'
import { getMossInferDownloadState } from './mossInferDownload'
import { getOnboardingStatus } from './onboarding'
import { saveProject } from './projects'
import { getSettings, updateSettings } from './settings'
import { listControlAdapters } from './controlAdapters'
import { listManagedHosts } from './trainingHosts'

function webHostView(host: ManagedHost): Record<string, unknown> {
  return {
    id: host.id,
    name: host.name,
    kind: host.kind,
    status: host.status,
    remoteBackend: host.remoteBackend,
    workerProviderId: host.workerProviderId,
    modelPath: host.modelPath,
    devices: host.devices,
  }
}

export async function webIpcInvoke(params: Record<string, unknown>): Promise<unknown> {
  const channel = String(params['channel'] ?? '')
  const input = (params['payload'] ?? {}) as Record<string, unknown>
  switch (channel) {
    case 'settingsGet':
      return webSettingsView(getSettings())
    case 'settingsUpdate': {
      const patch = webSettingsPatch(input)
      if (!Object.keys(patch).length) throw new Error('设置格式无效')
      const settings = updateSettings(patch)
      emit(Events.settingsChanged, settings)
      invalidateEngineReadiness()
      return webSettingsView(settings)
    }
    case 'engineStatus':
      return webEngineReadinessView(await engineReadiness())
    case 'engineFeatures':
      return getEngineFeatures(input as never)
    case 'gpuInventory':
      return getGpuInventory()
    case 'gpuInventoryRefresh':
      return refreshGpuInventory()
    case 'devicesList':
      return listDevices(getSettings())
    case 'hostsList':
      return listManagedHosts(getSettings()).map(webHostView)
    case 'controlAdaptersList':
      return webControlAdaptersView(listControlAdapters(DENY_SOURCE_POLICY))
    case 'onboardingStatus':
      return getOnboardingStatus(getSettings(), input['hostId'] as string | undefined, { web: true })
    case 'mossInferDownloadState': {
      const state = getMossInferDownloadState()
      return state ? webMossInferDownloadView(state) : state
    }
    case 'projectSave': {
      const parsed = schemas.projectSave.parse(input)
      if (parsed.id && !parsed.expectedUpdatedAt) {
        throw codedError('E_PROJECT_CONFLICT', '保存已有项目必须携带版本，请重新载入后再保存')
      }
      const { keepMasks, ...project } = parsed
      const canvases: typeof project.canvases = []
      for (const canvas of project.canvases) {
        if (!canvas.backgroundPath) {
          canvases.push(canvas)
          continue
        }
        const backgroundStatus = await resolveLocalPathStatus(canvas.backgroundPath)
        if (backgroundStatus.status === 'unsafe') throw new Error('画布背景图不能是网络位置或指向网络的链接')
        const resolved = await studioPicturePathForWeb(canvas.backgroundPath)
        if (!resolved) {
          throw new Error(
            backgroundStatus.status === 'missing' ? '画布背景图不存在或不在允许的图片目录中' : '画布背景图不在允许的图片目录中',
          )
        }
        canvases.push({ ...canvas, backgroundPath: resolved })
      }
      const saved = saveProject({ ...project, canvases })
      // Same mask pruning contract as the desktop IPC save: never drop a mask a job reads or undo holds.
      void pruneProjectMasks(saved, activeJobInputPaths(), keepMasks).catch(() => undefined)
      return saved
    }
    default:
      throw new Error(`网页版暂不支持该操作：${channel}`)
  }
}
