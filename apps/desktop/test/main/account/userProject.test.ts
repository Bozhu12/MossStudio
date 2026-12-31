import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listProjects } from '@main/services/projects'
import { ensureUserProject, userProjectId } from '@main/services/account/userProject'
import { useTempDataRoot } from '@test/helpers/tempDir'

const dataRoot = useTempDataRoot()

describe('one project per user', () => {
  it('derives a stable, identifier-bearing folder id from the email', () => {
    const id = userProjectId('Alice.Smith+tag@Example.com')
    expect(id).toMatch(/^user-alicesmithtag-[0-9a-f]{8}$/)
    expect(userProjectId('alice.smith+tag@example.com')).toBe(id)
    expect(userProjectId('bob@example.com')).not.toBe(id)
    expect(userProjectId('***@example.com')).toMatch(/^user-user-[0-9a-f]{8}$/)
    expect(id.length).toBeLessThanOrEqual(120)
  })

  it('creates the project folder under the data root with a valid project document', () => {
    const ensured = ensureUserProject('alice@example.com')
    expect(ensured.created).toBe(true)
    expect(ensured.projectId).toBe(userProjectId('alice@example.com'))
    expect(ensured.dir).toBe(join(dataRoot(), 'projects', ensured.projectId))
    expect(existsSync(ensured.dir)).toBe(true)
    expect(existsSync(join(ensured.dir, 'assets'))).toBe(true)

    const doc = JSON.parse(readFileSync(join(ensured.dir, 'project.json'), 'utf8')) as {
      id: string
      name: string
      schemaVersion: number
      canvases: unknown[]
    }
    expect(doc.id).toBe(ensured.projectId)
    expect(doc.name).toBe('alice 的项目')
    expect(doc.schemaVersion).toBe(3)
    expect(doc.canvases).toHaveLength(1)
    expect(listProjects().map((project) => project.id)).toContain(ensured.projectId)
  })

  it('reuses an existing user project on later logins and keeps its content', () => {
    const first = ensureUserProject('bob@example.com')
    const projectFile = join(first.dir, 'project.json')
    const original = readFileSync(projectFile, 'utf8')
    const edited = original.replace('"name": "bob 的项目"', '"name": "改过的名字"')
    writeFileSync(projectFile, edited)
    const second = ensureUserProject('bob@example.com')
    expect(second.created).toBe(false)
    expect(second.projectId).toBe(first.projectId)
    expect(readFileSync(projectFile, 'utf8')).toContain('改过的名字')
  })

  it('reuses the project id stored in the user table when there is one', () => {
    const ensured = ensureUserProject('carol@example.com', 'user-carol-existing')
    expect(ensured.projectId).toBe('user-carol-existing')
    expect(existsSync(join(dataRoot(), 'projects', 'user-carol-existing', 'project.json'))).toBe(true)
    // A stale invalid id from the table falls back to the derived id.
    const fallback = ensureUserProject('dave@example.com', '../escape')
    expect(fallback.projectId).toBe(userProjectId('dave@example.com'))
    mkdirSync(join(dataRoot(), 'projects'), { recursive: true })
  })
})
