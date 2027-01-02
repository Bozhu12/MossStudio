import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestProject } from 'vitest/node'
import { buildE2eApp, buildWebApp } from './build.mts'

declare module 'vitest' {
  export interface ProvidedContext {
    e2eAppDir: string
    e2eWebDir: string
  }
}

/** One renderer build per run, shared by every spec file. */
export default async function setup(project: TestProject): Promise<() => void> {
  const outDir = process.env['E2E_APP_DIR'] ?? mkdtempSync(join(tmpdir(), 'mossstudio-e2e-app-'))
  const webDir = join(outDir, 'web')
  if (!process.env['E2E_SKIP_BUILD']) {
    await buildE2eApp(outDir)
    await buildWebApp(webDir)
  }
  project.provide('e2eAppDir', outDir)
  project.provide('e2eWebDir', webDir)
  return () => {
    if (!process.env['E2E_APP_DIR']) rmSync(outDir, { recursive: true, force: true })
  }
}
