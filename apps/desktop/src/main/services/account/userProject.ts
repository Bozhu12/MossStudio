/**
 * 一人一项目: every account gets its own project folder under
 * `<data root>/projects/<id>`, with the email identifier in the folder name.
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { normalizeEmail } from '@shared/account'
import type { ProjectDocument } from '@shared/types'
import { createUserProject, projectsRootDir } from '../projects'

export function userProjectId(email: string): string {
  const normalized = normalizeEmail(email)
  const local = (normalized.split('@')[0] ?? 'user').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'user'
  const hash = createHash('sha256').update(normalized).digest('hex').slice(0, 8)
  return `user-${local}-${hash}`
}

export interface EnsuredUserProject {
  projectId: string
  dir: string
  project: ProjectDocument
  created: boolean
}

export function ensureUserProject(email: string, existingId?: string): EnsuredUserProject {
  const projectId = existingId && /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(existingId) ? existingId : userProjectId(email)
  const local = (normalizeEmail(email).split('@')[0] ?? 'user').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'user'
  const { project, created } = createUserProject(projectId, `${local} 的项目`)
  return { projectId, dir: join(projectsRootDir(), projectId), project, created }
}

/** The local owner's own project for no-login local use; reuses any previous owner project. */
export function ensureOwnerProject(existingId?: string): EnsuredUserProject {
  const projectId = existingId && /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(existingId) ? existingId : 'owner-local'
  const { project, created } = createUserProject(projectId, '本机项目')
  return { projectId, dir: join(projectsRootDir(), projectId), project, created }
}
