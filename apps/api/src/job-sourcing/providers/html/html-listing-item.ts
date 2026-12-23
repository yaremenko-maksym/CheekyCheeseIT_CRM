/** One item of a listing page: its shape, and how its links are resolved and held to policy. */

import { normalizeUnicode } from '@crm/shared'
import { z } from 'zod'
import { checkStoredLink } from '../../normalize/url-policy'

const MAX_ID_CHARS = 256
const MAX_RAW_LINK_CHARS = 4_096
const optionalText = z.string().max(20_000).nullable().optional()

/**
 * One listing item. The id is trimmed and NFC-normalised HERE, the same normalisation identity
 * applies, so the id discovery recorded is the `nativeId` the observation carries.
 */
export const listingItemSchema = z.object({
  id: z
    .string()
    .transform((s) => normalizeUnicode(s.trim(), 'NFC'))
    .pipe(z.string().min(1).max(MAX_ID_CHARS)),
  postingUrl: z.string().min(1).max(MAX_RAW_LINK_CHARS),
  applicationUrl: z.string().max(MAX_RAW_LINK_CHARS).nullable().optional(),
  title: optionalText,
  companyName: optionalText,
  location: optionalText,
})

type ListingItem = z.infer<typeof listingItemSchema>

/** A link from page text, resolved against the validated base and held to `checkStoredLink`. */
function resolveLink(raw: string, base: URL): URL | null {
  // No trim: the URL parser already strips leading/trailing C0 and space. An unparseable link
  // reaches `checkStoredLink` as null, which refuses it as UNPARSEABLE.
  const checked = checkStoredLink(URL.canParse(raw, base.href) ? new URL(raw, base).href : null)
  return checked.ok ? checked.url : null
}

/**
 * Resolve the posting and application links against the validated base. A refused posting link
 * is passed on unresolved so the observation builder quarantines the item under its real reason;
 * a posting off the approved hosts is kept as navigation and never becomes a detail target.
 */
export function mapListingItem(
  item: ListingItem,
  base: URL,
  approved: ReadonlySet<string>,
  stats: { rejected: number; navigationOnly: number },
) {
  const posting = resolveLink(item.postingUrl, base)
  let detailUrl: string | null = null
  if (posting === null) {
    stats.rejected += 1
  } else if (approved.has(posting.hostname)) {
    detailUrl = posting.href
  } else {
    stats.navigationOnly += 1
  }
  // Never fetched: an application URL is navigation by definition.
  const application = item.applicationUrl ? resolveLink(item.applicationUrl, base) : null
  return {
    discovered: { id: item.id, detailUrl },
    fields: {
      nativeId: item.id,
      url: posting?.href ?? item.postingUrl,
      applicationUrl: application?.href ?? null,
      title: item.title ?? null,
      companyName: item.companyName ?? null,
      location: item.location ?? null,
    },
  }
}
