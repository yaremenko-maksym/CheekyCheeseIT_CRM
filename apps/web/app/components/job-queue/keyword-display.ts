import { canonicalSkill, TECHNOLOGIES } from '@crm/shared'

/**
 * Backlog 415: the API stores stack keywords lowercased («typescript»), and CSS capitalisation would
 * misspell names like TypeScript. Display only: matching and React keys stay on the raw token.
 * The curated tech dictionary is the source of the canonical casing; the extras are names it lacks.
 * Another spelling of a known skill (`csharp`, `k8s`) shows the skill's own name.
 */
// A loop, not `new Map(list.map(...))`: a broken entry mapper then fails the specs that call
// displayKeyword instead of crashing the module load, where the runner reports zero tests run.
const CANONICAL = new Map<string, string>()
for (const name of [...TECHNOLOGIES, 'Node.js', '.NET']) CANONICAL.set(name.toLowerCase(), name)

/** The canonical casing of a known keyword; an unknown token comes back exactly as stored. */
export function displayKeyword(keyword: string): string {
  return CANONICAL.get(keyword.toLowerCase()) ?? canonicalSkill(keyword)
}
