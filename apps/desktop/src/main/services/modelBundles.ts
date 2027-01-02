import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isSingleFile, RUNTIME_CONFIG_ID } from '@shared/modelCombos'
import { isSharedModelId } from '@shared/sharedModels'
import type { ModelBinding, ModelBundle, Settings } from '@shared/types'
import { isInside, paths } from '../lib/paths'
import { DENY_SOURCE_POLICY, modelPathKey, resolveLocalPathStatus, resolveSourcePolicy, type SourcePolicy } from '../lib/localPath'
import { componentSnapshot, getCatalog } from './models'
import { fileSize, linkInPlace, materialize, safePath } from './modelFiles'
import { requireSharedWeight } from './modelSources'

export function bundleBinding(bundle: ModelBundle): ModelBinding {
  return { bundleId: bundle.id, ...bundle.components }
}

const ROLES = [
  ['dit', 'dit'],
  ['textEncoder', 'text_encoder'],
  ['vae', 'vae'],
] as const

/**
 * A binding the engine can load: three MOSS-Image parts of the right roles,
 * either all diffusers folders or all single files (which load next to the
 * bundle's runtime-config folder).
 */
export async function validateBinding(
  binding: ModelBinding,
  settings: Settings,
  policy: SourcePolicy = resolveSourcePolicy(settings, false),
): Promise<ModelBundle> {
  const catalog = await getCatalog(settings, false, policy)
  const bundle = catalog.bundles.find((b) => b.id === binding.bundleId)
  if (!bundle) throw new Error('模型组合不存在，请重新选择')
  const parts = ROLES.map(([key, role]) => {
    const model = catalog.models.find((m) => m.id === binding[key])
    return model && model.role === role && model.family === 'moss-image' ? model : null
  })
  const formats = new Set(parts.map((model) => model?.format))
  const support = catalog.models.find((m) => m.id === bundle.support)
  const valid =
    parts.every(Boolean) && formats.size === 1 && (formats.has('diffusers') || (formats.has('comfyui') && support?.role === 'support'))
  if (!valid) throw new Error('请选择与 MOSS 兼容的组件：主模型、文本编码器和 VAE 需要都是 Diffusers 文件夹，或都是单文件')
  return bundle
}

/**
 * What the engine loads: a folder with the configs and tokenizer (`model`),
 * and, for a part chosen as a single file, that file, which replaces the
 * part's weights in the folder.
 */
export interface PreparedModelSource {
  model: string
  directFolder?: boolean
  ditFile?: string
  textEncoderFile?: string
  vaeFile?: string
  /** The resolved bundle: its tier and hardware needs decide how the job runs. */
  bundle: ModelBundle
}

/** The one weight file of a downloaded single-file part. */
async function componentFile(id: string, settings: Settings, policy: SourcePolicy): Promise<string> {
  const { model, record, root } = await componentSnapshot(id, settings, policy)
  const weights = record.entries.filter((file) => file.path.endsWith('.safetensors'))
  if (weights.length !== 1) throw new Error(`组件文件不完整：${model.name}。请在模型库修复组件。`)
  const status = await resolveLocalPathStatus(safePath(root, weights[0]!.path), policy)
  if (status.status !== 'ok' || !isInside(root, status.path) || status.path === root) throw new Error(`组件文件不完整：${model.name}。请在模型库修复组件。`)
  return status.path
}

const SLOT_ROLES = [
  ['dit', 'dit'],
  ['textEncoder', 'text_encoder'],
  ['vae', 'vae'],
] as const

/**
 * Resolve a binding to what the engine can load. Parts that are folders are
 * linked into a prepared bundle folder; a single file (a download from a
 * single-file repository, or the person's own file) goes to the engine where it
 * is, beside the config folder (`moss-runtime-config`). Nothing is copied.
 */
