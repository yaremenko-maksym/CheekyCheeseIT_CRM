import { mergeSkills } from '@crm/shared'

/** The elements of a JSON array as strings; anything else reads as empty. */
export const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : [])

/**
 * A senior's canonical resume skills: `content.skills` plus every `facts.experience[].technologies`,
 * canonicalised, deduplicated and sorted. Parsed defensively (a non-array is empty); an empty
 * result is `null`, "no resume", so it never reads as "0 of n".
 */
export function resumeSkills(skills: unknown, experience: unknown): string[] | null {
  const technologies = Array.isArray(experience)
    ? experience.map((e) => strings((e as Record<string, unknown> | null)?.['technologies']))
    : []
  // `mergeSkills` canonicalises and deduplicates (synonym spellings collapse to one name).
  const merged = mergeSkills(strings(skills), technologies).sort()
  return merged.length === 0 ? null : merged
}
