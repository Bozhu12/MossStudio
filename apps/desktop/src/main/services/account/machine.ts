/** Stable per-computer code bound to each activated account. */
import { createHash } from 'node:crypto'
import { hostname, networkInterfaces, platform } from 'node:os'

export interface MachineSources {
  hostname?: string
  platform?: string
  macs?: string[]
}

function interfaceMacs(): string[] {
  const macs: string[] = []
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.internal) continue
      const mac = entry.mac.toLowerCase()
      if (mac && mac !== '00:00:00:00:00:00') macs.push(mac)
    }
  }
  return macs.sort()
}

export function machineCode(sources: MachineSources = {}): string {
  const host = sources.hostname ?? hostname()
  const os = sources.platform ?? platform()
  const macs = (sources.macs ?? interfaceMacs()).slice().sort()
  const digest = createHash('sha256')
    .update(`${host}|${os}|${macs.join(',')}`)
    .digest('hex')
    .slice(0, 16)
    .toUpperCase()
  return `${digest.slice(0, 4)}-${digest.slice(4, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}`
}
