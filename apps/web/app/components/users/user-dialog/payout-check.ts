import type { UserProfileDto } from '@crm/shared'
import { api } from '@/lib/axios'

/** Where a person is paid. A save of one of these fields sends them all, as they were in the form. */
export const PAYOUT_FIELDS = [
  'paymentMethod',
  'walletUsdtErc20',
  'walletUsdtLabel',
  'bankUahRecipient',
  'bankUahIban',
  'bankUahRnokpp',
  'bankUahBankName',
] as const satisfies readonly (keyof UserProfileDto)[]

/** Something is not what the form was opened with; nothing was sent, and the form shows it. */
export class MovedError extends Error {}

/** The payout details are not the ones the form was opened with; nothing was sent. */
export class PayoutMovedError extends MovedError {
  constructor(readonly now: UserProfileDto) {
    super()
  }
}

/** Nobody could say what the details are now, so nothing was sent. */
export class PayoutNotCheckedError extends Error {}

export const carriesPayout = (request: Partial<Record<(typeof PAYOUT_FIELDS)[number], unknown>>) =>
  PAYOUT_FIELDS.some((field) => request[field] !== undefined)

/**
 * Reads the profile at `path` right before a send. An old account that lies in the form must not
 * replace one that was stored since: `opened` is what the form was filled with.
 */
export async function assertSamePayout(path: string, opened: UserProfileDto): Promise<void> {
  const { user: now } = await api
    .get<{ user: UserProfileDto }>(path)
    .then(({ data }) => data)
    .catch(() => {
      throw new PayoutNotCheckedError()
    })
  // The details of another person are nobody's to compare.
  if (now.id !== opened.id) throw new PayoutNotCheckedError()
  if (PAYOUT_FIELDS.some((field) => (now[field] || null) !== (opened[field] || null)))
    throw new PayoutMovedError(now)
}
