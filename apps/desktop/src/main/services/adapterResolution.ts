import type { Settings } from '@shared/types'
import { AdapterResolutionError, normalizeCanvasAdapters, resolveAdapterSelection, type ResolvedLora } from '@shared/adapters'
import { DENY_SOURCE_POLICY, resolveLocalPath, type SourcePolicy } from '../lib/localPath'
import { findAdapterName, resolveAdapterFile } from './models'

export { AdapterResolutionError }
export type { ResolvedLora }

export interface ResolveAdapterOptions {
  /** Set when the job runs on a remote engine host. */
  hostId?: string
  /** Server-side source policy for adapter resolution. */
  policy?: SourcePolicy
}

/**
 * Turn the Canvas' model-library ids into weight files the engine can open.
 *
 * Resolution happens right before the job starts, never at save time: a project
 * keeps ids so moving or reinstalling the library cannot leave it pointing at a
 * stale path. Both the IPC path and the HTTP backend go through here — missing
 * or unsupported adapters fail loudly with a message the Studio shows verbatim.
 */
export async function resolveCanvasAdapters(
  settings: Settings,
  input: unknown,
  options: ResolveAdapterOptions = {},
): Promise<ResolvedLora[]> {
  // Strength 0 turns a LoRA off, as in the Studio: it is neither required nor sent.
  const adapters = normalizeCanvasAdapters(input).filter((adapter) => adapter.strength > 0)
  if (!adapters.length) return []
  if (options.hostId) {
    throw new AdapterResolutionError('远端引擎暂不支持 LoRA：请把此 Canvas 切换到本机 MossInfer，或先移除 LoRA')
  }
  const policy = options.policy ?? DENY_SOURCE_POLICY
  const resolved = await resolveAdapterSelection(adapters, {
    resolveFile: (id) => resolveAdapterFile(settings, id, policy),
    nameOf: (id) => findAdapterName(settings, id, policy),
  })
  const safe: ResolvedLora[] = []
  for (const adapter of resolved) {
    const path = await resolveLocalPath(adapter.path, policy)
    if (!path) throw new AdapterResolutionError('LoRA 权重位于网络位置或无法读取，请改到本机文件夹后再生成')
    safe.push({ ...adapter, path })
  }
  return safe
}
