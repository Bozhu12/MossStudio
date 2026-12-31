// Read-only local server for a shoot remote asset index, for the time the public
// index repository does not exist yet. It answers the index JSON (and its schema)
// only: it never serves, proxies or caches pictures. Thumbnails and full images keep
// loading from the hosts named in the index's `allowedHosts` (ADR-0021), so running
// this script downloads nothing from the source sites.
//
//   node tools/shoot-index/serve.mjs [--host 127.0.0.1] [--port 18443]
//
// then point the app at it:
//
//   MOSSSTUDIO_SHOOT_INDEX_URL=http://127.0.0.1:18443/index.json
//
// Every request re-reads the file, so editing index.json and pressing 重新加载 in
// the drawer is enough to pick up a change. Binds to loopback only by default.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)

function option(name, fallback) {
  const at = args.indexOf(`--${name}`)
  return at >= 0 && args[at + 1] ? args[at + 1] : fallback
}

const host = option('host', '127.0.0.1')
const port = Number(option('port', '18443'))

const files = new Map([
  ['/index.json', resolve(dir, 'index.json')],
  ['/schema.json', resolve(dir, 'schema.json')],
])

const server = createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD' })
    res.end()
    return
  }
  const file = files.get(new URL(req.url ?? '/', 'http://localhost').pathname)
  if (!file) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(req.method === 'HEAD' ? undefined : 'not found')
    return
  }
  let body
  try {
    body = await readFile(file)
  } catch {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(req.method === 'HEAD' ? undefined : 'index file unreadable')
    return
  }
  const etag = `"${createHash('sha1').update(body).digest('hex')}"`
  // Same ETag contract as the app's index cache: an unchanged file answers 304.
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { etag })
    res.end()
    return
  }
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-cache',
    etag,
  })
  res.end(req.method === 'HEAD' ? undefined : body)
})

server.on('error', (error) => {
  console.error(`shoot index server: ${error.message}`)
  process.exit(1)
})

server.listen(port, host, () => {
  console.log(`shoot index: http://${host}:${server.address().port}/index.json`)
})
