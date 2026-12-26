import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { useLingui } from '@lingui/react/macro'
import {
  BadgeCheck,
  CheckCircle2,
  Edit2,
  Eye,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  Wallet,
  type LucideIcon,
} from 'lucide-react'
import type { TransactionDto } from '@crm/shared'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { draftIdOfRow } from '../draft-view'
import { getRowActions } from '../row-actions'
import { HELD_PENDING, HELD_UNKNOWN, getRowWrite, useRowWrite, type RowWrite } from '../row-writes'

export interface RowActionHandlers {
  onValidate?: (tx: TransactionDto) => void
  onInitiatePayout?: (txId: string) => void
  onOpenPayoutDetail?: (payoutRequestId: string) => void
  onConfirmPayout?: (tx: TransactionDto) => void
  onEdit?: (tx: TransactionDto) => void
  onPaySalary?: (tx: TransactionDto) => void
  onAddSalaryPart?: (tx: TransactionDto) => void
  onSettleSeniorPayout?: (tx: TransactionDto) => void
  onAdminEdit?: (tx: TransactionDto) => void
  onDelete?: (tx: TransactionDto) => void
  onRestore?: (tx: TransactionDto) => void
  onAttachReceipt?: (tx: TransactionDto) => void
}

interface RowActionButtonsProps extends RowActionHandlers {
  tx: TransactionDto
  role: string
  currentUserId: string | null | undefined
}

/**
 * `primary` = the row's money action (key `A`), `secondary` = its other §1.2 actions, `tool` =
 * receipt and edit (key `E`), `destructive` = delete, always last (P11: one order everywhere).
 */
export type RowActionKind = 'primary' | 'secondary' | 'tool' | 'destructive'

export type RowActionItem = {
  key: string
  label: string
  run: () => void
  kind: RowActionKind
  icon: LucideIcon
  /** The desktop row's historical test id, kept on the menu item for the E2E specs. */
  testId: string
  /** §9.2: set while the row's write is pending or unknown; `run` is then a no-op. */
  disabledReason?: string
}

/**
 * The row's actions in the P11 order, from the §1.2 gates. A gate yields an item only when its
 * handler is wired, so a read-only consumer gets none.
 */
