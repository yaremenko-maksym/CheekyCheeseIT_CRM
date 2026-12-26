import type { ReactNode } from 'react'
import { AlertCircle, AlertTriangle, ArrowRight, RotateCcw } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { i18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import {
  decimalsToTellApart,
  formatNumber,
  type CascadeDerivativePlan,
  type CascadeEditPreviewResponse,
  type CascadePlan,
  type TransactionDto,
} from '@crm/shared'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import {
  TYPE_LABEL_MESSAGES,
  cascadeBlockedReasonMessage,
  cascadeWarningMessage,
  fmtAmount,
} from '../../constants'

/** The element that says why the save waits. */
export const CASCADE_STATUS_ID = 'cascade-preview-status'

/** Warnings about a figure that could not be computed; the others only inform. */
const BLOCKING_WARNING_CODES = new Set(['NO_SHARE_SNAPSHOT', 'OBLIGATION_CURRENCY_MISMATCH'])
const SENIOR_DERIVATIVE_TYPES = new Set(['SENIOR_PENDING_PAYOUT', 'SENIOR_INCOME'])
const DROP_DERIVATIVE_TYPES = new Set(['DROP_PENDING_PAYOUT', 'PAYOUT_DROP'])

// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const ROW = 'space-y-1.5 px-3.5 py-3'
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const RECEIVER = 'text-[13px] leading-[18px] text-muted-foreground [overflow-wrap:anywhere]'
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const MUTED = 'text-[13px] leading-[18px] text-muted-foreground'
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const NOTE = 'flex items-start gap-1.5 text-[13px] leading-[18px]'

const NOTHING_LINKED = <Trans>Ця сума не пов’язана з виплатами, перераховувати нема чого.</Trans>

interface CascadeImpactPanelProps {
  tx: TransactionDto
  /** `undefined` until the first answer; the panel never invents a plan. */
  preview: CascadeEditPreviewResponse | undefined
  isLoading: boolean
  errorMessage: string | null
  /** Asks for a fresh plan, after a failure or when the one on screen was overtaken. */
  onRetry: () => void
  staleMessage: string | null
  /** Some of the plan cannot be computed, so the save waits for another amount. */
  isSaveBlocked: boolean
  onRestore: () => void
}

/** What a new amount of a paid row does to the rows made from it, before anything is saved. */
export function CascadeImpactPanel({
  tx,
  preview,
  isLoading,
  errorMessage,
  onRetry,
  staleMessage,
  isSaveBlocked,
  onRestore,
}: CascadeImpactPanelProps) {
  const { t } = useLingui()
  const plan = !isLoading && !errorMessage && preview?.editable ? preview.plan : null
  const isRefused = !isLoading && !errorMessage && preview?.editable === false
  const isBlocked = isRefused || (plan !== null && isSaveBlocked)
  const status = isLoading
    ? t`Перераховуємо пов’язані виплати`
    : (errorMessage ??
      staleMessage ??
      (isBlocked ? t`Зберегти не можна` : preview ? t`Перегляд оновлено` : ''))

  return (
    <section className="space-y-3" data-testid="cascade-impact-panel">
      <p
        id={CASCADE_STATUS_ID}
        className="sr-only"
        aria-live="polite"
        aria-atomic="true"
        data-testid="cascade-preview-status"
      >
        {status}
      </p>

      {isLoading && (
        <div className="space-y-3" data-testid="cascade-preview-loading">
          <Heading />
          {/* A row has two lines: 12 + 20 + 6 + 20 + 12. */}
          {tx.type === 'EXPENSE' ? (
            // Nothing is ever made from an expense: one row in its frame, and the line that says so.
            <>
              <Skeleton className="h-[72px] w-full rounded-2xl" />
              <p aria-hidden="true" className={cn(MUTED, 'invisible')}>
                {NOTHING_LINKED}
              </p>
            </>
          ) : (
            <>
              <Skeleton className="h-[70px] w-full rounded-2xl" />
              <Skeleton className="h-[70px] w-full rounded-2xl" />
            </>
          )}
        </div>
      )}
      {!isLoading && errorMessage && (
        <Notice
          testId="cascade-preview-error"
          action={{
            label: <Trans>Повторити</Trans>,
            run: onRetry,
            testId: 'cascade-preview-retry',
          }}
        >
          {errorMessage}
        </Notice>
      )}
      {isBlocked && (
        <Notice
          testId={isRefused ? 'cascade-blocked-banner' : 'cascade-save-blocked-note'}
          title={<Trans>Зберегти не можна</Trans>}
          isError
          action={{
            label: <Trans>Повернути {fmtAmount(tx.amount, tx.currency)}</Trans>,
            run: onRestore,
            testId: 'cascade-restore-amount',
          }}
        >
          {isRefused ? (
            cascadeBlockedReasonMessage(preview.blockedReason)
          ) : (
            <Trans>
              Суму в позначених рядках не можна перерахувати. Потрібне ручне рішення. Поверніть
              попередню суму, щоб зберегти інші зміни.
            </Trans>
          )}
        </Notice>
      )}
      {plan && staleMessage && (
        <Notice
          testId="cascade-stale-banner"
          action={{
            label: <Trans>Оновити перегляд</Trans>,
            run: onRetry,
            testId: 'cascade-refresh-preview',
          }}
        >
          {staleMessage}
        </Notice>
      )}
      {plan && (
        <div
          // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
          className={cn('space-y-3', staleMessage && 'opacity-60')}
          data-testid="cascade-plan-body"
        >
          <Heading />
          <ul className="divide-y divide-border rounded-2xl border border-border">
            <li className={ROW} data-testid="cascade-source-amount">
              <p className="text-[15px] font-semibold leading-5">
                <Trans>Ця транзакція</Trans>
              </p>
              <Change
                from={plan.oldSourceAmount}
                to={plan.newSourceAmount}
                currency={plan.sourceCurrency}
              />
              {plan.sourceWarnings.map((w) => (
                <WarningLine key={w.code} warning={w} testId={`cascade-source-warning-${w.code}`} />
              ))}
            </li>
            {plan.derivatives.map((d) => (
              <DerivativeRow key={d.id} derivative={d} />
            ))}
          </ul>
          {plan.sourcePaymentFact ? (
            <SalaryPaymentFact fact={plan.sourcePaymentFact} paidCurrency={plan.sourceCurrency} />
          ) : (
            plan.derivatives.length === 0 && (
              <p className={MUTED} data-testid="cascade-preview-empty">
                {NOTHING_LINKED}
              </p>
            )
          )}
        </div>
      )}
    </section>
  )
}

const Heading = (): ReactNode => (
  <h3 className="text-[13px] font-semibold text-muted-foreground">
    <Trans>Що зміниться</Trans>
  </h3>
)

function Notice({
  testId,
  title,
  isError = false,
  action,
  children,
}: {
  testId: string
  title?: ReactNode
  /** The save is refused; amber says only that the plan is out of date. */
  isError?: boolean
  action: { label: ReactNode; run: () => void; testId: string }
  children: ReactNode
}) {
  return (
    <div
      role="alert"
      className={cn(
        // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
        'flex items-start gap-3 rounded-2xl border p-3.5 text-sm',
        isError ? 'border-destructive/50 bg-destructive/15' : 'border-amber-300/40 bg-amber-300/10',
      )}
      data-testid={testId}
    >
      <AlertCircle
        // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
        className={cn('mt-0.5 h-4 w-4 shrink-0', isError ? 'text-destructive' : 'text-amber-300')}
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        {title && <p className="text-base font-semibold leading-5">{title}</p>}
        <p>{children}</p>
        <Button
          type="button"
          variant="secondary"
          onClick={action.run}
          className="mt-3 h-auto min-h-11 whitespace-normal tabular-nums [@media(pointer:fine)]:min-h-9"
          data-testid={action.testId}
        >
          {action.label}
        </Button>
      </div>
    </div>
  )
}

/** «120,00 USD → 125,00 USD»; the arrow wraps with the new value. */
const Change = ({
  from,
  to,
  currency,
}: {
  from: number
  to: number
  currency: string
}): ReactNode => (
  <p className="flex flex-wrap items-center gap-x-1.5 text-[15px] leading-5 tabular-nums">
    <span className="whitespace-nowrap text-muted-foreground">
      {fmtAmount(from, currency, decimalsToTellApart(from, to))}
    </span>
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-semibold">
      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
      {fmtAmount(to, currency, decimalsToTellApart(from, to))}
    </span>
  </p>
)

function receiverOf({ type, receiverName }: CascadeDerivativePlan): string | null {
  if (!receiverName) return null
  if (SENIOR_DERIVATIVE_TYPES.has(type)) return i18n._(msg`Сеньйор: ${receiverName}`)
  if (DROP_DERIVATIVE_TYPES.has(type)) return i18n._(msg`Дроп: ${receiverName}`)
  return null
}

function DerivativeRow({ derivative: d }: { derivative: CascadeDerivativePlan }) {
  const receiver = receiverOf(d)
  const old = fmtAmount(d.oldAmount, d.currency)
  return (
    <li className={ROW} data-testid={`cascade-derivative-${d.id}`}>
      <div>
        <p className="text-[15px] font-semibold leading-5">{i18n._(TYPE_LABEL_MESSAGES[d.type])}</p>
        {receiver && <p className={RECEIVER}>{receiver}</p>}
      </div>
      {d.newAmount === null ? (
        <p className="text-[15px] leading-5 tabular-nums">
          <Trans>{old}, залишиться без змін</Trans>
        </p>
      ) : (
        <Change from={d.oldAmount} to={d.newAmount} currency={d.currency} />
      )}
      {d.settledAmount > 0 && (
        <p
          // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
          className={cn(MUTED, 'tabular-nums')}
        >
          <Trans>Виплачено {fmtAmount(d.settledAmount, d.settledCurrency ?? d.currency)}</Trans>
        </p>
      )}
      {!!d.remainingToPay && (
        <p
          // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
          className={cn(MUTED, 'tabular-nums')}
        >
          <Trans>До доплати {fmtAmount(d.remainingToPay, d.currency)}</Trans>
        </p>
      )}
      {d.needsReconfirm && (
        <p
          // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
          className={cn(NOTE, 'text-amber-300')}
          data-testid={`cascade-derivative-reconfirm-${d.id}`}
        >
          <RotateCcw className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <Trans>Повернеться в очікування розрахунку</Trans>
        </p>
      )}
      {d.warnings.map((w) => (
        <WarningLine
          key={w.code}
          warning={w}
          testId={`cascade-derivative-warning-${d.id}-${w.code}`}
        />
      ))}
    </li>
  )
}

function WarningLine({
  warning,
  testId,
}: {
  warning: CascadeDerivativePlan['warnings'][number]
  testId: string
}) {
  const isBlocking = BLOCKING_WARNING_CODES.has(warning.code)
  const Icon = isBlocking ? AlertCircle : AlertTriangle
  return (
    <p
      // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
      className={cn(NOTE, isBlocking ? 'text-destructive' : 'text-amber-300')}
      data-testid={testId}
    >
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>{cascadeWarningMessage(warning)}</span>
    </p>
  )
}

/** A paid salary keeps its obligation in the currency of the contract, at the recorded rate. */
function SalaryPaymentFact({
  fact,
  paidCurrency,
}: {
  fact: NonNullable<CascadePlan['sourcePaymentFact']>
  paidCurrency: string
}) {
  const locale = useLocale()
  // No «USDT» default: an unknown currency is left out, never guessed.
  const currency = fact.originalCurrency ?? ''
  const decimals = decimalsToTellApart(fact.oldOriginalAmount, fact.newOriginalAmount)
  const oldAmount = fmtAmount(fact.oldOriginalAmount, currency, decimals)
  const newAmount = fmtAmount(fact.newOriginalAmount, currency, decimals)
  const figure = formatNumber(Number(fact.exchangeRate), locale, { maximumSignificantDigits: 6 })
  const rate = currency ? `${figure}\u00a0${paidCurrency}/${currency}` : figure
  return (
    <div className="space-y-2">
      {fact.recomputed ? (
        <p className="text-sm tabular-nums" data-testid="cascade-salary-obligation">
          <Trans>
            Зобов’язання за зарплатою: {oldAmount} → {newAmount} за курсом переказу {rate}
          </Trans>
        </p>
      ) : (
        <p
          // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
          className={cn(NOTE, 'text-amber-300')}
          data-testid="cascade-salary-rate-missing"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>
            <Trans>
              Курс переказу не записано. Зобов’язання залишиться {oldAmount}, зміниться лише
              виплачена сума.
            </Trans>
          </span>
        </p>
      )}
      <p
        // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
        className={cn(NOTE, 'text-amber-300')}
        data-testid="cascade-salary-invoice-reissue"
      >
        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
        <span>
          <Trans>
            Якщо рахунок уже виставлено, його буде анульовано, і співробітник підпише новий.
          </Trans>
        </span>
      </p>
    </div>
  )
}
