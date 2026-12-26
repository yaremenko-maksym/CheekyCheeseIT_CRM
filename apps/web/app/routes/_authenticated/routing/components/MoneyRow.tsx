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
import { DATE_LINE, RowGrid } from '@/components/ui/list-row'
import { RowSkeleton } from '@/components/ui/skeletons'
import { useDeviceClass } from '@/hooks/use-device-class'
import { cn } from '@/lib/utils'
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

/**
 * The row and the column of its action, the same on every row, so the amounts end on one edge. Up to
 * 678 px the column is narrower and its label may take two lines: a name needs the room beside its amount.
 */
const ROW_CLASS =
  // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
  '@container grid grid-cols-[minmax(0,1fr)_3rem] items-center border-border not-first:border-t sm:grid-cols-[minmax(0,1fr)_11rem] min-[42.375rem]:grid-cols-[minmax(0,1fr)_13.5rem]'

/**
 * Beside the action column the facts of a row with a project take two lines up to a 760 px list, so the
 * second bar stands under the first one there.
 */
const PROJECT_BAR = 'sm:@min-[540px]:@max-[760px]:basis-full'

/** `short`: a list without projects. */
export function MoneyRowSkeleton({ short = false }: { short?: boolean }) {
  return (
    <div className={ROW_CLASS}>
      <RowSkeleton lead besideAction factsClass={short ? undefined : PROJECT_BAR} />
    </div>
  )
}

/**
 * One money row of Home. The action has one trailing column, also on a row without one: a button from
 * 640 px (without an icon: the longest label needs the whole column), on the phone an item of the menu
 * «Дії». The places a finger cannot press in the row are in that menu at every width.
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
  /** Left out in a list without projects; `null` in a row that has none. */
  project?: ReactNode
  /** Already formatted: each list shows its own day. */
  date: string
  /** One more fact on its own line under the others. */
  note?: ReactNode
  action?: MoneyRowAction | undefined
  /** Links for the menu, when the names in the row are plain text: too small to press. */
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
  // An old status of 246 px, the only one that does not fit beside the type.
  const longStatus = tx.status === 'PENDING_CASH_CONFIRM'
  // Short types and a date alone fit side by side on a tablet; a project needs more room.
  const [typeTrack, factsTrack] =
    project === undefined
      ? ['@min-[552px]:basis-28', 'basis-15 @min-[552px]:flex']
      : ['@min-[540px]:basis-32', 'basis-28 @min-[540px]:flex']
  return (
    <li
      aria-label={[name, type, project && tx.projectName, amount, status]
        .filter(Boolean)
        .join(', ')}
      // A payment that takes this row away moves the focus to the next one (`useReturnFocus`).
      data-list-row
      data-testid={testId}
      className={ROW_CLASS}
    >
      <RowGrid
        leadFromWide
        besideAction
        trailingWraps={longStatus}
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
            {/* Two tracks, so the projects and the dates of all rows start on one line. Their sizes do
                not depend on the words: where both do not fit, the second goes under in every row. */}
            <span
              data-slot="money-row-type"
              className={cn(
                // Stryker disable next-line StringLiteral: layout only; the browser spec drop-routing-hub measures it.
                'font-medium @min-[552px]:grow @min-[864px]:basis-64',
                typeTrack,
              )}
            >
              {type}
            </span>
            <span
              className={cn(
                // Stryker disable next-line StringLiteral: layout only; the browser spec drop-routing-hub measures it.
                'contents min-w-0 grow-[9999] flex-wrap gap-x-2',
                factsTrack,
              )}
            >
              {project}
              <span className={cn('tabular-nums', DATE_LINE)}>{date}</span>
              {note}
            </span>
          </>
        }
        trailing={
          <Badge
            variant="outline"
            // 18 px, inside the 20 px line: a taller one covers the amount above it.
            size="compact"
            className={cn(
              // Stryker disable next-line StringLiteral: layout only, no test can tell these classes from none.
              'text-[11px]',
              longStatus &&
                // Stryker disable next-line StringLiteral: layout only; the browser spec drop-routing-hub measures it.
                'h-auto min-h-[18px] text-right whitespace-normal @min-[540px]:max-w-36 @min-[864px]:max-w-none',
              STATUS_COLORS[tx.status],
            )}
            data-testid={statusTestId}
          >
            {status}
          </Badge>
        }
      />
      <div className="flex items-center justify-end gap-1 pr-1">
        {action && !phone && (
          <Button
            variant="secondary"
            className="h-11 min-w-0 flex-1 px-2 text-[13px] leading-4 whitespace-normal last:mr-3 lg:pointer-fine:h-9"
            onClick={action.run}
            data-testid={action.testId}
          >
            {action.label}
          </Button>
        )}
        {((action && phone) || places.length > 0) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" className="size-11 p-0" aria-label={t`Дії: ${name}`}>
                <Ellipsis className="size-5" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {action && phone && (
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
        )}
      </div>
    </li>
  )
}
