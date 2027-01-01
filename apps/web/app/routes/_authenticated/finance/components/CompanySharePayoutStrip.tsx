import { useMemo } from 'react'
import { Coins } from 'lucide-react'
import { Trans, Plural, useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { fmtAmount } from '../constants'
import { buildAmountLabel, buildPreviewRows, payableByCurrency } from '../utils/company-share'

/**
 * CompanySharePayoutStrip — quiet yellow-accent CTA strip surfacing
 * validated-but-unpaid company-share income (task-company-share-cta, design
 * spec §4). Rendered above the KPI grid on `SeniorDashboard` and above the
 * transactions table on `/finance` (SENIOR only — see task boundaries §"Только
 * SENIOR").
 *
 * Presentational — receives the already-loaded `['transactions']` array from
 * the caller (both mount sites already query it) instead of fetching its own
 * copy. Grey while that array loads, so what stands under it does not move when
 * the share comes; `null` when nothing is outstanding.
 */
export function CompanySharePayoutStrip({
  transactions,
  isLoading,
  currentUserId,
  onOpen,
}: {
  transactions: TransactionDto[]
  isLoading: boolean
  currentUserId: string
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
    const byCurrency = payableByCurrency(buildPreviewRows(outstanding))
    const projectIds = new Set(outstanding.map((t) => t.projectId ?? 'unassigned'))
    return {
      // With no income yet the grey strip has the width of one.
      projectsCount: projectIds.size || 1,
      amountLabel: buildAmountLabel(byCurrency),
      isMixedCurrency: byCurrency.size > 1,
    }
  }, [outstanding])

  if (!isLoading && outstanding.length === 0) return null

  // §5 SENIOR (R3-18): a card with one CTA «Сплатити компанії». Phone / tablet stack it across the
  // list column, the button full width under the text; desktop lays it out in one line.
  return (
    <section
      aria-labelledby="company-share-cta-title"
      data-testid={isLoading ? 'company-share-cta-loading' : 'company-share-cta-strip'}
      aria-hidden={isLoading || undefined}
      className={cn(
        'flex w-full flex-col items-start gap-1.5 rounded-2xl border border-primary/25 bg-primary/8 p-4 lg:grid lg:grid-cols-[auto_minmax(0,1fr)_11.5rem_auto] xl:grid-cols-[auto_minmax(0,1fr)_13.5rem_auto] lg:items-center lg:gap-x-3 xl:gap-x-4 lg:gap-y-0.5 lg:py-3',
        // The same lines, unseen: they give the grey strip the height of the answer.
        isLoading &&
          'animate-pulse border-transparent bg-muted *:invisible motion-reduce:animate-none',
      )}
    >
      <span className="hidden h-9 w-9 items-center justify-center rounded-md bg-primary/15 text-primary lg:row-span-2 lg:flex">
        <Coins className="h-[18px] w-[18px]" aria-hidden="true" />
      </span>
      <div className="flex flex-wrap items-center gap-2 lg:col-start-2">
        <h2 id="company-share-cta-title" className="text-base font-semibold lg:text-sm">
          <Trans>Частка CheekyCheeseIT до сплати</Trans>
        </h2>
        {/* The room of the count and of the amount is the same for any figure, so no line breaks when they come. */}
        <span className="flex min-w-32 text-xs">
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
        </span>
      </div>
      <p
        className="text-2xl font-bold tabular-nums lg:col-start-3 lg:row-span-2 lg:row-start-1 lg:text-right lg:text-[17px] lg:text-primary"
        data-testid="company-share-cta-amount"
      >
        {isMixedCurrency ? (
          // Sums of several currencies are small: together they fill the room of one and of the gaps beside it.
          <span className="-my-2 flex min-h-12 items-center text-xs leading-4 lg:my-0 lg:min-h-0 lg:justify-end lg:leading-[13px]">
            {amountLabel}
          </span>
        ) : (
          amountLabel || fmtAmount(0, 'USDT')
        )}
      </p>
      <p className="grid text-sm text-muted-foreground *:col-start-1 *:row-start-1 lg:col-start-2 lg:row-start-2 lg:text-xs">
        {/* Both texts have their room, one is unseen: no line comes or goes with the currencies. */}
        <span className={cn(isMixedCurrency && 'invisible')}>
          <Trans>За підтвердженими доходами, які ще не включено в заявку на виплату</Trans>
        </span>
        <span className={cn(!isMixedCurrency && 'invisible')}>
          <Trans>Кілька валют. Точна сума у вікні оплати</Trans>
        </span>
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
