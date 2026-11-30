// OD round: the frame-set integrity check (no browser needed).
// Usage: node dupes.mjs
//   stale — a PNG in shell-v2/ or primitives-v2/ that no frame renders any more, or a frame with no PNG yet;
//   dupe  — two PNGs with identical bytes (a frame that silently draws another frame).
// Exit 1 on any finding, or when no PNG was read (a check that read nothing is not a pass).
import { readdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const sets = { shell: 'shell-v2', primitives: 'primitives-v2' }
const out = []
const byHash = new Map()
let nPng = 0
for (const [set, dir] of Object.entries(sets)) {
  const names = new Set(
    (await import(pathToFileURL(join(here, `${set}.mjs`)).href)).frames().map((f) => f.name),
  )
  const path = join(here, '..', dir)
  // _contact-sheet*.png are made by contact-sheet.sh from the frames, not frames themselves.
  const pngs = readdirSync(path).filter((f) => f.endsWith('.png') && !f.startsWith('_'))
  for (const p of pngs) {
    nPng++
    const name = p.slice(0, -4)
    if (!names.has(name)) out.push(`stale  ${dir}/${p}: no frame renders it`)
    const h = createHash('sha256')
      .update(readFileSync(join(path, p)))
      .digest('hex')
    byHash.set(h, [...(byHash.get(h) || []), `${dir}/${p}`])
  }
  const have = new Set(pngs.map((p) => p.slice(0, -4)))
  for (const n of names) if (!have.has(n)) out.push(`stale  ${dir}/${n}.png: frame not rendered`)
}
for (const files of byHash.values()) if (files.length > 1) out.push(`dupe   ${files.join(' = ')}`)
for (const l of out) console.log(l)
console.log(
  `dupes: ${nPng} PNGs read, stale ${out.filter((l) => l.startsWith('stale')).length}, duplicate hashes ${out.filter((l) => l.startsWith('dupe')).length}`,
)
process.exitCode = out.length || !nPng ? 1 : 0
