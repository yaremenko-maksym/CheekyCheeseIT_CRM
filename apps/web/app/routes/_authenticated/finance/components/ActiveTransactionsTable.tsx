import { Link } from '@tanstack/react-router'
import { BadgeCheck, HandCoins } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { AdminActiveTransaction, TransactionDto } from '@crm/shared'

import { RowSkeleton } from '@/components/ui/skeletons'
import { useLocale } from '@/lib/i18n'
import { HOME_BOX } from '@/routes/_authenticated/routing/components/HomeSection'
import { MoneyRow, type MoneyRowAction } from '@/routes/_authenticated/routing/components/MoneyRow'
import { formatTxOrCreated } from '../utils/tx-date'
import { withLocalizedCompanyLabels } from './counterparty-label'

/**
 * The slim row of GET /api/admin/summary as the `TransactionDto` the finance dialogs work on (they
 * read `id` and `payoutRequestId`); what the summary does not carry is null.
 */
function toTransactionDto(t: AdminActiveTransaction): TransactionDto {
  return {
    id: t.id,
    type: t.type,
    status: t.status,
    amount: t.amount,
    currency: t.currency,
    senderId: t.senderId,
    senderLabel: t.senderLabel,
    senderName: t.senderName,
    receiverId: t.receiverId,
    receiverLabel: t.receiverLabel,
    receiverName: t.receiverName,
    projectId: t.projectId,
    projectName: t.projectName,
    // The payout REQUEST id, not the transaction id.
    payoutRequestId: t.payoutRequestId,
    payoutRequest: null,
    seniorSharePercent: null,
    seniorSharePercentSource: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    txHash: null,
    txFromAddress: null,
    validatedBy: null,
    validatedAt: null,
    rejectionReason: null,
    notes: null,
    salaryMonth: null,
    txDate: t.txDate,
    recipientId: null,
    // Not in the summary and never shown: a nil UUID, the shape the DTO asks for.
    createdBy: '00000000-0000-0000-0000-000000000000',
    createdAt: t.txDate,
    updatedAt: t.txDate,
  }
}

type ActiveTransactionsTableProps = {
  /** Undefined while they load. */
  transactions: AdminActiveTransaction[] | undefined
  /** Each opens the finance dialog of its kind. */
  onConfirmPayout: (tx: TransactionDto) => void
  onSettleSeniorPayout: (tx: TransactionDto) => void
  onPaySalary: (tx: TransactionDto) => void
}

const LINK_CLASS =
  // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
  'rounded-sm underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/** A person by name, linked to the profile when there is an account. */
function Person({ id, name }: { id: string | null; name: string }) {
  if (!id) return name
  return (
    <Link to="/profile/$userId" params={{ userId: id }} className={LINK_CLASS}>
      {name}
    </Link>
  )
}

/** «Активні транзакції» of the ADMIN home: who the money goes to, what it is, the one action. */
export function ActiveTransactionsTable({
  transactions,
  onConfirmPayout,
  onSettleSeniorPayout,
  onPaySalary,
}: ActiveTransactionsTableProps) {
  const { t } = useLingui()
  const locale = useLocale()

  if (!transactions)
    return (
      <div className={HOME_BOX} data-testid="admin-active-tx-loading">
        {[0, 1, 2, 3, 4].map((i) => (
          <RowSkeleton key={i} lead />
        ))}
      </div>
    )

  if (transactions.length === 0)
    return (
      <div className={HOME_BOX} data-testid="admin-active-tx-empty">
        <p className="px-4 py-6 text-center text-[15px] leading-[22px] text-muted-foreground">
          {t`Активних транзакцій немає`}
        </p>
      </div>
    )

  const actionOf = (tx: TransactionDto): MoneyRowAction | undefined => {
    if (tx.type === 'PAYOUT' && tx.status === 'PENDING_PAYMENT')
      return {
        label: t`Підтвердити оплату`,
        icon: BadgeCheck,
        testId: `confirm-payout-button-${tx.id}`,
        run: () => onConfirmPayout(tx),
      }
    if (
      (tx.type === 'SENIOR_PENDING_PAYOUT' || tx.type === 'DROP_PENDING_PAYOUT') &&
      tx.status === 'PENDING_PAYMENT'
    )
      return {
        label: t`Розрахуватися`,
        icon: HandCoins,
        testId: `tx-row-settle-senior-payout-${tx.id}`,
        run: () => onSettleSeniorPayout(tx),
      }
    if (tx.type === 'SALARY' && tx.status === 'PENDING')
      return {
        label: t`Розрахуватися`,
        icon: HandCoins,
        testId: `tx-row-pay-salary-${tx.id}`,
        run: () => onPaySalary(tx),
      }
    return undefined
  }

  return (
    <ul className={HOME_BOX} data-testid="admin-active-tx-table">
      {transactions.map((row) => {
        const tx = toTransactionDto(row)
        const shown = withLocalizedCompanyLabels(tx, t`Рахунок компанії`)
        // The person of the row: who gets the money, else who sends it, else the label of a side.
        const person = tx.receiverName ?? tx.senderName
        const personId = tx.receiverName ? tx.receiverId : tx.senderId
        const name = person ?? shown.receiverLabel ?? shown.senderLabel ?? t`Невідома особа`
        return (
          <MoneyRow
            key={tx.id}
            tx={tx}
            name={name}
            title={<Person id={person ? personId : null} name={name} />}
            project={
              tx.projectId &&
              tx.projectName && (
                <Link
                  to="/projects/$projectId"
                  params={{ projectId: tx.projectId }}
                  className={LINK_CLASS}
                >
                  {tx.projectName}
                </Link>
              )
            }
            // The business day, as on the finance page.
            date={formatTxOrCreated(row.txDate, row.txDate, locale)}
            note={
              tx.receiverName &&
              tx.senderName && (
                <span className="basis-full" data-testid={`tx-payer-${tx.id}`}>
                  <Trans>
                    Платник: <Person id={tx.senderId} name={tx.senderName} />
                  </Trans>
                </span>
              )
            }
            action={actionOf(tx)}
            testId={`tx-row-${tx.id}`}
            statusTestId={`tx-status-badge-${tx.status.toLowerCase()}`}
          />
        )
      })}
    </ul>
  )
}
