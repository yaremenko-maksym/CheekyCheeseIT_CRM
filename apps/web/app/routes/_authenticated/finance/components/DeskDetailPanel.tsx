import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { TransactionDetailPane } from './dialogs/TransactionDetailDialog'

/** OP-20 / P4: the panel docks, non-modal, only from 1440; at 1024–1439 it is a modal overlay. */
export const DOCK_QUERY = '(min-width: 1440px)'

export interface DeskDetailPanelProps {
  tx: TransactionDto | null
  /** ≥ 1440: a 480 px column beside the table; else a 420 px overlay from the right. */
  docked: boolean
  onClose: () => void
  /** The row's gated actions, in the pane's pinned footer (§3.3 «same field set and actions»). */
  actions?: (tx: TransactionDto) => ReactNode
  onAttachReceipt: (tx: TransactionDto) => void
}

/**
 * The desktop side panel (§3.3). Docked: the table keeps focus and ↑ / ↓ retarget the panel
 * (the caller wires that); `Esc` inside the panel closes it. Overlay: scrim, focus trap, `Esc` or
 * the scrim closes it and Radix returns focus to the row that opened it.
 */
export function DeskDetailPanel({
  tx,
  docked,
  onClose,
  actions,
  onAttachReceipt,
}: DeskDetailPanelProps) {
  const { t } = useLingui()
  // Stryker disable next-line BooleanLiteral: every opening of the overlay sets it again.
  const closedHere = useRef(false)
  if (!tx) return null
  const close = () => {
    closedHere.current = true
    onClose()
  }

  const pane = (
    <TransactionDetailPane
      key={tx.id}
      tx={tx}
      onClose={close}
      onAttachReceipt={onAttachReceipt}
      {...(actions ? { actions } : {})}
    />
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
        aria-labelledby="transaction-detail-pane-title"
        data-testid="finance-detail-docked"
        className="w-[480px] shrink-0 overflow-y-auto border-l border-border bg-background"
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
        onOpenAutoFocus={() => {
          closedHere.current = false
        }}
        data-close-autofocus="caller"
        // A detail that an action closed under the dialog it opened is not refocused by the caller:
        // there the shared focus return hands the row over to that dialog.
        onCloseAutoFocus={(e) => {
          if (closedHere.current) e.preventDefault()
        }}
        className="w-[420px] gap-0 overflow-y-auto p-0 sm:max-w-[420px]"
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
