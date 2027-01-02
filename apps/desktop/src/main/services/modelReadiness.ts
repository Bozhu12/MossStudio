import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DENY_SOURCE_POLICY, resolveLocalPathStatus, type SourcePolicy } from '../lib/localPath'
import { isInside } from '../lib/paths'
import { fileSize, validateSnapshot, type ModelFile } from './modelFiles'

export async function resolveLegacyModelPath(dir: string, policy: SourcePolicy = DENY_SOURCE_POLICY): Promise<string | null> {
  try {
    const rootStatus = await resolveLocalPathStatus(dir, policy)
    if (rootStatus.status !== 'ok') return null
    const root = rootStatus.path
    const inside = async (target: string): Promise<string | null> => {
      const status = await resolveLocalPathStatus(target, policy)
      if (status.status !== 'ok' || status.path === root || !isInside(root, status.path)) return null
      return status.path
    }
    if (await inside(join(root, 'model_index.json'))) return root
    const ref = await inside(join(root, 'refs', 'main'))
    if (!ref) return null
    const sha = (await readFile(ref, 'utf8')).trim()
    if (!/^[a-f0-9]{40,64}$/.test(sha)) return null
    const target = join(root, 'snapshots', sha)
    const snapshot = await resolveLocalPathStatus(target, policy)
    if (snapshot.status === 'ok') return isInside(root, snapshot.path) && snapshot.path !== root ? snapshot.path : null
    if (snapshot.status === 'unsafe') return null
    const parent = await resolveLocalPathStatus(join(root, 'snapshots'), policy)
    if (parent.status === 'unsafe') return null
    if (parent.status === 'ok' && (parent.path === root || !isInside(root, parent.path))) return null
    return target
  } catch {
    return null
  }
}

export async function legacyModelReady(path: string, policy: SourcePolicy = DENY_SOURCE_POLICY): Promise<boolean> {
  try {
    const root = await resolveLegacyModelPath(path, policy)
    if (!root) return false
    const files: ModelFile[] = []
    const walk = async (dir: string, prefix = ''): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const rel = prefix + entry.name
        if (entry.isDirectory()) await walk(join(dir, entry.name), `${rel}/`)
        else if (entry.isFile() && !rel.endsWith('.part')) files.push({ path: rel, size: await fileSize(join(dir, entry.name)), oid: null })
      }
    }
    await walk(root)
    for (const [role, folder] of [
      ['dit', 'transformer'],
      ['text_encoder', 'text_encoder'],
      ['vae', 'vae'],
      ['support', ''],
    ]) {
      if (!(await validateSnapshot(root, files, role!, folder, policy))) return false
    }
    return true
  } catch {
    return false
  }
}
