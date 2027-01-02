import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ProjectCanvas, ProjectDocument, ProjectSummary } from '@shared/types'
import { codedError } from '../lib/codedError'
import { modelPathKey, resolveLocalPathSyncStatus } from '../lib/localPath'
import { isInside, paths } from '../lib/paths'

function projectsRoot(): string {
  return join(paths.root(), 'projects')
}

/** Project ids name a folder under projects/; anything else (e.g. '..') must never reach the filesystem. */
export const PROJECT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/

function canonicalLocalPath(path: string, label: string): string {
  const status = resolveLocalPathSyncStatus(path)
  if (status.status === 'unsafe') throw codedError('E_INPUT', `${label}不能是网络位置或指向网络的链接`)
  if (status.status === 'ok') return status.path
  const absolute = resolve(path)
  const absoluteExists = (target: string): boolean => {
    try {
      lstatSync(target)
      return true
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') return false
      throw error
    }
  }
  if (absoluteExists(absolute)) throw codedError('E_INPUT', `${label}指向的位置不安全或已失效`)
  let current = absolute
  const tail: string[] = []
  for (;;) {
    const parent = dirname(current)
    if (parent === current) return absolute
    tail.unshift(basename(current))
    const parentStatus = resolveLocalPathSyncStatus(parent)
    if (parentStatus.status === 'unsafe') throw codedError('E_INPUT', `${label}不能是网络位置或指向网络的链接`)
    if (parentStatus.status === 'ok') return join(parentStatus.path, ...tail)
    if (absoluteExists(parent)) throw codedError('E_INPUT', `${label}指向的位置不安全或已失效`)
    current = parent
  }
}

function projectsRootCanonical(): string {
  const expected = join(canonicalLocalPath(paths.root(), '数据目录'), 'projects')
  const actual = canonicalLocalPath(projectsRoot(), '项目目录')
  if (modelPathKey(actual) !== modelPathKey(expected)) {
    throw codedError('E_INPUT', '项目目录不安全，不能指向项目根目录之外的位置')
  }
  return join(paths.root(), 'projects')
}

function assertDirectTarget(path: string, label: string): void {
  const status = resolveLocalPathSyncStatus(path)
  if (status.status === 'unsafe') throw codedError('E_INPUT', `${label}不能是网络位置或指向网络的链接`)
  if (status.status === 'ok') {
    if (modelPathKey(status.path) !== modelPathKey(resolve(path))) {
      throw codedError('E_INPUT', `${label}不安全，不能指向其他位置`)
    }
    return
  }
  let exists = false
  try {
    lstatSync(path)
    exists = true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
  }
  if (exists) throw codedError('E_INPUT', `${label}指向的位置不安全或已失效`)
}

function checkedProjectPath(id: string, ...parts: string[]): string {
  if (!PROJECT_ID_PATTERN.test(id)) throw new Error(`Invalid project id: ${JSON.stringify(id)}`)
  const canonicalRoot = join(canonicalLocalPath(paths.root(), '数据目录'), 'projects')
  const actualRoot = canonicalLocalPath(projectsRoot(), '项目目录')
  if (modelPathKey(actualRoot) !== modelPathKey(canonicalRoot)) {
    throw codedError('E_INPUT', '项目目录不安全，不能指向项目根目录之外的位置')
  }
  const expected = join(canonicalRoot, id, ...parts)
  const lexical = join(projectsRoot(), id, ...parts)
  const actual = canonicalLocalPath(lexical, '项目目录')
  if (modelPathKey(actual) !== modelPathKey(expected)) {
    throw codedError('E_INPUT', '项目目录不安全，不能指向项目根目录之外的位置')
  }
  return lexical
}

/** Where a project's pictures live (imported images, painted masks, backgrounds). */
export function projectAssetsDir(id: string): string {
  return checkedProjectPath(id, 'assets')
}

/** True when `file` names something under `projects/<valid id>/assets/` (lexically; callers resolve symlinks first). */
export function isProjectAssetPath(file: string): boolean {
  const rel = relative(resolve(projectsRoot()), resolve(file))
  if (!rel || isAbsolute(rel)) return false
  const parts = rel.split(sep)
  return parts.length >= 3 && PROJECT_ID_PATTERN.test(parts[0]!) && parts[1] === 'assets' && !parts.includes('..')
}

/** True when `file` is a symlink-resolved path inside a project's assets folder anchored to the trusted data root. */
export function isProjectAssetRealPath(file: string): boolean {
  try {
    const root = canonicalLocalPath(paths.root(), '数据目录')
    const projects = join(root, 'projects')
    if (!isInside(projects, file) || modelPathKey(projects) === modelPathKey(file)) return false
    const actualRoot = canonicalLocalPath(projectsRoot(), '项目目录')
    if (modelPathKey(actualRoot) !== modelPathKey(projects)) return false
    const rel = relative(projects, file)
    const parts = rel.split(sep)
    if (parts.length < 3 || !PROJECT_ID_PATTERN.test(parts[0]!) || parts[1] !== 'assets' || parts.includes('..')) return false
    const assets = join(projects, parts[0]!, 'assets')
    const actualAssets = canonicalLocalPath(join(paths.root(), 'projects', parts[0]!, 'assets'), '项目目录')
    return modelPathKey(actualAssets) === modelPathKey(assets) && modelPathKey(assets) !== modelPathKey(file) && isInside(assets, file)
  } catch {
    return false
  }
}

