import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useLingui } from '@lingui/react/macro'
import { ChevronRight, ExternalLink } from 'lucide-react'
import { formatDate, formatMonthLabel, formatNumber, type TransactionDto } from '@crm/shared'
import { Skeleton } from '@/components/ui/skeleton'
import { useAuth } from '@/context/auth'
import { useLocale } from '@/lib/i18n'
import { transferUrl } from '@/lib/tx-hash'
import { cn } from '@/lib/utils'
import { dayOf } from '../../list-view'
import { settlementSplit } from '../../cascade-preview'
import { fmtAmount, fmtRate, typeLabelMessage, type ExchangeRates } from '../../constants'
import { CopyHashButton } from '../CopyHashButton'
import { partiesFor, partyText, txParties, type TxParty } from '../transaction-row/tx-parties'

/** One card of rows; the lines between them start at the labels (detail-375). */
export function FactCard({ children, ...rest }: { children: ReactNode; 'data-testid'?: string }) {
  return (
    <div className="@container overflow-hidden rounded-xl border border-border bg-card" {...rest}>
      {children}
    </div>
  )
}

/** The outer edge of a row; the line above it stands on the inner box, 16 px in. */
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
export const FACT_ROW = 'group/fact block pl-4 text-base first:[&>*]:border-t-0'
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
export const FACT_INNER = 'flex min-h-[52px] items-center gap-4 border-t border-border py-3 pr-4'
const FACT_LINK =
  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
  'transition-colors hover:bg-accent/50 active:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
/** Beside its label it stands at the right edge; a figure is never broken. */
const VALUE =
  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
  'min-w-0 flex-1 text-right break-words tabular-nums group-data-[figure=true]/fact:flex-none group-data-[figure=true]/fact:text-left group-data-[figure=true]/fact:whitespace-nowrap group-data-[stacked=true]/fact:text-left'

/** Longer than this, label and value do not share a line even in the desktop panel (R4-28). */
const ONE_LINE = 36

type Target =
  | { to: '/profile/$userId'; params: { userId: string } }
  | { to: '/projects/$projectId'; params: { projectId: string } }

interface FactProps {
  label: string
  /** `undefined` holds the place of a value that is on its way. */
  value: string | undefined
  /** The row opens this: one link with an arrow. */
  target?: Target | undefined
  stacked?: boolean
  /** Money, a rate or a share: never broken. It goes under its label when the line is too short. */
  figure?: boolean
  /** A figure that comes later: on a narrow card it stands under its label from the start. */
  late?: boolean
  tone?: string
  testId?: string
  children?: ReactNode
}

function Fact(props: FactProps) {
  const { label, value, target, figure, late, tone, testId, children } = props
  const isFigure = figure || late
  const isStacked = props.stacked ?? (!isFigure && label.length + (value?.length ?? 0) > ONE_LINE)
  const row = {
    'data-testid': 'detail-fact',
    // What the classes below look at.
    'data-stacked': isStacked,
    'data-figure': !!isFigure,
    'data-late': !!late,
  }
  const inner = (
    <div className={FACT_INNER}>
      <div className="flex min-w-0 flex-1 items-center gap-x-4 group-data-[figure=true]/fact:flex-wrap group-data-[figure=true]/fact:justify-between group-data-[figure=true]/fact:gap-y-0.5 group-data-[stacked=true]/fact:block group-data-[stacked=true]/fact:space-y-0.5">
        <div
          data-testid="detail-fact-label"
          className="shrink-0 text-muted-foreground group-data-[late=true]/fact:@max-xs:w-full group-data-[late=true]/fact:@max-xs:text-[13px] group-data-[stacked=true]/fact:text-[13px]"
        >
          {label}
        </div>
        <div data-testid={testId ?? 'detail-fact-value'} className={cn(VALUE, tone)}>
          {children ?? value ?? (
            // As high as the line of text it stands for.
            <Skeleton aria-hidden="true" className="my-0.5 ml-auto h-5 w-28" />
          )}
        </div>
      </div>
      {target ? (
        <ChevronRight
          aria-hidden="true"
          data-testid="detail-fact-arrow"
          className="size-4.5 shrink-0 text-muted-foreground"
        />
      ) : null}
    </div>
  )
  return target ? (
    <Link {...target} {...row} className={cn(FACT_ROW, FACT_LINK)}>
      {inner}
    </Link>
  ) : (
    <div {...row} className={FACT_ROW}>
      {inner}
    </div>
  )
}

