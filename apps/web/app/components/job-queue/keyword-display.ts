import { TECHNOLOGIES } from '@crm/shared'

/**
 * Backlog 415: the API stores stack keywords lowercased («typescript»), and CSS capitalisation would
 * misspell names like TypeScript. Display only: matching and React keys stay on the raw token.
 * The curated tech dictionary is the source of the canonical casing; the extras are names it lacks.
 */
const CANONICAL = new Map<string, string>(
  [...TECHNOLOGIES, 'Node.js', '.NET'].map((name) => [name.toLowerCase(), name]),
)
CANONICAL.set('nodejs', 'Node.js')

/** The canonical casing of a known keyword; an unknown token comes back exactly as stored. */
export function displayKeyword(keyword: string): string {
  return CANONICAL.get(keyword.toLowerCase()) ?? keyword
}
