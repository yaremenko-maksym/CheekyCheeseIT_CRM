/**
 * Files whose mutants cost far more than their lines say, so the web chunks give them legs of
 * their own (`mutation-gate-runbook.md`, "Web chunks").
 *
 * Nothing is left out: the pieces of a file hold exactly its changed lines. Stryker takes a mutant
 * only when it lies inside ONE range, so a cut inside a function would silently lose the mutants
 * that span it. A file is therefore cut only before a line that starts a top-level function.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

/** Package -> file -> the lines, word for word, before which the file is cut. */
const HEAVY_FILES = {
  '@crm/web': {
    'app/hooks/use-quiet-start.ts': ['function watchClosedBoxes() {'],
  },
}

/** The changed lines of one file as one piece per part of the file; a part without changes gives none. */
export function cutFile(file, cutLines, source) {
  const text = source.split('\n')
  const starts = [1]
  for (const line of cutLines) {
    if (!/^(export )?(async )?function \w/.test(line)) throw new Error(`not a cut line: ${line}`)
    const at = text.indexOf(line)
    // Renamed or gone: the file is not cut there, and its mutants stay together.
    if (at > 0) starts.push(at + 1)
  }
  starts.sort((a, b) => a - b)
  return starts
    .map((from, i) => {
      const to = (starts[i + 1] ?? Infinity) - 1
      const ranges = file.patterns
        .map((p) => /:(\d+)-(\d+)$/.exec(p))
        .map(([, a, b]) => [Math.max(Number(a), from), Math.min(Number(b), to)])
        .filter(([a, b]) => a <= b)
      return {
        rel: file.rel,
        patterns: ranges.map(([a, b]) => `${file.rel}:${a}-${b}`),
        lines: ranges.reduce((sum, [a, b]) => sum + b - a + 1, 0),
      }
    })
    .filter((piece) => piece.lines > 0)
}

/**
 * `split` (chunkFiles) over n chunks, with the heavy files taken out of their chunk and their
 * pieces in the last chunks, one each. Without a heavy file in the diff it is `split` as it was.
 */
export function chunkWithHeavyFiles(pkg, byFile, n, split) {
  const heavy = HEAVY_FILES[pkg.name] ?? {}
  const pieces = byFile
    .filter((f) => Object.hasOwn(heavy, f.rel))
    .flatMap((f) =>
      cutFile(f, heavy[f.rel], readFileSync(path.join(REPO_ROOT, pkg.dir, f.rel), 'utf8')),
    )
  if (pieces.length === 0 || pieces.length >= n) return split(byFile, n)
  // The heavy files still count in the split, so the other chunks do not depend on this list.
  const rest = split(byFile, n - pieces.length).map((chunk) =>
    chunk.filter((f) => !Object.hasOwn(heavy, f.rel)),
  )
  return [...rest, ...pieces.map((piece) => [piece])]
}
