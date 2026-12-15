import type { JobQueueListItemDto, JobQueueNoMatchReason } from '@crm/shared'

/**
 * Backlog 414 / UX-M-2: «Потребує розгляду» on the row and on the card, one rule. An excluded
 * vacancy is neither triage nor a zero match: the list item says so with `excluded`, the card with
 * `noMatchReason` too (an API older than `excluded` still sends that one).
 */
export function showsTriageBadge(
  item: Pick<JobQueueListItemDto, 'eligibility' | 'excluded'> & {
    noMatchReason?: JobQueueNoMatchReason | null
  },
): boolean {
  return (
    item.eligibility === 'TRIAGE' && item.excluded !== true && item.noMatchReason !== 'EXCLUDED'
  )
}
