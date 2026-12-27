import { useRef, type KeyboardEvent } from 'react'
import { useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { TransactionDetailPane } from './dialogs/TransactionDetailDialog'
import type { RowActionHandlers } from './RowActionButtons'

/** OP-20 / P4: the panel docks, non-modal, only from 1440; at 1024–1439 it is a modal overlay. */
export const DOCK_QUERY = '(min-width: 1440px)'

const focusIfNothingIs = (panel: HTMLElement | null) => {
  if (document.activeElement === document.body) panel?.focus()
}

export interface DeskDetailPanelProps {
  tx: TransactionDto | null
  /** ≥ 1440: a 480 px column beside the table; else a 420 px overlay from the right. */
  docked: boolean
  onClose: () => void
  /** The row's gated actions, in the header and the pinned footer (§3.3 «same field set and actions»). */
  actions?: RowActionHandlers
}

/**
 * The desktop side panel (§3.3). Docked: the table keeps focus and ↑ / ↓ retarget the panel
 * (the caller wires that); `Esc` inside the panel closes it. Overlay: scrim, focus trap, `Esc` or
 * the scrim closes it and Radix returns focus to the row that opened it.
 */
export function DeskDetailPanel({ tx, docked, onClose, actions }: DeskDetailPanelProps) {
  const { t } = useLingui()
  // Stryker disable next-line BooleanLiteral: every opening of the overlay sets it again.
  const closedHere = useRef(false)
  if (!tx) return null
  const close = () => {
    closedHere.current = true
    onClose()
  }

  const pane = (
    <TransactionDetailPane key={tx.id} tx={tx} onClose={close} {...(actions ? { actions } : {})} />
  )

  if (docked) {
    const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
      // Portalled children (the receipt sheet, menus) bubble here through React; only keys
      // pressed inside the panel's own DOM close it.
      if (e.key !== 'Escape' || !e.currentTarget.contains(e.target as Node)) return
      e.preventDefault()
      onClose()
    }
    return (
      <aside
        // Opened by an address nothing on the page has the focus: the panel takes it, so Esc works.
        ref={focusIfNothingIs}
        tabIndex={-1}
        aria-labelledby="transaction-detail-pane-title"
        data-testid="finance-detail-docked"
        className="w-[480px] shrink-0 overflow-y-auto outline-none border-l border-border bg-background [scrollbar-gutter:stable]"
        onKeyDown={onKeyDown}
      >
        {pane}
      </aside>
    )
  }

  return (
    <Sheet open onOpenChange={(open) => !open && close()}>
      <SheetContent
        side="right"
        showCloseButton={false}
        data-testid="finance-detail-overlay"
        // The caller refocuses the row on close: the row that opened it can re-render with a new
        // tab stop, and Radix's own return target then lands on <body>.
        data-close-autofocus="caller"
        // The panel stays mounted between two details: an earlier close by hand says nothing of this one.
        onOpenAutoFocus={() => {
          closedHere.current = false
        }}
        // A detail that an action closed under the dialog it opened is not refocused by the caller:
        // there the shared focus return hands the row over to that dialog.
        onCloseAutoFocus={(e) => {
          if (closedHere.current) e.preventDefault()
        }}
        className="w-[420px] gap-0 overflow-y-auto bg-background p-0 [scrollbar-gutter:stable] sm:max-w-[420px]"
        // §3.3 detail-1024: the scrim dims the table, it does not blur it.
        overlayClassName="backdrop-blur-none"
      >
        <SheetTitle className="sr-only">{t`Деталі транзакції`}</SheetTitle>
        <SheetDescription className="sr-only">
          {t`Повна інформація про фінансову транзакцію, статус і прикріплений чек.`}
        </SheetDescription>
        {pane}
      </SheetContent>
    </Sheet>
  )
}