export async function prepareModelSource(
  binding: ModelBinding,
  settings: Settings,
  policy: SourcePolicy = resolveSourcePolicy(settings, false),
): Promise<PreparedModelSource> {
  const catalog = await getCatalog(settings, false, policy)
  const bundle = catalog.bundles.find((b) => b.id === binding.bundleId)
  if (!bundle) throw new Error('模型组合不存在，请重新选择')
  // A shared diffusers folder is already the whole model the engine loads; nothing is prepared or linked.
  const full = catalog.models.find((entry) => entry.id === bundle.id && entry.role === 'full' && isSharedModelId(entry.id))
  if (full) return { model: await requireSharedWeight(full.id, full.name, policy), bundle, directFolder: true }
  const parts = SLOT_ROLES.map(([key, role]) => {
    const model = catalog.models.find((entry) => entry.id === binding[key])
    if (!model || model.role !== role) throw new Error('模型组合里的部件不对，请重新选择')
    return model
  })
  const singles = parts.filter(isSingleFile)
  if (!singles.length) return { model: await prepareModelBundle(binding, settings, policy), bundle }
  const folderIds = [...parts.filter((part) => !isSingleFile(part)).map((part) => part.id), RUNTIME_CONFIG_ID]
  const model = await materializeBundle(binding.bundleId, folderIds, settings, policy)
  // One after another, so a missing part is named in the order 主模型, 文本编码器, VAE.
  const files: Array<string | undefined> = []
  for (const part of parts) {
    if (!isSingleFile(part)) files.push(undefined)
    else if (part.provider === 'local' || part.tags.includes('local-file')) {
      // The person's own file (also one standing in for a catalog part), used where it is.
      const path = isSharedModelId(part.id)
        ? await requireSharedWeight(part.id, part.name, policy)
        : part.installed
          ? part.localPath
          : undefined
      if (!path) throw new Error(`找不到「${part.name}」的文件，请在「模型」页点「重新找到…」`)
      files.push(path)
    } else files.push(await componentFile(part.id, settings, policy))
  }
  const [ditFile, textEncoderFile, vaeFile] = files
  return {
    model,
    ...(ditFile ? { ditFile } : {}),
    ...(textEncoderFile ? { textEncoderFile } : {}),
    ...(vaeFile ? { vaeFile } : {}),
    bundle,
  }
}

export async function prepareModelBundle(
  binding: ModelBinding,
  settings: Settings,
  policy: SourcePolicy = resolveSourcePolicy(settings, false),
): Promise<string> {
  const bundle = await validateBinding(binding, settings, policy)
  return materializeBundle(binding.bundleId, [binding.dit, binding.textEncoder, binding.vae, bundle.support], settings, policy)
}

/**
 * A diffusers folder of these parts, hard-linked from their downloads (or the
 * person's folder) into `<models root>/bundles/<key>/`, reused while its
 * manifest and file sizes match. A path two parts share is taken from the first.
 */
async function materializeBundle(
  bundleId: string,
  ids: string[],
  settings: Settings,
  policy: SourcePolicy,
): Promise<string> {
  return (await bundleFolder(bundleId, ids, settings, true, policy)).path
}

/**
 * Where prepareModelBundle puts (or has put) this binding's folder, without writing anything:
 * the matching folder when there is one, else the one it would create.
 */
export async function plannedBundleFolder(
  binding: ModelBinding,
  settings: Settings,
  policy: SourcePolicy = resolveSourcePolicy(settings, false),
): Promise<string> {
  const bundle = await validateBinding(binding, settings, policy)
  return (await bundleFolder(binding.bundleId, [binding.dit, binding.textEncoder, binding.vae, bundle.support], settings, false, policy))
    .path
}

