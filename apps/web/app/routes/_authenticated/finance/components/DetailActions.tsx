import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { BadgeCheck, MoreHorizontal } from 'lucide-react'
import type { TransactionDto } from '@crm/shared'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { getRowActions } from '../row-actions'
import { HELD_PENDING, HELD_UNKNOWN, useRowWritesSnapshot } from '../row-writes'
import { useViewer } from './dialogs/edit/use-viewer'
import {
  ActionMenuItem,
  buildRowActionItems,
  type RowActionHandlers,
  type RowActionItem,
} from './RowActionButtons'

/** The gated actions of the row, by the place each has in its detail (detail-375, detail-1440). */
export interface DetailActionItems {
  /** Money first, then «Додати частину зарплати»: the footer. */
  footer: RowActionItem[]
  /** Its own section in the body. */
  receipt: RowActionItem | undefined
  /** In the header. */
  edit: RowActionItem | undefined
  /** The rare «Змінити менеджера», then the destructive one: only behind «…». */
  menu: RowActionItem[]
  /** Why the actions wait: a write on the row runs or its outcome is unknown (§9.2). */
  held: string | undefined
}

/**
 * `row` is null when nothing may be done: no record yet, or one of the ADMIN period. The manual
 * confirmation of a payout has its way in here and not in the menus of a row.
 */
export function useDetailActions(
  row: TransactionDto | null,
  handlers: RowActionHandlers | undefined,
  onManualConfirm?: ((payoutRequestId: string) => void) | undefined,
): DetailActionItems {
  const { i18n } = useLingui()
  const viewer = useViewer()
  const writes = useRowWritesSnapshot()
  const items =
    row && handlers
      ? buildRowActionItems(
          row,
          // Stryker disable next-line StringLiteral: equivalent, no role has either name.
          viewer.role ?? '',
          viewer.id,
          handlers,
          (d) => i18n._(d),
          writes.get(row.id),
        )
      : // Stryker disable next-line ArrayDeclaration: equivalent, a string has neither a kind nor a key, so no place takes it.
        []
  const requestId = row?.payoutRequestId
  if (
    requestId &&
    onManualConfirm &&
    getRowActions(row, viewer.role ?? '', viewer.id).manualConfirm
  ) {
    const write = writes.get(row.id)
    const held = write && (write.phase === 'unknown' ? HELD_UNKNOWN : HELD_PENDING)
    items.push({
      key: 'manual-confirm',
      label: i18n._(msg`Підтвердити вручну`),
      run: () => onManualConfirm(requestId),
      kind: 'secondary',
      icon: BadgeCheck,
      testId: 'detail-manual-confirm-payout',
      ...(held && { run: () => undefined, disabledReason: i18n._(held) }),
    })
  }
  return {
    footer: items.filter((i) => i.kind === 'primary' || i.kind === 'secondary'),
    receipt: items.find((i) => i.key === 'receipt'),
    edit: items.find((i) => i.key === 'edit'),
    menu: items.filter((i) => i.key === 'attribution' || i.kind === 'destructive'),
    held: items.find((i) => i.disabledReason)?.disabledReason,
  }
}

const HELD_ID = 'detail-actions-held'

/** A held action keeps its place and its focus; the reason stands in the footer. */
export const heldProps = (item: RowActionItem) =>
  item.disabledReason ? { 'aria-disabled': true, 'aria-describedby': HELD_ID } : {}

export function DetailHeaderActions({
  items,
  dense,
}: {
  items: DetailActionItems
  /** The desktop panel: 32 px under a fine pointer, and the key beside the word. */
  dense: boolean
}) {
  const { t } = useLingui()
  const { edit, menu } = items
  return (
    <>
      {edit ? (
        <Button
          type="button"
          variant="ghost"
          data-testid="row-action-edit"
          onClick={edit.run}
          {...heldProps(edit)}
          {...(dense ? { 'aria-keyshortcuts': 'E' } : {})}
          className={cn(
            // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
            'px-2 font-medium aria-disabled:opacity-50',
            // Stryker disable next-line StringLiteral,ConditionalExpression: layout-only classes; jsdom computes no layout, finance-detail.spec.ts measures them
            dense
              ? // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
                'h-8 gap-2 text-sm pointer-coarse:h-11'
              : // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
                'h-11 text-[17px] text-primary hover:text-primary',
          )}
        >
          {edit.label}
          {dense ? <DetailKey>E</DetailKey> : null}
        </Button>
      ) : null}
      {menu.length > 0 ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t`Інші дії`}
              data-testid="row-action-more"
              // Stryker disable next-line StringLiteral,ConditionalExpression: layout-only classes; jsdom computes no layout, finance-detail.spec.ts measures them
              className={dense ? 'size-8 pointer-coarse:size-11' : 'size-11 [&_svg]:size-5'}
            >
              <MoreHorizontal aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            // No leaving animation: the pointer over a menu that leaves would take the focus back to it.
            className="min-w-60 data-[state=closed]:hidden"
          >
            {menu.map((item, i) => (
              <ActionMenuItem
                key={item.key}
                item={item}
                testId={`row-action-${item.key}`}
                hasLineAfter={i < menu.length - 1}
              />
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </>
  )
}

/** The key that does the same, beside a control of the desktop panel; no touch device has it. */
export function DetailKey({ children }: { children: string }) {
  return (
    <kbd
      aria-hidden="true"
      data-testid="detail-key"
      className="rounded border border-border bg-muted/40 px-1.5 font-sans text-[11px] leading-5 text-muted-foreground pointer-coarse:hidden"
    >
      {children}
    </kbd>
  )
}

export function DetailFooterActions({ items }: { items: DetailActionItems }) {
  return (
    <div data-testid="row-action-buttons" className="flex flex-col gap-2.5">
      {items.held ? (
        <p id={HELD_ID} className="text-center text-[13px] text-muted-foreground">
          {items.held}
        </p>
      ) : null}
      {items.footer.map((item) => (
        <Button
          key={item.key}
          type="button"
          // Stryker disable next-line StringLiteral: cva maps an empty variant to its default variant, 'default', so the two render the same
          variant={item.kind === 'primary' ? 'default' : 'secondary'}
          className="h-11 w-full text-base font-semibold aria-disabled:opacity-50"
          data-testid={`row-action-${item.key}`}
          onClick={item.run}
          {...heldProps(item)}
        >
          {item.label}
        </Button>
      ))}
    </div>
  )
}
