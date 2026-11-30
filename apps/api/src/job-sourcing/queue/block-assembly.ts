import {
  DESCRIPTION_MD_MAX,
  MANUAL_COMPANY_MAX,
  MANUAL_TITLE_MAX,
  type PageBlock,
} from '@crm/shared'
import type { BlockPickReply } from '../../extraction-worker/link-contract'

/** A title or company in these regions is site chrome, never the posting's. */
const CHROME_REGIONS: ReadonlySet<PageBlock['r']> = new Set(['nav', 'footer'])
/**
 * Site chrome, as the bookmarklet's `CHROME`: never copied into a description, and cut to a line
 * for the worker (it carries the HR's own name on a logged-in site). A posting's own `<header>`
 * still gives the title, so the title and company keep `CHROME_REGIONS`.
 */
export const SITE_CHROME: ReadonlySet<PageBlock['r']> = new Set(['nav', 'header', 'footer'])

/** Trimmed and cut to `max`; blank is absent. */
export function field(value: string | null, max: number): string | undefined {
  const cut = value?.trim().slice(0, max).trim()
  return cut ? cut : undefined
}

/**
 * The fields from the picked block ids, every character copied from a block (trimmed, cut to its
 * cap). Ids are positional and unchecked by the worker: an id off the map is dropped, a range is
 * normalised (reversed read forward) and clamped to the map, and a block two ranges share is used
 * once. A title or company in a nav or footer block is dropped; a description never copies a nav,
 * header or footer block.
 */
export function assemblePick(
  blocks: readonly PageBlock[],
  reply: BlockPickReply,
): { title?: string; company?: string; description?: string } {
  const last = blocks.length - 1
  const pickOne = (id: number | null): string | null => {
    const b = blocks[id ?? -1]
    return b === undefined || CHROME_REGIONS.has(b.r) ? null : b.t
  }
  const seen = new Set<number>()
  const parts: string[] = []
  for (const { from, to } of reply.description) {
    const hi = Math.min(Math.max(from, to), last)
    for (let i = Math.max(Math.min(from, to), 0); i <= hi; i++) {
      if (seen.has(i) || SITE_CHROME.has(blocks[i]!.r)) continue
      seen.add(i)
      parts.push(blocks[i]!.t)
    }
  }
  const title = field(pickOne(reply.title), MANUAL_TITLE_MAX)
  const company = field(pickOne(reply.company), MANUAL_COMPANY_MAX)
  const description = field(parts.join('\n\n'), DESCRIPTION_MD_MAX)
  return {
    ...(title && { title }),
    ...(company && { company }),
    ...(description && { description }),
  }
}
