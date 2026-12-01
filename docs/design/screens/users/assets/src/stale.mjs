// Staleness check (council r5, opus 3): every committed PNG must be rendered from the current generator source.
// Usage: node stale.mjs — exit 1 when a frame's HTML hash differs from frames.lock.json (re-render it), a frame has no
// PNG, or a PNG has no frame. render.mjs writes the lock; this script never renders.
// R7-05 dot check: a frame that draws an unresolved entry (a write banner or a pending item, `data-unresolved`) must also
// draw the «Користувачі» nav dot; a frame with the dot must draw an unresolved entry or be the off-route frame.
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
const DOT = 'Користувачі: є невирішені повідомлення'
const unresolved = all.filter((f) => f.html.includes('data-unresolved'))
const noDot = unresolved.filter((f) => !f.html.includes(DOT)).map((f) => f.name)
const strayDot = all
  .filter(
    (f) =>
      f.html.includes(DOT) &&
      !f.html.includes('data-unresolved') &&
      !f.name.startsWith('offroute-'),
  )
  .map((f) => f.name)
for (const n of noDot) console.log(`unresolved without dot: ${n}`)
for (const n of strayDot) console.log(`dot without unresolved entry: ${n}`)
for (const n of stale) console.log(`stale: ${n}`)
for (const n of missing) console.log(`missing png: ${n}`)
for (const n of orphan) console.log(`orphan png: ${n}`)
console.log(
  `frames=${all.length} stale=${stale.length} missing=${missing.length} orphan=${orphan.length} unresolved=${unresolved.length} dot-missing=${noDot.length} dot-stray=${strayDot.length}`,
)
process.exit(stale.length + missing.length + orphan.length + noDot.length + strayDot.length ? 1 : 0)
