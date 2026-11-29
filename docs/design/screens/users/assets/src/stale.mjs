// Staleness check (council r5, opus 3): every committed PNG must be rendered from the current generator source.
// Usage: node stale.mjs — exit 1 when a frame's HTML hash differs from frames.lock.json (re-render it), a frame has no
// PNG, or a PNG has no frame. render.mjs writes the lock; this script never renders.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const lockPath = join(here, 'frames.lock.json')
if (!existsSync(lockPath)) throw new Error('frames.lock.json is missing: run render.mjs')
const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
const { frames } = await import(pathToFileURL(join(here, 'users.mjs')).href)
const all = frames()
if (!all.length) throw new Error('users.mjs returned no frames')
const pngDir = join(here, '..', 'users')
const pngs = new Set(
  readdirSync(pngDir)
    .filter((n) => n.endsWith('.png'))
    .map((n) => n.slice(0, -4)),
)
const stale = []
const missing = []
for (const f of all) {
  if (!pngs.has(f.name)) missing.push(f.name)
  else if (lock[f.name] !== createHash('sha256').update(f.html).digest('hex')) stale.push(f.name)
}
const orphan = [...pngs].filter((n) => !all.some((f) => f.name === n))
for (const n of stale) console.log(`stale: ${n}`)
for (const n of missing) console.log(`missing png: ${n}`)
for (const n of orphan) console.log(`orphan png: ${n}`)
console.log(
  `frames=${all.length} stale=${stale.length} missing=${missing.length} orphan=${orphan.length}`,
)
process.exit(stale.length + missing.length + orphan.length ? 1 : 0)