export function buildRowActionItems(
  tx: TransactionDto,
  role: string,
  currentUserId: string | null | undefined,
  h: RowActionHandlers,
  tr: (d: MessageDescriptor) => string,
  // A component passes the write it is subscribed to: a compiled one reads the store only once.
  write: RowWrite | undefined = getRowWrite(tx.id),
): RowActionItem[] {
  // Not on the server yet: there is nothing to act on.
  if (draftIdOfRow(tx.id)) return []
  const a = getRowActions(tx, role, currentUserId)
  const hasReceipt = !!(tx.receiptDocumentId || tx.receiptExternalUrl)
  const { id, payoutRequestId } = tx
  const items: RowActionItem[] = []
  // §9.2 P1: the money action and every duplicate of it (detail button, «…» item, swipe tile,
  // key `A`) is held while a write on the row runs or its outcome is unknown. SOL4-M-1: so is
  // every other write on this row (delete, receipt, edit), which the one-write-per-row guard
  // refuses anyway; only «Додати частину зарплати» (a new row) stays.
  const held = write ? tr(write.phase === 'unknown' ? HELD_UNKNOWN : HELD_PENDING) : undefined
  const add = (on: boolean, item: RowActionItem) => {
    if (!on) return
    items.push(
      held && item.key !== 'part' ? { ...item, run: () => undefined, disabledReason: held } : item,
    )
  }

  add(a.restore && !!h.onRestore, {
    key: 'restore',
    label: tr(msg`Відновити`),
    run: () => h.onRestore?.(tx),
    kind: 'primary',
    icon: RotateCcw,
    testId: `tx-row-restore-${id}`,
  })
  add(a.validate && !!h.onValidate, {
    key: 'validate',
    label: tr(msg`Валідувати`),
    run: () => h.onValidate?.(tx),
    kind: 'primary',
    icon: CheckCircle2,
    testId: `tx-row-validate-${id}`,
  })
  add(a.initiatePayout && !!h.onInitiatePayout, {
    key: 'initiate',
    label: tr(msg`Сплатити компанії`),
    run: () => h.onInitiatePayout?.(id),
    kind: 'primary',
    icon: Wallet,
    testId: `tx-row-initiate-payout-${id}`,
  })
  add(a.payPayout && !!payoutRequestId && !!h.onOpenPayoutDetail, {
    key: 'pay',
    label: tr(msg`Оплатити`),
    // Stryker disable next-line StringLiteral: unreachable fallback, the gate above admits the item only with a payout request id
    run: () => h.onOpenPayoutDetail?.(payoutRequestId ?? ''),
    kind: 'primary',
    icon: Wallet,
    testId: `row-pay-payout-${id}`,
  })
  add(a.confirmPayout && !!h.onConfirmPayout, {
    key: 'confirm',
    label: tr(msg`Підтвердити оплату`),
    run: () => h.onConfirmPayout?.(tx),
    kind: 'primary',
    icon: BadgeCheck,
    testId: `confirm-payout-button-${id}`,
  })
  add(a.editRejected && !!h.onEdit, {
    key: 'fix',
    label: tr(msg`Виправити`),
    run: () => h.onEdit?.(tx),
    kind: 'primary',
    icon: Edit2,
    testId: `tx-row-edit-${id}`,
  })
  add(a.paySalary && !!h.onPaySalary, {
    key: 'salary',
    label: tr(msg`Розрахуватися`),
    run: () => h.onPaySalary?.(tx),
    kind: 'primary',
    icon: Wallet,
    testId: `tx-row-pay-salary-${id}`,
  })
  add(a.settle && !!h.onSettleSeniorPayout, {
    key: 'settle',
    label: tr(msg`Розрахуватися`),
    run: () => h.onSettleSeniorPayout?.(tx),
    kind: 'primary',
    icon: Wallet,
    testId: `tx-row-settle-senior-payout-${id}`,
  })
  add(a.addSalaryPart && !!h.onAddSalaryPart, {
    key: 'part',
    label: tr(msg`Додати частину зарплати`),
    run: () => h.onAddSalaryPart?.(tx),
    kind: 'secondary',
    icon: Plus,
    testId: `tx-row-add-salary-part-${id}`,
  })
  add(a.attachReceipt && !!h.onAttachReceipt, {
    key: 'receipt',
    label: tr(hasReceipt ? msg`Замінити чек` : msg`Прикріпити чек`),
    run: () => h.onAttachReceipt?.(tx),
    kind: 'tool',
    icon: Paperclip,
    testId: `tx-row-attach-receipt-${id}`,
  })
  add(a.adminEdit && !!h.onAdminEdit, {
    key: 'edit',
    label: tr(msg`Редагувати`),
    run: () => h.onAdminEdit?.(tx),
    kind: 'tool',
    icon: Pencil,
    testId: `tx-row-admin-edit-${id}`,
  })
  add(a.delete && !!h.onDelete, {
    key: 'delete',
    label: tr(msg`Видалити`),
    run: () => h.onDelete?.(tx),
    kind: 'destructive',
    icon: Trash2,
    testId: `tx-row-delete-${id}`,
  })
  return items
}

function ActionMenuItem({
  item,
  testId,
  hint,
}: {
  item: RowActionItem
  testId: string
  hint?: string | undefined
}) {
  return (
    <DropdownMenuItem
      data-testid={testId}
      onSelect={item.run}
      aria-disabled={item.disabledReason ? true : undefined}
      className={cn(
        // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
        'pointer-coarse:min-h-11',
        item.kind === 'destructive' && 'text-destructive focus:text-destructive',
        item.disabledReason && 'items-start opacity-60',
      )}
    >
      <item.icon aria-hidden="true" />
      <span data-testid="row-menu-label" className="flex flex-col">
        {item.label}
        {item.disabledReason ? (
          <span className="text-xs text-muted-foreground">{item.disabledReason}</span>
        ) : null}
      </span>
      {hint ? <DropdownMenuShortcut>{hint}</DropdownMenuShortcut> : null}
    </DropdownMenuItem>
  )
}

/** As many full-width buttons as a phone footer holds without pushing the details out of view. */
const MAX_BUTTONS = 3

/**
 * The row's actions on phone and tablet (§3.4: «detail buttons»), from the same gates as the
 * desktop menu. `folded` (phone): past three, the money action and the receipt stay buttons and
 * the rarer ones go into «Інші дії».
 */
