import { fireEvent, screen } from '@testing-library/react'

export function openKindPicker(): void {
  fireEvent.click(screen.getByTestId('create-transaction-kind-trigger'))
}

/** Opens the kind picker of the create sheet and picks one kind, e.g. `expense`. */
export function pickKind(kind: string): void {
  openKindPicker()
  fireEvent.click(screen.getByTestId(`create-transaction-type-${kind}`))
}

/** «Скасувати», then «Вийти» when the form asks about the input it would lose. */
export function cancelForm(): void {
  fireEvent.click(screen.getByTestId('create-transaction-cancel'))
  const leave = screen.queryByTestId('create-transaction-dirty-close-act')
  if (leave) fireEvent.click(leave)
}

/** The same where a role may have one kind only, and so no picker. */
export function pickKindIfOffered(kind: string): void {
  if (screen.queryByTestId('create-transaction-kind-trigger')) pickKind(kind)
}
