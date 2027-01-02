import { useMemo } from 'react'
import { Coins } from 'lucide-react'
import { Trans, Plural, useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { buildAmountLabel, buildPreviewRows } from '../utils/company-share'

/**
 * CompanySharePayoutStrip — quiet yellow-accent CTA strip surfacing
 * validated-but-unpaid company-share income (task-company-share-cta, design
 * spec §4). Rendered above the KPI grid on `SeniorDashboard` and above the
 * transactions table on `/finance` (SENIOR only — see task boundaries §"Только
 * SENIOR").
 *
 * Presentational — receives the already-loaded `['transactions']` array from
 * the caller (both mount sites already query it) instead of fetching its own
 * copy. Returns `null` whenever there is nothing outstanding: zero rows, or
 * the transactions query hasn't resolved yet (avoids an empty→filled flash).
 */
export function CompanySharePayoutStrip({
  transactions,
  isLoading,
  currentUserId,
  userSeniorSharePercent,
  onOpen,
}: {
  transactions: TransactionDto[]
  isLoading: boolean
  currentUserId: string
  userSeniorSharePercent: number | undefined
  onOpen: () => void
}) {
  const { t } = useLingui()
  const outstanding = useMemo(
    () =>
      transactions.filter(
        (t) =>
          t.type === 'SENIOR_INCOME' &&
          t.status === 'VALIDATED' &&
          !t.payoutRequestId &&
          t.receiverId === currentUserId,
      ),
    [transactions, currentUserId],
  )

  const { projectsCount, amountLabel, isMixedCurrency } = useMemo(() => {
    const rows = buildPreviewRows(outstanding, userSeniorSharePercent)
    const byCurrency = new Map<string, number>()
    for (const row of rows) {
      byCurrency.set(row.tx.currency, (byCurrency.get(row.tx.currency) ?? 0) + row.payable)
    }
    const projectIds = new Set(outstanding.map((t) => t.projectId ?? 'unassigned'))
    return {
      projectsCount: projectIds.size,
      amountLabel: buildAmountLabel(byCurrency),
      isMixedCurrency: byCurrency.size > 1,
    }
  }, [outstanding, userSeniorSharePercent])

  if (isLoading || outstanding.length === 0) return null

  // §5 SENIOR (R3-18): a card with one CTA «Сплатити компанії». Phone / tablet stack it across the
  // list column, the button full width under the text; desktop lays it out in one line.
  return (
    <section
      aria-labelledby="company-share-cta-title"
      data-testid="company-share-cta-strip"
      className="flex w-full flex-col items-start gap-1.5 rounded-2xl border border-primary/25 bg-primary/8 p-4 lg:grid lg:grid-cols-[auto_minmax(0,1fr)_auto_auto] lg:items-center lg:gap-x-4 lg:gap-y-0.5 lg:py-3"
    >
      <span className="hidden h-9 w-9 items-center justify-center rounded-md bg-primary/15 text-primary lg:row-span-2 lg:flex">
        <Coins className="h-[18px] w-[18px]" aria-hidden="true" />
      </span>
      <div className="flex flex-wrap items-center gap-2 lg:col-start-2">
        <h2 id="company-share-cta-title" className="text-base font-semibold lg:text-sm">
          <Trans>Частка CheekyCheeseIT до сплати</Trans>
        </h2>
        <Badge
          variant="outline"
          className="rounded-full border-orange-500/30 bg-orange-500/15 text-orange-400"
        >
          <Plural
            value={projectsCount}
            one="# проєкт"
            few="# проєкти"
            many="# проєктів"
            other="# проєкту"
          />
        </Badge>
      </div>
      <p
        className="text-2xl font-bold tabular-nums lg:col-start-3 lg:row-span-2 lg:row-start-1 lg:text-[17px] lg:text-primary"
        data-testid="company-share-cta-amount"
      >
        {amountLabel}
      </p>
      <p className="text-sm text-muted-foreground lg:col-start-2 lg:row-start-2 lg:text-xs">
        {isMixedCurrency ? (
          <Trans>Кілька валют. Точна сума у вікні оплати</Trans>
        ) : (
          <Trans>За підтвердженими доходами, які ще не включено в заявку на виплату</Trans>
        )}
      </p>
      <Button
        onClick={onOpen}
        data-testid="company-share-cta-button"
        className="mt-2 h-12 w-full text-base lg:col-start-4 lg:row-span-2 lg:row-start-1 lg:mt-0 lg:h-9 lg:w-auto lg:text-sm"
      >
        {t`Сплатити компанії`}
      </Button>
    </section>
  )
}
