import type { ReactElement, ReactNode } from 'react'
import {
  ArrowDownLeft,
  ArrowLeftRight,
  Banknote,
  Ellipsis,
  HandCoins,
  Wallet,
  type LucideIcon,
} from 'lucide-react'
import { useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { RowGrid } from '@/components/ui/list-row'
import { RowSkeleton } from '@/components/ui/skeletons'
import { useDeviceClass } from '@/hooks/use-device-class'
import {
  STATUS_COLORS,
  STATUS_LABEL_MESSAGES,
  fmtAmount,
  typeLabelMessage,
} from '@/routes/_authenticated/finance/constants'

const TYPE_ICONS: Partial<Record<TransactionDto['type'], LucideIcon>> = {
  SENIOR_PENDING_PAYOUT: HandCoins,
  DROP_PENDING_PAYOUT: HandCoins,
  PAYOUT: Wallet,
  SALARY: Banknote,
  ADMIN_INCOME: ArrowDownLeft,
  SENIOR_INCOME: ArrowDownLeft,
  DROP_INCOME: ArrowDownLeft,
}

export interface MoneyRowAction {
  label: string
  icon: LucideIcon
  testId: string
  run: () => void
}

/** The row and the column of its action, the same on every row, so the amounts end on one edge. */
const ROW_CLASS =
  // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
  'grid grid-cols-[minmax(0,1fr)_3rem] items-center border-border not-first:border-t sm:grid-cols-[minmax(0,1fr)_15rem]'

export function MoneyRowSkeleton() {
  return (
    <div className={ROW_CLASS}>
      <RowSkeleton lead />
    </div>
  )
}

/**
 * One money row of Home. The action has one trailing column, also on a row without one: a button from
 * 640 px, on the phone the menu «Дії» with the action and the places a link would lead to.
 */
export function MoneyRow({
  tx,
  title,
  name,
  project,
  date,
  note,
  action,
  places = [],
  testId,
  statusTestId,
}: {
  tx: Pick<TransactionDto, 'type' | 'status' | 'amount' | 'currency' | 'projectName'>
  title: ReactNode
  /** The title as text: it names the row and its menu. */
  name: string
  project?: ReactNode
  /** Already formatted: each list shows its own day. */
  date: string
  /** One more fact on its own line under the others. */
  note?: ReactNode
  action?: MoneyRowAction | undefined
  /** Links for the menu of the phone, where a name in the row is too small to press. */
  places?: ReactElement[]
  testId: string
  statusTestId: string
}) {
  const { t, i18n } = useLingui()
  const phone = useDeviceClass() === 'mobile'
  const TypeIcon = TYPE_ICONS[tx.type] ?? ArrowLeftRight
  const type = i18n._(typeLabelMessage(tx.type))
  const status = i18n._(STATUS_LABEL_MESSAGES[tx.status])
  const amount = fmtAmount(tx.amount, tx.currency)
  return (
    <li
      aria-label={[name, type, project && tx.projectName, amount, status]
        .filter(Boolean)
        .join(', ')}
      data-testid={testId}
      // Stryker disable next-line StringLiteral: layout only, no test can tell these classes from none.
      className={`@container ${ROW_CLASS}`}
    >
      <RowGrid
        leadFromWide
        twoLine
        leading={
          <span className="flex size-9 items-center justify-center rounded-lg bg-muted">
            <TypeIcon className="size-4" aria-hidden="true" />
          </span>
        }
        title={title}
        amount={amount}
        line2={
          <>
            <span className="font-medium">{type}</span>
            {project}
            <span className="tabular-nums">{date}</span>
            {note}
          </>
        }
        trailing={
          <Badge
            variant="outline"
            className={`text-[11px] ${STATUS_COLORS[tx.status]}`}
            data-testid={statusTestId}
          >
            {status}
          </Badge>
        }
      />
      {phone
        ? (action || places.length > 0) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" className="size-11 p-0" aria-label={t`Дії: ${name}`}>
                  <Ellipsis className="size-5" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {action && (
                  <DropdownMenuItem
                    className="min-h-11"
                    onSelect={action.run}
                    data-testid={action.testId}
                  >
                    <action.icon className="size-4" aria-hidden="true" />
                    {action.label}
                  </DropdownMenuItem>
                )}
                {places.map((place) => (
                  <DropdownMenuItem key={place.key} asChild className="min-h-11">
                    {place}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )
        : action && (
            <Button
              variant="secondary"
              className="mr-4 h-11 px-2 text-[13px] lg:pointer-fine:h-9"
              onClick={action.run}
              data-testid={action.testId}
            >
              <action.icon className="size-4" aria-hidden="true" />
              {action.label}
            </Button>
          )}
    </li>
  )
}