/** The folder holding every project (for symlink-resolved containment checks). */
export function projectsRootDir(): string {
  return projectsRoot()
}

function projectFile(id: string): string {
  return checkedProjectPath(id, 'project.json')
}

/** Only the current schema is understood; older project files are simply not opened. */
const SCHEMA_VERSION = 3

function readProject(id: string): ProjectDocument | null {
  try {
    const raw = JSON.parse(readFileSync(projectFile(id), 'utf8')) as ProjectDocument
    if (!raw || typeof raw.id !== 'string') return null
    if (raw.schemaVersion !== SCHEMA_VERSION || !Array.isArray(raw.canvases)) return null
    return raw
  } catch {
    return null
  }
}

function copyAssetFolder(source: string, target: string, depth = 0): void {
  if (depth > 4) return
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const from = join(source, entry.name)
    const to = join(target, entry.name)
    if (entry.isDirectory()) {
      assertDirectTarget(to, '项目素材目录')
      mkdirSync(to, { recursive: true })
      copyAssetFolder(from, to, depth + 1)
    } else if (entry.isFile()) {
      assertDirectTarget(to, '项目素材文件')
      if (!existsSync(to)) copyFileSync(from, to)
    }
  }
}

function writeProject(project: ProjectDocument): void {
  const assets = checkedProjectPath(project.id, 'assets')
  mkdirSync(assets, { recursive: true })
  const file = checkedProjectPath(project.id, 'project.json')
  const temporary = checkedProjectPath(project.id, 'project.json.tmp')
  writeFileSync(temporary, JSON.stringify(project, null, 2), 'utf8')
  renameSync(temporary, file)
}

function summary(project: ProjectDocument): ProjectSummary {
  const canvas = project.canvases.find((item) => item.kind === 'layout') ?? project.canvases[0]
  return {
    id: project.id,
    name: project.name,
    width: canvas?.width ?? 1024,
    height: canvas?.height ?? 1024,
    layerCount: project.canvases.reduce((count, item) => count + item.layers.length, 0),
    seriesId: project.seriesId,
    page: project.page,
    updatedAt: project.updatedAt,
  }
}

export function listProjects(): ProjectSummary[] {
  try {
    return readdirSync(projectsRootCanonical(), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => readProject(entry.name))
      .filter((project): project is ProjectDocument => Boolean(project))
      .map(summary)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  } catch {
    return []
  }
}

export function getProject(id: string): ProjectDocument | null {
  return readProject(id)
}

export interface SaveProjectInput {
  id?: string
  name: string
  canvases: ProjectCanvas[]
  selectedCanvasId?: string
  seriesId?: string
  page?: number
  /** The updatedAt this copy was read from; a newer disk copy is never overwritten silently. */
  expectedUpdatedAt?: string
  copyAssetsFrom?: string
}

