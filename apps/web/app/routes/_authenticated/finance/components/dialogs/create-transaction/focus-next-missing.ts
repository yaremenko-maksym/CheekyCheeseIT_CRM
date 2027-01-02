/** The control of each field the validator names. */
const CONTROL: Record<string, string> = {
  amount: '[inputmode="decimal"]',
  backdateReason: '[data-testid="create-transaction-backdate-reason"]',
  receipt: '[data-receipt-picker], [data-testid="receipt-input-url-field"]',
  project: '[data-testid="create-transaction-project-trigger"]',
  receiver:
    '[data-testid="admin-income-receiver-trigger"], [data-testid="manager-payout-receiver-trigger"], [data-testid="create-transaction-receiver-trigger"]',
  category: '[data-testid="create-transaction-expense-category-input"]',
}

/**
 * Enter on a touch keyboard: the focus moves to the next field down the form that still needs a
 * value. After the last one the keyboard closes.
 */
export function focusNextMissing(
  from: HTMLElement,
  form: HTMLElement | null,
  missing: readonly string[],
): void {
  // Stryker disable next-line ArrayDeclaration: its text selects no element, as no selector does.
  const selectors = missing.flatMap((field) => CONTROL[field] ?? [])
  const next = selectors
    .map((selector) => form?.querySelector<HTMLElement>(selector))
    .filter(
      (control): control is HTMLElement =>
        !!control && !!(from.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING),
    )
    .reduce<HTMLElement | null>(
      (first, control) =>
        first && first.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING
          ? first
          : control,
      null,
    )
  if (next) next.focus()
  else from.blur()
}
