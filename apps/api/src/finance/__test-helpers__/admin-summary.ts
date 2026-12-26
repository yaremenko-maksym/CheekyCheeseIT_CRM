import type { SummaryService } from '../summary.service'

type Summary = Awaited<ReturnType<SummaryService['getSummary']>>
export type AdminSummary = Extract<Summary, { adminBalances: unknown }>

/** The ADMIN branch of `getSummary`: fails the test when the MANAGER shape comes back. */
export async function adminSummary(read: Promise<Summary>): Promise<AdminSummary> {
  const summary = await read
  if (!('adminBalances' in summary)) throw new Error('expected the ADMIN summary shape')
  return summary
}