function HashFact({ hash, receiptLink }: { hash: string; receiptLink: string | null }) {
  const { t } = useLingui()
  return (
    <Fact label={t`Хеш транзакції`} value={hash} stacked>
      <span className="flex items-start gap-1">
        <a
          href={transferUrl(hash, receiptLink)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-w-0 items-center gap-1.5 break-all font-mono text-xs text-primary underline-offset-2 hover:underline pointer-coarse:min-h-11"
        >
          {hash}
          <ExternalLink aria-hidden="true" className="h-3 w-3 shrink-0" />
        </a>
        <CopyHashButton hash={hash} />
      </span>
    </Fact>
  )
}

/** The rows of the card before anything is known of the record. */
export function FactsPlaceholder() {
  const { t } = useLingui()
  return (
    <FactCard data-testid="detail-facts">
      {[t`Тип`, t`Платник`, t`Отримувач`, t`Валюта`, t`Дата`].map((label) => (
        <Fact key={label} label={label} value={undefined} />
      ))}
    </FactCard>
  )
}

/**
 * The kinds whose detail reads the parties as the API sends them, masked there for the viewer. An
 * ADMIN_INCOME reads the same either way: see `usePartyFacts`.
 */
const AS_SENT = new Set<TransactionDto['type']>([
  'SENIOR_INCOME',
  'EXPENSE',
  'SALARY',
  'ADMIN_TRANSFER',
  'PAYOUT',
  'PAYOUT_ADMIN',
])

/** Who pays and who receives, under the names each kind of record has for them. */
function usePartyFacts(tx: TransactionDto): { label: string; party: TxParty }[] {
  const { t } = useLingui()
  const { user } = useAuth()
  // Stryker disable next-line StringLiteral: the role is only compared with real roles, so any other fallback string reads the same
  const role = user?.role ?? ''
  const viewer = { id: user?.id, displayName: user?.displayName, role }
  const company = t`Рахунок компанії`
  const parties = AS_SENT.has(tx.type) ? txParties(tx, company) : partiesFor(tx, viewer, company)
  if (!parties) return []
  const { from, to } = parties
  const payer = { label: t`Платник`, party: from }
  const receiver = { label: t`Отримувач`, party: to }
  switch (tx.type) {
    case 'EXPENSE':
      return [
        { label: t`Відправник`, party: from },
        { label: t`Категорія`, party: to },
      ]
    case 'ADMIN_INCOME':
    case 'SENIOR_INCOME': {
      // The oldest incomes of an admin name the admin who received as the sender.
      const isOldest = tx.type === 'ADMIN_INCOME' && !tx.receiverName
      return [
        // Without a client the pair falls back to the project, which has a row of its own.
        ...(tx.senderLabel && role !== 'MANAGER' ? [payer] : []),
        isOldest
          ? { ...receiver, party: { id: tx.senderId, name: tx.senderName, label: null } }
          : receiver,
      ]
    }
    case 'SALARY':
      // Only the ADMIN's list says who pays a salary, so only the ADMIN's detail does.
      return role === 'ADMIN' ? [payer, receiver] : [receiver]
    case 'PAYOUT_CONFIRMED':
      // Without a payer the row keeps how it was paid in the same place.
      return [
        tx.senderId || tx.senderName ? payer : { label: t`Спосіб виплати`, party: from },
        receiver,
      ]
    default:
      return [payer, receiver]
  }
}

function useShareText() {
  const { t } = useLingui()
  return (percent: number, source: TransactionDto['seniorSharePercentSource']) => {
    switch (source) {
      case 'PROJECT':
        return t`${percent}% за проєктом`
      case 'TEAM':
        return t`${percent}% за командою`
      case 'USER_DEFAULT':
        return t`${percent}% за замовчуванням`
      default:
        // Rows booked before the source was kept.
        return t`${percent}%`
    }
  }
}

export interface TransactionFactsProps {
  tx: TransactionDto
  rates: ExchangeRates | undefined
  /** The rate is on its way: its row keeps the place. */
  isRatePending: boolean
  /** The single record is on its way: the amounts of a payout come only with it. */
  isPending: boolean
  /** ADMIN: the audience for the recorded payment fact. A render gate, not RBAC (SR-L-2). */
  privileged: boolean
}

export function TransactionFacts({
  tx,
  rates,
  isRatePending,
  isPending,
  privileged,
}: TransactionFactsProps) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const parties = usePartyFacts(tx)
  const shareText = useShareText()
  const settlement = settlementSplit(tx)
  // Another currency (`null`) and a closed row (`0`) leave nothing to pay (UX-8).
  const remaining = settlement?.remaining ?? 0
  const isConverted = tx.currency === 'EUR' || tx.currency === 'UAH'
  const share = tx.type === 'SENIOR_INCOME' ? tx.seniorSharePercent : null
  const day = (value: string) => formatDate(value, locale, 'long')
  return (
    <FactCard data-testid="detail-facts">
      <Fact label={t`Тип`} value={i18n._(typeLabelMessage(tx.type))} />
      {tx.type === 'SALARY' && (
        <Fact
          label={t`Період`}
          value={tx.salaryMonth ? formatMonthLabel(tx.salaryMonth, locale) : t`Без місяця`}
        />
      )}
      {parties.map(({ label, party }) => {
        const text = partyText(party)
        return text ? (
          <Fact
            key={label}
            label={label}
            value={text}
            // Only a named user links to a profile.
            target={
              party.name && party.id
                ? { to: '/profile/$userId', params: { userId: party.id } }
                : undefined
            }
          />
        ) : null
      })}
      <Fact label={t`Валюта`} value={tx.currency} />
      {settlement && (
        <Fact
          label={t`Сплачено`}
          value={fmtAmount(settlement.settled, settlement.settledCurrency)}
          testId="tx-detail-settled"
          figure
        />
      )}
      {remaining > 0 && (
        <Fact
          label={t`До сплати`}
          value={fmtAmount(remaining, tx.currency)}
          testId="tx-detail-remaining"
          figure
        />
      )}
      {privileged && tx.originalAmount != null && (
        <>
          <Fact
            label={t`Нараховано`}
            value={fmtAmount(tx.originalAmount, tx.originalCurrency ?? tx.currency)}
            testId="tx-detail-payment-fact"
            figure
          />
          {/* COPY-M-5: units of the paid currency per 1 unit of what was owed. */}
          {tx.exchangeRate != null && (
            <Fact
              label={t`Курс розрахунку`}
              value={`1 ${tx.originalCurrency ?? tx.currency} = ${formatNumber(Number(tx.exchangeRate), locale, { minimumFractionDigits: 4, maximumFractionDigits: 4 })} ${tx.currency}`}
              testId="tx-detail-payment-rate"
              figure
            />
          )}
        </>
      )}
      {isConverted && (rates || isRatePending) && (
        <Fact
          label={t`Курс (USD)`}
          value={rates ? `${fmtRate(tx.currency, rates, locale)} ${t`НБУ`}` : undefined}
          figure
        />
      )}
      {share != null && (
        <>
          <Fact
            label={t`Частка сеньйора`}
            value={shareText(share, tx.seniorSharePercentSource)}
            figure
          />
          {/* A share stays on a gross income only: a settled debt loses it, its amount is the share. */}
          <Fact
            label={t`Частка компанії`}
            value={fmtAmount((parseFloat(tx.amount) * (1 - share / 100)).toFixed(2), tx.currency)}
            figure
          />
        </>
      )}
      {tx.rejectionReason && (
        <Fact
          label={t`Причина відмови`}
          value={tx.rejectionReason}
          stacked
          tone="text-destructive"
        />
      )}
      {tx.deletedAt && tx.deletionReason && (
        <Fact
          label={t`Причина видалення`}
          value={tx.deletionReason}
          stacked
          tone="text-destructive"
        />
      )}
      {tx.type === 'SENIOR_INCOME' && tx.validatedAt && (
        <Fact
          label={
            tx.status === 'REJECTED'
              ? // Stryker disable next-line ObjectLiteral,StringLiteral: Lingui's t() macro must read this descriptor as a literal at compile time; an instrumented literal misses the en entry and the dry run fails before any mutant
                t({ message: 'Перевірено', context: 'the day an income was rejected' })
              : t`Перевірено`
          }
          value={day(tx.validatedAt)}
        />
      )}
      <Fact label={t`Дата`} value={day(dayOf(tx))} />
      {tx.projectId && tx.projectName && (
        <Fact
          label={t`Проєкт`}
          value={tx.projectName}
          target={{ to: '/projects/$projectId', params: { projectId: tx.projectId } }}
        />
      )}
      {tx.notes && <Fact label={t`Примітки`} value={tx.notes} />}
      {/* An old salary carries its hash instead of a receipt; a payout always shows it. */}
      {tx.txHash &&
        (tx.type === 'PAYOUT' ||
          tx.type === 'PAYOUT_ADMIN' ||
          (tx.type === 'SALARY' && !tx.receiptDocumentId && !tx.receiptExternalUrl)) && (
          <HashFact hash={tx.txHash} receiptLink={tx.receiptExternalUrl} />
        )}
      <PayoutFacts tx={tx} isPending={isPending} />
    </FactCard>
  )
}

