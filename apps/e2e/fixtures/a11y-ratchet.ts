import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'

/** rule id -> how many nodes break it */
export type RuleCounts = Record<string, number>

export interface Violation {
  id: string
  helpUrl: string
  selectors: string[]
}

/** WCAG 2.2, levels A and AA. */
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

export async function scan(page: Page): Promise<{ violations: Violation[]; passes: number }> {
  const result = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  return {
    violations: result.violations.map(({ id, helpUrl, nodes }) => ({
      id,
      helpUrl,
      selectors: nodes.map((node) => node.target.join(' ')),
    })),
    passes: result.passes.length,
  }
}

export const pageKey = (path: string, width: number): string => `${path} @${width}`

/**
 * `/finance @1440` -> counts, or `/finance @1440 ADMIN` where the roles differ. A page that is not
 * listed must be clean.
 */
export const BASELINE = JSON.parse(
  readFileSync(resolve(__dirname, '../a11y-baseline.json'), 'utf8'),
) as Record<string, RuleCounts>

/** The ratchet: every difference from `allowed`, up or down, as one readable text. */
export function compare(name: string, found: Violation[], allowed: RuleCounts = {}): string[] {
  const where = (v: Violation) => `${v.helpUrl}\n    ${v.selectors.slice(0, 5).join('\n    ')}`
  const grown = found
    .filter((v) => v.selectors.length > (allowed[v.id] ?? 0))
    .map(
      (v) =>
        `${name}: ${v.id} on ${v.selectors.length} nodes, the baseline allows ${allowed[v.id] ?? 0}. ` +
        where(v),
    )
  const shrunk = Object.entries(allowed).flatMap(([id, count]) => {
    const left = found.find((v) => v.id === id)
    const now = left?.selectors.length ?? 0
    return now < count
      ? [
          `${name}: ${id} on ${now} nodes, the baseline lists ${count}: tighten the baseline ` +
            '(pnpm --filter @crm/e2e a11y:baseline). ' +
            (left
              ? `Still there: ${where(left)}`
              : 'The rule is gone, so no node is left to list.'),
        ]
      : []
  })
  return [...grown, ...shrunk]
}

/**
 * Set by `scripts/update-a11y-baseline.mjs` only: every test then writes its counts to a file of its
 * own (parallel workers never share one) instead of comparing, and the script merges the files.
 */
export const PARTS_DIR = process.env['A11Y_PARTS_DIR']

export function writePart(key: string, role: string, found: Violation[]): void {
  if (!PARTS_DIR || process.env['CI'])
    throw new Error('the a11y baseline is only rewritten locally')
  const counts = Object.fromEntries(found.map((v) => [v.id, v.selectors.length]))
  const file = `${key} ${role}.json`.replaceAll(/[^\w.-]/g, '_')
  writeFileSync(join(PARTS_DIR, file), JSON.stringify({ key, role, counts }))
}
