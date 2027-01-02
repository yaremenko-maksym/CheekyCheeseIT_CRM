import { MAX_EXTRACTION_INPUT_CHARS } from '@crm/inference'
import type { TechnicalRole } from '@crm/shared'
import {
  type ClassifyRolesBody,
  classifyRolesInput,
  MAX_CLASSIFY_CATEGORIES,
  MAX_CLASSIFY_CATEGORY_CHARS,
  MAX_CLASSIFY_TITLE_CHARS,
} from '../../extraction-worker/link-contract'
import type { Unavailable } from '../../resumes/verification/inference-clients'
import { stripContacts } from '../structuring/contact-strip'

/**
 * `keyRefused` marks a NOT_CONFIGURED that Jev itself answered (the key was refused), not a missing
 * key. For the log only.
 */
export type RoleAiReply =
  | { kind: 'ok'; roles: readonly TechnicalRole[]; confidence: number }
  | (Unavailable & { keyRefused?: true })

export type RoleClassifierInput = {
  title: string
  description: string
  categories: readonly string[]
}

const strip = (text: string) => stripContacts(text).text

/**
 * The body the worker accepts, or null when there is no title to send. Contacts are stripped from
 * every field (public vacancy text only, no personal data); the title and categories are clamped to
 * the worker limits, and the description is cut to the longest prefix whose whole user message fits
 * under `maxChars` (the worker cap by default), because the worker refuses an over-cap body. The fit
 * is measured on the serialised message, so an escaped character counts as JSON writes it.
 */
export function classifyRolesRequest(
  input: RoleClassifierInput,
  maxChars: number = MAX_EXTRACTION_INPUT_CHARS,
): ClassifyRolesBody | null {
  const title = strip(input.title).slice(0, MAX_CLASSIFY_TITLE_CHARS)
  if (title.length === 0) return null
  const description = strip(input.description)
  const base = {
    title,
    categories: input.categories
      .slice(0, MAX_CLASSIFY_CATEGORIES)
      .map((c) => strip(c).slice(0, MAX_CLASSIFY_CATEGORY_CHARS)),
  }
  const fits = (n: number) =>
    classifyRolesInput({ ...base, description: description.slice(0, n) }).length <= maxChars
  // The longest description prefix that fits: a binary search, as an escape takes 2 to 6 chars.
  let lo = 0
  let hi = description.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (fits(mid)) lo = mid
    else hi = mid - 1
  }
  return { ...base, description: description.slice(0, lo) }
}