export function saveProject(input: SaveProjectInput): ProjectDocument {
  const existing = input.id ? readProject(input.id) : null
  if (input.id && input.expectedUpdatedAt !== undefined) {
    if (!existing) throw codedError('E_PROJECT_CONFLICT', '项目已被删除或在其他位置被修改，请重新载入后再保存')
    if (existing.updatedAt !== input.expectedUpdatedAt) {
      throw codedError('E_PROJECT_CONFLICT', '项目已在其他窗口被修改，请重新载入后再保存')
    }
  }
  if (input.copyAssetsFrom) {
    if (input.id) throw codedError('E_INPUT', 'copyAssetsFrom 只能用于新建副本')
    if (!PROJECT_ID_PATTERN.test(input.copyAssetsFrom) || !readProject(input.copyAssetsFrom)) {
      throw codedError('E_INPUT', '原项目不存在或已被删除，无法另存为副本')
    }
  }
  let nowMs = Date.now()
  const previous = existing ? Date.parse(existing.updatedAt) : Number.NaN
  if (Number.isFinite(previous) && nowMs <= previous) nowMs = previous + 1
  const now = new Date(nowMs).toISOString()
  const id = existing?.id ?? `project-${randomUUID().slice(0, 8)}`
  const targetAssets = checkedProjectPath(id, 'assets')
  let sourceAssets: string | null = null
  if (input.copyAssetsFrom) {
    const sourceStatus = resolveLocalPathSyncStatus(projectAssetsDir(input.copyAssetsFrom))
    if (sourceStatus.status !== 'ok') {
      throw codedError(
        'E_INPUT',
        sourceStatus.status === 'unsafe' ? '原项目的素材路径不安全，无法另存为副本' : '原项目的素材文件夹不存在，无法另存为副本',
      )
    }
    const source = sourceStatus.path
    const expectedSource = join(projectsRootCanonical(), input.copyAssetsFrom, 'assets')
    if (modelPathKey(source) !== modelPathKey(expectedSource)) {
      throw codedError('E_INPUT', '原项目的素材路径不安全，无法另存为副本')
    }
    mkdirSync(targetAssets, { recursive: true })
    copyAssetFolder(source, targetAssets)
    sourceAssets = source
  }
  const copiedPaths: string[] = []
  const remapAsset = (path: string | undefined): string | undefined => {
    if (!path || !sourceAssets) return path
    const rel = relative(sourceAssets, resolve(path))
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return path
    const target = join(resolve(targetAssets), rel)
    copiedPaths.push(target)
    return target
  }
  const persistAsset = (path: string | undefined, assetId: string): string | undefined => {
    if (!path) return path
    const status = resolveLocalPathSyncStatus(path)
    if (status.status === 'unsafe') throw codedError('E_INPUT', '画布引用的图片不能是网络位置或指向网络的链接')
    if (status.status !== 'ok') return path
    const source = status.path
    mkdirSync(targetAssets, { recursive: true })
    const assetRelativePath = relative(resolve(targetAssets), resolve(source))
    if (assetRelativePath && assetRelativePath !== '..' && !assetRelativePath.startsWith(`..${sep}`) && !isAbsolute(assetRelativePath))
      return source
    const safeAssetId = assetId.replace(/[^a-zA-Z0-9_-]/g, '_')
    const target = join(targetAssets, `${safeAssetId}-${basename(source)}`)
    const targetRelativePath = relative(resolve(targetAssets), resolve(target))
    if (!targetRelativePath || targetRelativePath === '..' || targetRelativePath.startsWith(`..${sep}`) || isAbsolute(targetRelativePath)) {
      throw codedError('E_INPUT', '项目素材路径不安全')
    }
    assertDirectTarget(target, '项目素材文件')
    if (source !== target && !existsSync(target)) copyFileSync(source, target)
    return target
  }
  const canvases = input.canvases.map((canvas) => {
    const maskPath = remapAsset(canvas.inputs?.mask?.path)
    const inputs =
      canvas.inputs && maskPath !== canvas.inputs.mask?.path
        ? { ...canvas.inputs, mask: maskPath ? { path: maskPath } : undefined }
        : canvas.inputs
    const imagePath = remapAsset(canvas.imagePath)
    let backgroundPath = remapAsset(canvas.backgroundPath)
    let backgroundResolved = true
    if (backgroundPath) {
      const backgroundStatus = resolveLocalPathSyncStatus(backgroundPath)
      if (backgroundStatus.status === 'unsafe') {
        throw codedError('E_INPUT', '画布背景图不能是网络位置或指向网络的链接')
      }
      if (backgroundStatus.status === 'ok') backgroundPath = backgroundStatus.path
      else backgroundResolved = false
    }
    return {
      ...canvas,
      ...(inputs ? { inputs } : {}),
      ...(imagePath ? { imagePath } : {}),
      backgroundPath: backgroundResolved ? persistAsset(backgroundPath, canvas.id) : backgroundPath,
    }
  })
  for (const path of copiedPaths) {
    if (!existsSync(path)) throw codedError('E_INPUT', `原项目缺少素材「${basename(path)}」，无法完整另存为副本`)
  }
  const selected =
    canvases.find((canvas) => canvas.id === input.selectedCanvasId) ?? canvases.find((canvas) => canvas.kind === 'layout') ?? canvases[0]
  const project: ProjectDocument = {
    schemaVersion: SCHEMA_VERSION,
    id,
    name: input.name.trim() || '未命名 Project',
    canvases,
    selectedCanvasId: selected?.id,
    seriesId: input.seriesId?.trim() || existing?.seriesId || undefined,
    page: input.page ?? existing?.page ?? 1,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }
  writeProject(project)
  return project
}

export function deleteProject(id: string): void {
  const dir = checkedProjectPath(id)
  if (!existsSync(dir)) return
  checkedProjectPath(id, 'assets')
  rmSync(dir, { recursive: true, force: true })
}

/**
 * The one project that belongs to an account: created with a ready-to-use
 * layout canvas the first time, then reused on every later login.
 */
export function createUserProject(id: string, name: string): { project: ProjectDocument; created: boolean } {
  const existing = readProject(id)
  if (existing) return { project: existing, created: false }
  const now = new Date().toISOString()
  const canvas: ProjectCanvas = {
    id: 'layout-1',
    kind: 'layout',
    title: '画面 1',
    x: 0,
    y: 0,
    width: 1024,
    height: 1024,
    summary: { caption: '', meta: [], canvas: 'single' },
    layers: [],
    prompt: '',
    negative: '',
    seed: 0,
    steps: 20,
    cfg: 3,
  }
  const project: ProjectDocument = {
    schemaVersion: SCHEMA_VERSION,
    id,
    name: name.trim() || '我的项目',
    canvases: [canvas],
    selectedCanvasId: canvas.id,
    createdAt: now,
    updatedAt: now,
  }
  writeProject(project)
  return { project, created: true }
}
