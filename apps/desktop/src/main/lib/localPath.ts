import { readlinkSync, realpathSync } from 'node:fs'
import { readlink, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, parse, resolve } from 'node:path'
import type { Settings } from '@shared/types'

/**
 * Variables a model path in another app's config may use. Anything else stays
 * unexpanded, so a planted config cannot pull a secret such as a token into a
 * path the app then opens.
 */
const PATH_VARIABLES = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramFiles', 'ProgramFiles(x86)']

/** Paths compare case-insensitively on Windows. */
export function modelPathKey(path: string): string {
  return process.platform === 'win32' ? path.toLowerCase() : path
}

function pathVariable(name: string): string | undefined {
  const known = PATH_VARIABLES.find((item) => (process.platform === 'win32' ? item.toLowerCase() === name.toLowerCase() : item === name))
  if (!known) return undefined
  return known === 'HOME' ? homedir() : process.env[known]
}

/** Expands `~` and the allowed variables in `${X}`, `$X` and `%X%` form; other variables are left as written. */
export function expandPathVariables(path: string): string {
  return path
    .replace(/^~(?=$|[\\/])/, homedir())
    .replace(
      /\$\{([^}]{1,64})\}|\$([A-Za-z_][A-Za-z0-9_]{0,63})|%([^%]{1,64})%/g,
      (match: string, braced?: string, plain?: string, windows?: string) => pathVariable(braced ?? plain ?? windows ?? '') ?? match,
    )
}

/**
 * A path that opening would send over the network: UNC shares (also WebDAV `\\host@SSL\…`),
 * `\\?\` and `\\.\` device paths, NT `\??\` paths (which `realpath` hands to Windows unchanged),
 * and URLs. Opening one on Windows authenticates with the
 * person's NTLM hash, so only a folder the person picked may be one.
 */
export function isNetworkPath(path: string): boolean {
  return path.startsWith('\\\\') || path.startsWith('//') || /^\\\?\?\\/.test(path) || /^[a-z][a-z0-9+.-]*:\/\//i.test(path)
}

type LinkRead = { link: false } | { link: true; target: string } | { unsafe: true }
const LINK_ABSENT = new Set(['EINVAL', 'ENOENT', 'ENOTDIR'])
const MAX_LINK_DEPTH = 32

async function readLinkAt(path: string): Promise<LinkRead> {
  try {
    return { link: true, target: await readlink(path) }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code && LINK_ABSENT.has(code) ? { link: false } : { unsafe: true }
  }
}

function readLinkAtSync(path: string): LinkRead {
  try {
    return { link: true, target: readlinkSync(path) }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code && LINK_ABSENT.has(code) ? { link: false } : { unsafe: true }
  }
}

