// Council r4 (R4-02): two frames that render to the same PNG mean a state was never drawn.
// Usage: node dupes.mjs   — hashes every PNG in ../transaction-sheet/; exit 1 on any shared hash or an empty dir.
// Also `stale`: a PNG no frame produces, and `missing`: a frame with no PNG (env as render.mjs).
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'transaction-sheet')
const pngs = readdirSync(dir).filter((f) => f.endsWith('.png'))
if (!pngs.length) {
  console.log(`dupes: no PNG in ${dir}`)
  process.exit(1)
}
const by = new Map()
for (const f of pngs) {
  const h = createHash('sha256')
    .update(readFileSync(join(dir, f)))
    .digest('hex')
    .slice(0, 12)
  by.set(h, [...(by.get(h) ?? []), f])
}
const groups = [...by.values()].filter((g) => g.length > 1)
const { frames } = await import('./frames.mjs')
const names = new Set(frames().map((x) => `${x.name}.png`))
const stale = pngs.filter((f) => !names.has(f))
const missing = [...names].filter((f) => !pngs.includes(f))
for (const f of stale) console.log(`stale: ${f}`)
for (const f of missing) console.log(`missing: ${f}`)
for (const g of groups) console.log(`same hash: ${g.join(' = ')}`)
console.log(
  `dupes: ${pngs.length} PNGs hashed · ${by.size} distinct · duplicate groups ${groups.length} · stale ${stale.length} · missing ${missing.length}`,
)
process.exit(groups.length || stale.length || missing.length ? 1 : 0)
