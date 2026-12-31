// Validates a shoot remote asset index against schema.json, then against the cross-field rules
// JSON Schema cannot state: real dates, unique ids, known sources, the host whitelist and the
// rating/nsfw agreement.
//
//   node tools/shoot-index/validate.mjs [path-to-index.json]
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = dirname(fileURLToPath(import.meta.url))
const schema = JSON.parse(readFileSync(resolve(dir, 'schema.json'), 'utf8'))
const target = resolve(process.argv[2] ?? resolve(dir, 'index.json'))
const index = JSON.parse(readFileSync(target, 'utf8'))

const problems = []

function typeMatches(value, type) {
  if (type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value)
  if (type === 'array') return Array.isArray(value)
  if (type === 'integer') return Number.isInteger(value)
  return typeof value === type
}

function check(value, node, path) {
  if (node.$ref) {
    const name = node.$ref.replace('#/$defs/', '')
    check(value, schema.$defs[name], path)
    return
  }
  if (node.const !== undefined && value !== node.const) {
    problems.push(`${path}: must be ${JSON.stringify(node.const)}`)
    return
  }
  if (node.enum && !node.enum.includes(value)) {
    problems.push(`${path}: must be one of ${node.enum.join(', ')}`)
    return
  }
  if (node.type && !typeMatches(value, node.type)) {
    problems.push(`${path}: must be ${node.type}`)
    return
  }
  if (typeof value === 'string') {
    if (node.minLength !== undefined && value.length < node.minLength) problems.push(`${path}: must not be empty`)
    if (node.pattern && !new RegExp(node.pattern).test(value)) problems.push(`${path}: does not match ${node.pattern}`)
  }
  if (Array.isArray(value)) {
    if (node.minItems !== undefined && value.length < node.minItems) problems.push(`${path}: needs at least ${node.minItems} entries`)
    if (node.uniqueItems && new Set(value.map((entry) => JSON.stringify(entry))).size !== value.length) {
      problems.push(`${path}: has duplicate entries`)
    }
    if (node.items) value.forEach((entry, i) => check(entry, node.items, `${path}[${i}]`))
  }
  if (typeMatches(value, 'object')) {
    for (const key of node.required ?? []) {
      if (!(key in value)) problems.push(`${path}: missing ${key}`)
    }
    for (const [key, entry] of Object.entries(value)) {
      const child = node.properties?.[key]
      if (!child) {
        if (node.additionalProperties === false) problems.push(`${path}: unknown field ${key}`)
        continue
      }
      check(entry, child, `${path}.${key}`)
    }
  }
}

function isRealDate(text) {
  const date = new Date(`${text}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text
}

// Hard-coded CC0 1.0 mirror whitelist (licence checked 2026-12-31):
// - anhao-portraits: https://ai-pose-gallery.anhao.app/guide declares CC0 1.0
// - shisei-costumes: https://github.com/wquguru/shisei/blob/main/LICENSE-images dedicates images/ and data/ to CC0 1.0 (the root LICENSE is Apache-2.0 for code only; credit requested)
// The other four sources forbid bulk download / mirroring in their terms, so
// only these two ids may carry license 'CC0-1.0' and be mirrored locally.
const MIRROR_CC0_SOURCES = new Set(['anhao-portraits', 'shisei-costumes'])

function checkCrossFields() {
  if (!isRealDate(index.updatedAt)) problems.push('index.updatedAt: not a real ISO date')
  const hosts = new Set(index.allowedHosts)
  const sourceIds = new Set()
  for (const [i, source] of index.sources.entries()) {
    if (sourceIds.has(source.id)) problems.push(`index.sources[${i}].id: duplicate ${source.id}`)
    sourceIds.add(source.id)
    if (MIRROR_CC0_SOURCES.has(source.id) && source.license !== 'CC0-1.0') {
      problems.push(`index.sources[${i}].license: ${source.id} must stay CC0-1.0 (mirror whitelist)`)
    }
    if (!MIRROR_CC0_SOURCES.has(source.id) && source.license === 'CC0-1.0') {
      problems.push(`index.sources[${i}].license: ${source.id} is not in the CC0 mirror whitelist; do not label it CC0-1.0`)
    }
  }
  const itemIds = new Set()
  for (const [i, item] of index.items.entries()) {
    const at = `index.items[${i}]`
    if (itemIds.has(item.id)) problems.push(`${at}.id: duplicate ${item.id}`)
    itemIds.add(item.id)
    if (!sourceIds.has(item.sourceId)) problems.push(`${at}.sourceId: unknown source ${item.sourceId}`)
    if (item.nsfw !== (item.rating === 'r18')) problems.push(`${at}: nsfw must be true exactly when rating is r18`)
    if (item.attribution && item.attributionNote.trim() === '') problems.push(`${at}.attributionNote: required when attribution is true`)
    if (!isRealDate(item.createdAt)) problems.push(`${at}.createdAt: not a real ISO date`)
    for (const field of ['thumb', 'full', 'sourceUrl']) {
      const host = new URL(item[field]).hostname
      if (!hosts.has(host)) problems.push(`${at}.${field}: host ${host} is not in allowedHosts`)
    }
  }
  if (index.items.length > 0 && index.allowedHosts.length === 0) problems.push('index.allowedHosts: empty while items exist')
}

check(index, schema, 'index')
if (problems.length === 0) checkCrossFields()

if (problems.length > 0) {
  console.error(`${target}: ${problems.length} problem(s)`)
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}
console.log(`${target}: OK (${index.sources.length} sources, ${index.items.length} items)`)