function chainOf(path: string): string[] {
  const chain: string[] = []
  let current = resolve(path)
  for (;;) {
    chain.push(current)
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return chain.reverse()
}

/** A source policy is the only place that decides what a request may reach. */
export interface SourcePolicy {
  readonly web: boolean
  readonly allowNetwork: boolean
  /** Desktop folders the person explicitly registered; the only network paths a desktop job may use. */
  readonly authorizedRoots: readonly string[]
}

export const DENY_SOURCE_POLICY: SourcePolicy = { web: true, allowNetwork: false, authorizedRoots: [] }

/** The only source-policy factory; omitting `web` is fail-closed (network denied). */
export function resolveSourcePolicy(settings: Pick<Settings, 'modelSources'>, web = true): SourcePolicy {
  const authorizedRoots = web
    ? []
    : (settings.modelSources ?? []).filter((source) => source.desktopAuthorized === true).map((source) => source.path)
  return { web, allowNetwork: !web, authorizedRoots }
}

function authorizedNetworkPath(path: string, roots: readonly string[] | undefined): boolean {
  if (!roots?.length) return false
  const key = (value: string): string => modelPathKey(resolve(value)).replace(/\\/g, '/').replace(/\/+$/, '')
  const target = key(path)
  return roots.some((root) => {
    const base = key(root)
    return target === base || target.startsWith(base + '/')
  })
}

async function pathHasNetworkLink(
  path: string,
  seen: Set<string>,
  depth: number,
  roots?: readonly string[],
): Promise<boolean> {
  if (!path) return true
  if (isNetworkPath(path)) return !authorizedNetworkPath(path, roots)
  const full = resolve(path)
  if (isNetworkPath(full)) return !authorizedNetworkPath(full, roots)
  if (depth > MAX_LINK_DEPTH || seen.has(full)) return true
  const nextSeen = new Set(seen)
  nextSeen.add(full)
  for (const part of chainOf(full)) {
    const result = await readLinkAt(part)
    if ('unsafe' in result) return true
    if (!result.link) continue
    const target = isAbsolute(result.target) ? result.target : resolve(dirname(part), result.target)
    if (isNetworkPath(target)) {
      if (!authorizedNetworkPath(target, roots)) return true
      continue
    }
    if (await pathHasNetworkLink(target, nextSeen, depth + 1, roots)) return true
  }
  return false
}

function pathHasNetworkLinkSync(path: string, seen: Set<string>, depth: number, roots?: readonly string[]): boolean {
  if (!path) return true
  if (isNetworkPath(path)) return !authorizedNetworkPath(path, roots)
  const full = resolve(path)
  if (isNetworkPath(full)) return !authorizedNetworkPath(full, roots)
  if (depth > MAX_LINK_DEPTH || seen.has(full)) return true
  const nextSeen = new Set(seen)
  nextSeen.add(full)
  for (const part of chainOf(full)) {
    const result = readLinkAtSync(part)
    if ('unsafe' in result) return true
    if (!result.link) continue
    const target = isAbsolute(result.target) ? result.target : resolve(dirname(part), result.target)
    if (isNetworkPath(target)) {
      if (!authorizedNetworkPath(target, roots)) return true
      continue
    }
    if (pathHasNetworkLinkSync(target, nextSeen, depth + 1, roots)) return true
  }
  return false
}

export async function linksToNetwork(path: string): Promise<boolean> {
  const result = await readLinkAt(path)
  if ('unsafe' in result) return true
  return result.link && isNetworkPath(result.target)
}

export async function pathLinksToNetwork(path: string): Promise<boolean> {
  return pathHasNetworkLink(path, new Set(), 0)
}

export function pathLinksToNetworkSync(path: string): boolean {
  return pathHasNetworkLinkSync(path, new Set(), 0)
}

export interface LocalPathOptions {
  allowNetwork?: boolean
  authorizedRoots?: readonly string[]
}

export type LocalPathResolution = { status: 'ok'; path: string } | { status: 'missing' } | { status: 'unsafe' }

export async function resolveLocalPathStatus(path: string, options: LocalPathOptions = {}): Promise<LocalPathResolution> {
  if (!path) return { status: 'missing' }
  if (!options.allowNetwork && (await pathHasNetworkLink(path, new Set(), 0))) return { status: 'unsafe' }
  if (options.allowNetwork && (await pathHasNetworkLink(path, new Set(), 0, options.authorizedRoots))) return { status: 'unsafe' }
  try {
    return { status: 'ok', path: await realpath(path) }
  } catch {
    return { status: 'missing' }
  }
}

export async function resolveLocalPath(path: string, options: LocalPathOptions = {}): Promise<string | null> {
  const result = await resolveLocalPathStatus(path, options)
  return result.status === 'ok' ? result.path : null
}

export function resolveLocalPathSyncStatus(path: string, options: LocalPathOptions = {}): LocalPathResolution {
  if (!path) return { status: 'missing' }
  if (!options.allowNetwork && pathHasNetworkLinkSync(path, new Set(), 0)) return { status: 'unsafe' }
  if (options.allowNetwork && pathHasNetworkLinkSync(path, new Set(), 0, options.authorizedRoots)) return { status: 'unsafe' }
  try {
    return { status: 'ok', path: realpathSync(path) }
  } catch {
    return { status: 'missing' }
  }
}

export function resolveLocalPathSync(path: string, options: LocalPathOptions = {}): string | null {
  const result = resolveLocalPathSyncStatus(path, options)
  return result.status === 'ok' ? result.path : null
}

/** Folders removable disks are mounted under on Linux and macOS; a missing folder right below one is a missing disk. */
const MOUNT_PARENTS = ['/media', '/mnt', '/run/media', '/Volumes']

/**
 * Why a file the person added is not there: `drive` when the disk it was on is
 * not plugged in (its drive letter, or its mount folder under /media, /mnt or
 * /Volumes, is gone), else `file`. Only local folders are read: a network path
 * is always `file`, so a share is never contacted.
 */
export async function missingPlace(path: string): Promise<'drive' | 'file'> {
  if (isNetworkPath(path)) return 'file'
  const exists = async (folder: string): Promise<boolean> => Boolean(await stat(folder).catch(() => null))
  const full = resolve(path)
  const root = parse(full).root
  if (/^[a-z]:[\\/]?$/i.test(root)) return (await exists(root)) ? 'file' : 'drive'
  // The nearest folder that is still there, and the gone one just below it.
  let gone = full
  let folder = dirname(full)
  while (folder !== root && !(await exists(folder))) {
    gone = folder
    folder = dirname(folder)
  }
  if (gone === full) return 'file'
  // Desktop Linux mounts a disk one level deeper, under the user's own folder in /media or /run/media.
  return MOUNT_PARENTS.includes(folder) || ['/media', '/run/media'].includes(dirname(folder)) ? 'drive' : 'file'
}
