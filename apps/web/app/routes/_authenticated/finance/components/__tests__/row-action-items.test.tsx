/**
 * The row-action builder and the menu of the row, isolated from the §1.2 gates: `getRowActions` is
 * stubbed so each case opens exactly the gates it needs.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { TransactionDto } from '@crm/shared'
import type { MessageDescriptor } from '@lingui/core'
import { i18n } from '@/lib/i18n'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { resetRowWrites, trackRowWrite } from '../../row-writes'

const gates = vi.hoisted(() => ({ open: new Set<string>() }))
vi.mock('../../row-actions', () => ({
  getRowActions: () => new Proxy({}, { get: (_t, key) => gates.open.has(String(key)) }),
}))

import { RowActionMenu, buildRowActionItems, type RowActionHandlers } from '../RowActionButtons'

const ALL = [
  'restore',
  'validate',
  'initiatePayout',
  'payPayout',
  'confirmPayout',
  'editRejected',
  'paySalary',
  'settle',
  'addSalaryPart',
  'attachReceipt',
  'attribution',
  'adminEdit',
  'delete',
]

function tx(over: Partial<TransactionDto> = {}): TransactionDto {
  return {
    id: 'tx-1',
    type: 'EXPENSE',
    status: 'PAID',
    amount: '10',
    currency: 'USD',
    payoutRequestId: 'pr-9',
    deletedAt: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    ...over,
  } as TransactionDto
}

function handlers(): Required<RowActionHandlers> {
  return {
    onValidate: vi.fn(),
    onInitiatePayout: vi.fn(),
    onOpenPayoutDetail: vi.fn(),
    onConfirmPayout: vi.fn(),
    onEdit: vi.fn(),
    onPaySalary: vi.fn(),
    onAddSalaryPart: vi.fn(),
    onSettleSeniorPayout: vi.fn(),
    onAdminEdit: vi.fn(),
    onDelete: vi.fn(),
    onRestore: vi.fn(),
    onAttachReceipt: vi.fn(),
    onEditManagerAttribution: vi.fn(),
  }
}

const tr = (d: MessageDescriptor) => i18n._(d)
const open = (...keys: string[]) => {
  gates.open = new Set(keys)
}
const hold = (phase: 'pending' | 'unknown') =>
  trackRowWrite(tx(), () =>
    phase === 'pending'
      ? new Promise<never>(() => undefined)
      : Promise.reject(Object.assign(new Error('x'), { response: { status: 504 } })),
  ).catch(() => undefined)

beforeAll(async () => {
  await loadCatalog('uk')
})
afterEach(() => {
  resetRowWrites()
  gates.open = new Set()
})

describe('buildRowActionItems', () => {
  it('every gate yields its item, in the P11 order, with its key, test id and handler', () => {
    open(...ALL)
    const h = handlers()
    const t = tx()
    const items = buildRowActionItems(t, 'ADMIN', 'me', h, tr)
    expect(items.map((i) => [i.key, i.testId, i.kind])).toEqual([
      ['restore', 'tx-row-restore-tx-1', 'primary'],
      ['validate', 'tx-row-validate-tx-1', 'primary'],
      ['initiate', 'tx-row-initiate-payout-tx-1', 'primary'],
      ['pay', 'row-pay-payout-tx-1', 'primary'],
      ['confirm', 'confirm-payout-button-tx-1', 'primary'],
      ['fix', 'tx-row-edit-tx-1', 'primary'],
      ['salary', 'tx-row-pay-salary-tx-1', 'primary'],
      ['settle', 'tx-row-settle-senior-payout-tx-1', 'primary'],
      ['part', 'tx-row-add-salary-part-tx-1', 'secondary'],
      ['receipt', 'tx-row-attach-receipt-tx-1', 'tool'],
      ['attribution', 'tx-row-manager-attribution-tx-1', 'tool'],
      ['edit', 'tx-row-admin-edit-tx-1', 'tool'],
      ['delete', 'tx-row-delete-tx-1', 'destructive'],
    ])
    expect(items.map((i) => i.label)).toEqual([
      'Відновити',
      'Валідувати',
      'Сплатити компанії',
      'Оплатити',
      'Підтвердити оплату',
      'Виправити',
      'Розрахуватися',
      'Розрахуватися',
      'Додати частину зарплати',
      'Прикріпити чек',
      'Змінити менеджера',
      'Редагувати',
      'Видалити',
    ])
    for (const i of items) i.run()
    expect(h.onRestore).toHaveBeenCalledWith(t)
    expect(h.onValidate).toHaveBeenCalledWith(t)
    expect(h.onInitiatePayout).toHaveBeenCalledWith('tx-1')
    expect(h.onOpenPayoutDetail).toHaveBeenCalledWith('pr-9')
    expect(h.onConfirmPayout).toHaveBeenCalledWith(t)
    expect(h.onEdit).toHaveBeenCalledWith(t)
    expect(h.onPaySalary).toHaveBeenCalledWith(t)
    expect(h.onSettleSeniorPayout).toHaveBeenCalledWith(t)
    expect(h.onAddSalaryPart).toHaveBeenCalledWith(t)
    expect(h.onAttachReceipt).toHaveBeenCalledWith(t)
    expect(h.onEditManagerAttribution).toHaveBeenCalledWith(t)
    expect(h.onAdminEdit).toHaveBeenCalledWith(t)
    expect(h.onDelete).toHaveBeenCalledWith(t)
  })

  it('an item whose handler is unwired after the build does nothing when run', () => {
    open(...ALL)
    const h: RowActionHandlers = handlers()
    const items = buildRowActionItems(tx(), 'ADMIN', 'me', h, tr)
    for (const k of Object.keys(h)) delete h[k as keyof RowActionHandlers]
    for (const i of items) expect(() => i.run()).not.toThrow()
  })

  it('a row with a receipt offers to replace it', () => {
    open('attachReceipt')
    const items = buildRowActionItems(
      tx({ receiptExternalUrl: 'https://x' }),
      'ADMIN',
      'me',
      handlers(),
      tr,
    )
    expect(items.map((i) => i.label)).toEqual(['Замінити чек'])
  })

  it('«Оплатити» needs the payout request as well as the gate', () => {
    open('payPayout')
    expect(
      buildRowActionItems(tx({ payoutRequestId: null }), 'ADMIN', 'me', handlers(), tr),
    ).toEqual([])
    open()
    expect(buildRowActionItems(tx(), 'ADMIN', 'me', handlers(), tr)).toEqual([])
  })

  it('a pending write holds every action of the row with «Зберігається»', async () => {
    void hold('pending')
    open('delete', 'addSalaryPart')
    const h = handlers()
    const items = buildRowActionItems(tx(), 'ADMIN', 'me', h, tr)
    expect(items.map((i) => [i.key, i.disabledReason])).toEqual([
      ['part', 'Зберігається'],
      ['delete', 'Зберігається'],
    ])
    for (const item of items) item.run()
    expect(h.onDelete).not.toHaveBeenCalled()
    expect(h.onAddSalaryPart).not.toHaveBeenCalled()
  })

  it('an unknown write holds with its own reason', async () => {
    await hold('unknown')
    open('delete')
    const items = buildRowActionItems(tx(), 'ADMIN', 'me', handlers(), tr)
    expect(items[0]!.disabledReason).toBe('Недоступно: результат попередньої дії ще невідомий')
  })
})

async function openMenu(h: RowActionHandlers = handlers(), onKeyDown = vi.fn()) {
  const user = userEvent.setup()
  render(
    <I18nTestProvider>
      <div onKeyDown={onKeyDown}>
        <RowActionMenu tx={tx()} role="ADMIN" currentUserId="me" onOpen={vi.fn()} {...h} />
      </div>
    </I18nTestProvider>,
  )
  const trigger = screen.getByRole('button', { name: 'Інші дії' })
  await user.click(trigger)
  return { user, trigger }
}

const hint = (testId: string) =>
  within(screen.getByTestId(testId)).queryByText(/^(A|E|Enter)$/)?.textContent ?? null

describe('RowActionMenu details', () => {
  it('only the first primary carries «A»; only «Редагувати» carries «E»', async () => {
    open('validate', 'confirmPayout', 'addSalaryPart', 'attachReceipt', 'adminEdit')
    await openMenu()
    expect(hint('tx-row-validate-tx-1')).toBe('A')
    expect(hint('confirm-payout-button-tx-1')).toBeNull()
    expect(hint('tx-row-add-salary-part-tx-1')).toBeNull()
    expect(hint('tx-row-attach-receipt-tx-1')).toBeNull()
    expect(hint('tx-row-admin-edit-tx-1')).toBe('E')
    expect(hint('tx-row-open-tx-1')).toBe('Enter')
  })

  it('a secondary item alone gets no «A»', async () => {
    open('addSalaryPart')
    await openMenu()
    expect(hint('tx-row-add-salary-part-tx-1')).toBeNull()
  })

  it('no delete: no separator; delete: one, and the item reads red', async () => {
    open('attachReceipt')
    await openMenu()
    expect(screen.queryAllByRole('separator')).toHaveLength(0)
    expect(screen.getByTestId('tx-row-attach-receipt-tx-1')).not.toHaveClass('text-destructive')
  })

  it('the delete item reads red', async () => {
    open('delete')
    await openMenu()
    expect(screen.getAllByRole('separator')).toHaveLength(1)
    expect(screen.getByTestId('tx-row-delete-tx-1')).toHaveClass('text-destructive')
  })

  it('a held item is marked disabled and dimmed, with its reason; «Відкрити» is not', async () => {
    void hold('pending')
    open('addSalaryPart', 'delete')
    await openMenu()
    const del = screen.getByTestId('tx-row-delete-tx-1')
    expect(del).toHaveAttribute('aria-disabled', 'true')
    expect(del).toHaveClass('opacity-60')
    expect(within(del).getByText('Зберігається')).toBeInTheDocument()
    const card = screen.getByRole('menuitem', { name: /^Відкрити/ })
    expect(card).not.toHaveAttribute('aria-disabled')
    expect(card).not.toHaveClass('opacity-60')
  })

  it('the trigger keeps its 32 px / 44 px coarse-pointer target and swallows its keys', async () => {
    const onKeyDown = vi.fn()
    const { trigger } = await openMenu(handlers(), onKeyDown)
    expect(trigger).toHaveClass('size-8', 'pointer-coarse:size-11')
    fireEvent.keyDown(trigger, { key: 'x' })
    expect(onKeyDown).not.toHaveBeenCalled()
  })
})
