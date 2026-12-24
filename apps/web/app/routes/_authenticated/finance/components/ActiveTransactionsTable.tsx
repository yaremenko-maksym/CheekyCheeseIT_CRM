import { Link } from '@tanstack/react-router'
import { BadgeCheck, HandCoins } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { AdminActiveTransaction, TransactionDto } from '@crm/shared'

import { FINE_POINTER_QUERY, useDeviceClass, useMediaQuery } from '@/hooks/use-device-class'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { HOME_BOX } from '@/routes/_authenticated/routing/components/HomeSection'
import {
  MoneyRow,
  MoneyRowSkeleton,
  type MoneyRowAction,
} from '@/routes/_authenticated/routing/components/MoneyRow'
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

/** The text line is 20 px high; `after` reaches 4 px on into the free side, away from the next link. */
const LINK_CLASS =
  // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
  'relative inline-block rounded-sm underline-offset-4 after:absolute after:inset-x-0 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
// Stryker disable next-line StringLiteral: layout only, no test can tell these classes from none.
const REACH_UP = 'after:-top-1 after:bottom-0'
// Stryker disable next-line StringLiteral: layout only, no test can tell these classes from none.
const REACH_DOWN = 'after:top-0 after:-bottom-1'

/** A person by name, linked to the profile when there is an account. */
function Person({ id, name, reach }: { id: string | null; name: string; reach: string }) {
  if (!id) return name
  return (
    <Link to="/profile/$userId" params={{ userId: id }} className={cn(LINK_CLASS, reach)}>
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
  // A name in a row is one text line high: a link for a mouse only. For a finger, and on the phone,
  // the names are plain text and the menu of the row has the places.
  const finePointer = useMediaQuery(FINE_POINTER_QUERY)
  const links = useDeviceClass() !== 'mobile' && finePointer

  if (!transactions)
    return (
      <div className={HOME_BOX} data-testid="admin-active-tx-loading">
        {[0, 1, 2, 3, 4].map((i) => (
          <MoneyRowSkeleton key={i} />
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
        const payer = tx.receiverName ? tx.senderName : null
        // Keeps the macro below on one line: under Stryker a `{' '}` in it misses the en entry.
        const payerId = links ? tx.senderId : null
        const project = tx.projectId && tx.projectName ? tx.projectId : null
        const people = [
          person && { id: personId, name: person },
          payer && { id: tx.senderId, name: payer },
        ]
        const places = people.flatMap((who) =>
          who && who.id
            ? [
                <Link key={who.id} to="/profile/$userId" params={{ userId: who.id }}>
                  <Trans>Відкрити профіль {who.name}</Trans>
                </Link>,
              ]
            : [],
        )
        if (project)
          places.push(
            <Link key={project} to="/projects/$projectId" params={{ projectId: project }}>
              <Trans>Відкрити проєкт</Trans>
            </Link>,
          )
        return (
          <MoneyRow
            key={tx.id}
            tx={tx}
            name={name}
            title={<Person id={person && links ? personId : null} name={name} reach={REACH_UP} />}
            project={
              project &&
              (links ? (
                <Link
                  to="/projects/$projectId"
                  params={{ projectId: project }}
                  className={cn(LINK_CLASS, REACH_DOWN)}
                >
                  {tx.projectName}
                </Link>
              ) : (
                <span>{tx.projectName}</span>
              ))
            }
            // The business day, as on the finance page.
            date={formatTxOrCreated(row.txDate, row.txDate, locale)}
            note={
              payer ? (
                // The gap keeps the reach of the project link off the payer.
                <span className="basis-full sm:mt-1" data-testid={`tx-payer-${tx.id}`}>
                  <Trans>
                    Платник: <Person id={payerId} name={payer} reach={REACH_DOWN} />
                  </Trans>
                </span>
              ) : (
                // The title is who pays, as in no other row: say so.
                tx.type === 'PAYOUT' &&
                !tx.receiverName &&
                person && (
                  <span className="basis-full" data-testid={`tx-receiver-${tx.id}`}>
                    {shown.receiverLabel ? (
                      <Trans>Отримувач: {shown.receiverLabel}</Trans>
                    ) : (
                      <Trans>Це платник</Trans>
                    )}
                  </span>
                )
              )
            }
            action={actionOf(tx)}
            places={links ? [] : places}
            testId={`tx-row-${tx.id}`}
            statusTestId={`tx-status-badge-${tx.status.toLowerCase()}`}
          />
        )
      })}
    </ul>
  )
}