async function bundleFolder(
  bundleId: string,
  ids: string[],
  settings: Settings,
  create: boolean,
  policy: SourcePolicy,
): Promise<{ path: string }> {
  const components = await Promise.all(ids.map((id) => componentSnapshot(id, settings, policy)))
  const manifest = {
    version: 1,
    bundleId,
    components: components.map(({ model, record }) => ({
      id: model.id,
      role: model.role,
      repo: model.repo,
      revision: record.sha,
      precision: model.precision,
    })),
  }
  const text = JSON.stringify(manifest, null, 2)
  const key = createHash('sha256').update(text).digest('hex').slice(0, 24)
  const modelsRoot = paths.models(settings.modelsRoot)
  const modelsStatus = await resolveLocalPathStatus(modelsRoot, policy)
  if (modelsStatus.status === 'unsafe') throw new Error('模型目录不安全，不能是网络位置或指向网络的链接')
  const root = join(modelsStatus.status === 'ok' ? modelsStatus.path : resolve(modelsRoot), 'bundles')
  const rootStatus = await resolveLocalPathStatus(root, policy)
  if (rootStatus.status === 'unsafe' || (rootStatus.status === 'ok' && modelPathKey(rootStatus.path) !== modelPathKey(resolve(root)))) {
    throw new Error('模型组合缓存目录不安全')
  }
  const canonicalRoot = rootStatus.status === 'ok' ? rootStatus.path : null
  let target = join(canonicalRoot ?? root, key)
  const expected: Array<{ source: string; path: string; local?: boolean }> = []
  const taken = new Set<string>()
  for (const { model, record, root: snapshot, local } of components) {
    for (const file of record.entries) {
      let path: string
      if (model.role === 'support') path = file.path
      else if (model.role === 'text_encoder' && file.path.startsWith('tokenizer/')) path = file.path
      else {
        const prefix = model.subfolder ? `${model.subfolder}/` : ''
        if (!file.path.startsWith(prefix)) continue
        const folder = model.role === 'dit' ? 'transformer' : model.role === 'vae' ? 'vae' : 'text_encoder'
        path = `${folder}/${file.path.slice(prefix.length)}`
      }
      if (taken.has(path)) continue
      taken.add(path)
      expected.push({ source: safePath(snapshot, file.path), path, ...(local ? { local } : {}) })
    }
  }
  const candidates = canonicalRoot ? await readdir(canonicalRoot).catch(() => [] as string[]) : []
  for (const name of candidates.filter((name) => (name === key || name.startsWith(`${key}-`)) && !name.includes('.tmp-'))) {
    if (!canonicalRoot) break
    const candidate = join(canonicalRoot, name)
    try {
      const candidateStatus = await resolveLocalPathStatus(candidate, policy)
      if (candidateStatus.status !== 'ok' || candidateStatus.path === canonicalRoot || !isInside(canonicalRoot, candidateStatus.path)) continue
      const folder = candidateStatus.path
      const manifestStatus = await resolveLocalPathStatus(join(folder, 'clover_model.json'), policy)
      if (manifestStatus.status !== 'ok' || !isInside(folder, manifestStatus.path)) continue
      if ((await readFile(manifestStatus.path, 'utf8')) !== text) continue
      const matching = await Promise.all(
        expected.map(async (f) => {
          const targetStatus = await resolveLocalPathStatus(safePath(folder, f.path), policy)
          if (targetStatus.status !== 'ok' || !isInside(folder, targetStatus.path)) return false
          const sourceStatus = await resolveLocalPathStatus(f.source, policy)
          if (sourceStatus.status !== 'ok') return false
          return (await fileSize(targetStatus.path)) === (await fileSize(sourceStatus.path))
        }),
      )
      if (matching.every(Boolean)) return { path: folder }
    } catch {
      /* Ignore incomplete or damaged materializations. */
    }
  }
  if (!create) return { path: target }
  if (candidates.includes(key)) target = join(canonicalRoot ?? root, `${key}-${randomUUID().slice(0, 8)}`)
  await mkdir(canonicalRoot ?? root, { recursive: true })
  const staging = join(canonicalRoot ?? root, `${key}.tmp-${randomUUID()}`)
  await mkdir(staging)
  try {
    // Files of a registered local folder are linked, never copied.
    for (const file of expected) await (file.local ? linkInPlace : materialize)(file.source, safePath(staging, file.path))
    await writeFile(join(staging, 'clover_model.json'), text)
    // Existing immutable bundles may still be open in another process. Leave them alone.
    try {
      await rename(staging, target)
    } catch (error) {
      if ((await fileSize(join(target, 'clover_model.json'))) < 0) throw error
      if ((await readFile(join(target, 'clover_model.json'), 'utf8')) !== text) throw error
      for (const file of expected) if ((await fileSize(safePath(target, file.path))) !== (await fileSize(file.source))) throw error
    }
    return { path: target }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