export function RowActionButtons({
  tx,
  role,
  currentUserId,
  folded = false,
  ...h
}: RowActionButtonsProps & { folded?: boolean }) {
  const { t, i18n } = useLingui()
  const write = useRowWrite(tx.id)
  const items = buildRowActionItems(tx, role, currentUserId, h, (d) => i18n._(d), write)
  if (items.length === 0) return null
  const held = items.find((i) => i.disabledReason)?.disabledReason
  const isFolded = folded && items.length > MAX_BUTTONS
  const isButton = (i: RowActionItem) => !isFolded || i.kind === 'primary' || i.key === 'receipt'
  const rare = items.filter((i) => !isButton(i))
  return (
    <div
      data-testid="row-action-buttons"
      className="flex w-full flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end"
    >
      {items.filter(isButton).map((item) => (
        <Button
          key={item.key}
          type="button"
          variant={
            item.kind === 'primary'
              ? // Stryker disable next-line StringLiteral: cva maps an empty variant to its default variant, 'default', so the two render the same
                'default'
              : item.kind === 'destructive'
                ? 'destructive'
                : 'outline'
          }
          className="h-11 w-full sm:w-auto aria-disabled:opacity-50"
          data-testid={`row-action-${item.key}`}
          onClick={item.run}
          aria-disabled={item.disabledReason ? true : undefined}
          aria-describedby={item.disabledReason ? `row-action-held-${tx.id}` : undefined}
        >
          {item.label}
        </Button>
      ))}
      {rare.length > 0 ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              className="h-11 w-full"
              data-testid="row-action-more"
            >
              <MoreHorizontal aria-hidden="true" />
              {t`Інші дії`}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-60 data-[state=closed]:hidden">
            {rare.map((item) => (
              <ActionMenuItem key={item.key} item={item} testId={`row-action-${item.key}`} />
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {held ? (
        <p
          id={`row-action-held-${tx.id}`}
          className="text-xs text-muted-foreground sm:basis-full sm:text-right"
        >
          {held}
        </p>
      ) : null}
    </div>
  )
}

interface RowActionMenuProps extends RowActionButtonsProps {
  /** «Відкрити» (`Enter`): opens the side panel. */
  onOpen: (tx: TransactionDto) => void
  className?: string
  /** Controlled open state, so the row can open it from `Shift+F10` / the context-menu key. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

/**
 * The desktop row's «…» menu (§6.3, P11, A-4): the primary money action first (`A`), the other
 * §1.2 actions, «Відкрити» (`Enter`), receipt, «Редагувати» (`E`), a separator, delete last.
 * There is no inline primary at any width (OP-10 superseded, F0-37).
 */
export function RowActionMenu({
  tx,
  role,
  currentUserId,
  onOpen,
  className,
  open,
  onOpenChange,
  ...h
}: RowActionMenuProps) {
  const { t, i18n } = useLingui()
  const write = useRowWrite(tx.id)
  const items = buildRowActionItems(tx, role, currentUserId, h, (d) => i18n._(d), write)
  const firstPrimary = items.find((i) => i.kind === 'primary')
  const head = items.filter((i) => i.kind === 'primary' || i.kind === 'secondary')
  const tools = items.filter((i) => i.kind === 'tool')
  const destructive = items.filter((i) => i.kind === 'destructive')
  const row = (item: RowActionItem, hint?: string) => (
    <ActionMenuItem key={item.key} item={item} testId={item.testId} hint={hint} />
  )
  return (
    <DropdownMenu
      modal={false}
      // Stryker disable next-line ConditionalExpression: Radix treats `open: undefined` as uncontrolled, the same as no prop
      {...(open !== undefined ? { open } : {})}
      {...(onOpenChange ? { onOpenChange } : {})}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          id={`tx-row-menu-${tx.id}`}
          aria-label={t`Інші дії`}
          data-testid={`tx-row-menu-${tx.id}`}
          className={cn('size-8 pointer-coarse:size-11', className)}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        // Radix names the menu after its trigger («Інші дії»); §7 names the menu itself.
        aria-labelledby={undefined}
        aria-label={t`Дії з транзакцією`}
        data-opened-by={`tx-row-menu-${tx.id}`}
        // No leaving animation: the pointer over a menu that leaves would take the focus back to it.
        className="min-w-60 data-[state=closed]:hidden"
        onClick={(e) => e.stopPropagation()}
        // An action may have given the focus to the form beside the list: it stays there.
        onCloseAutoFocus={(e) => {
          // Stryker disable next-line OptionalChaining: a page always has an active element here.
          if (document.activeElement?.closest('[data-docked]')) e.preventDefault()
        }}
      >
        {head.map((item) => row(item, item === firstPrimary ? 'A' : undefined))}
        <DropdownMenuItem data-testid={`tx-row-open-${tx.id}`} onSelect={() => onOpen(tx)}>
          <Eye aria-hidden="true" />
          <span data-testid="row-menu-label">{t`Відкрити`}</span>
          <DropdownMenuShortcut>Enter</DropdownMenuShortcut>
        </DropdownMenuItem>
        {tools.map((item) => row(item, item.key === 'edit' ? 'E' : undefined))}
        {destructive.length > 0 ? <DropdownMenuSeparator /> : null}
        {destructive.map((item) => row(item))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