/** Last in the card: they come with the single record, and nothing under them may move. */
function PayoutFacts({ tx, isPending }: { tx: TransactionDto; isPending: boolean }) {
  const { t } = useLingui()
  const shareText = useShareText()
  const request = tx.payoutRequest
  const isAwaited = isPending && !!tx.payoutRequestId
  if (!request && !isAwaited) return null
  if (tx.type === 'PAYOUT_ADMIN')
    return (
      <Fact
        late
        label={t`Загальний дохід`}
        value={request ? `${fmtAmount(request.payableAmount, 'USDT')} × 50%` : undefined}
      />
    )
  if (tx.type !== 'PAYOUT') return null
  return (
    <>
      <Fact
        late
        label={t`Дохід сеньйора`}
        value={request ? fmtAmount(request.incomeAmount, 'USDT') : undefined}
      />
      {/* What the payout brings the company, paid or not: the status above says which. */}
      <Fact
        late
        label={t`Частка компанії`}
        value={request ? fmtAmount(request.payableAmount, 'USDT') : undefined}
      />
      {(!request || request.seniorSharePercent != null) && (
        <Fact
          late
          label={t`Частка сеньйора`}
          value={
            request?.seniorSharePercent != null
              ? shareText(request.seniorSharePercent, request.seniorSharePercentSource)
              : undefined
          }
        />
      )}
    </>
  )
}
