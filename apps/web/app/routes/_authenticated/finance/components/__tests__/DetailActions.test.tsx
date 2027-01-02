/** The actions of the detail: every §1.2 gate reaches its handler from its own place, nothing else renders. */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { resetRowWrites, trackRowWrite } from '../../row-writes'
import { DetailFooterActions, DetailHeaderActions, useDetailActions } from '../DetailActions'
import type { RowActionHandlers } from '../RowActionButtons'

const viewer = vi.hoisted(() => ({ id: 'me', role: 'ADMIN' }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: viewer }) }))

beforeEach(() => resetRowWrites())

beforeAll(async () => {
  await loadCatalog('uk')
})

const ME = 'me'

function tx(over: Partial<TransactionDto>): TransactionDto {
  return {
    id: 'tx-1',
    type: 'EXPENSE',
    status: 'PAID',
    amount: '10',
    currency: 'USD',
    senderId: null,
    receiverId: null,
    payoutRequestId: null,
    deletedAt: null,
    createdBy: 'other',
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

/** Footer, receipt section, header: the three places, in the reading order of a phone. */
function Places({ row, h }: { row: TransactionDto; h: RowActionHandlers }) {
  const items = useDetailActions(row, h)
  return (
    <>
      <DetailFooterActions items={items} />
      {items.receipt ? <button onClick={items.receipt.run}>{items.receipt.label}</button> : null}
      <DetailHeaderActions items={items} dense={false} />
    </>
  )
}

function renderButtons(t: TransactionDto, role: string, h: RowActionHandlers) {
  viewer.role = role
  return render(
    <I18nTestProvider>
      <Places row={t} h={h} />
    </I18nTestProvider>,
  )
}

const names = () =>
  screen.queryAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim())
const openMenu = () => userEvent.click(screen.getByRole('button', { name: 'Інші дії' }))

describe('the actions of the detail', () => {
  it('ADMIN on a pending senior income: validate, attach, edit, delete (P11 order)', async () => {
    const h = handlers()
    const t = tx({ type: 'SENIOR_INCOME', status: 'PENDING' })
    renderButtons(t, 'ADMIN', h)
    expect(names()).toEqual(['Валідувати', 'Прикріпити чек', 'Редагувати', 'Інші дії'])
    fireEvent.click(screen.getByRole('button', { name: 'Валідувати' }))
    expect(h.onValidate).toHaveBeenCalledWith(t)
    await openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Видалити' }))
    expect(h.onDelete).toHaveBeenCalledWith(t)
  })

  it('ADMIN on a deleted row: restore only', () => {
    const h = handlers()
    const t = tx({ deletedAt: '2026-11-01T00:00:00.000Z' })
    renderButtons(t, 'ADMIN', h)
    expect(names()).toEqual(['Відновити'])
    fireEvent.click(screen.getByRole('button', { name: 'Відновити' }))
    expect(h.onRestore).toHaveBeenCalledWith(t)
  })

  it('ADMIN on a pending salary: settle, add a part, attach, edit, delete', () => {
    const h = handlers()
    const t = tx({ type: 'SALARY', status: 'PENDING' })
    renderButtons(t, 'ADMIN', h)
    expect(names()).toEqual([
      'Розрахуватися',
      'Додати частину зарплати',
      'Прикріпити чек',
      'Редагувати',
      'Інші дії',
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Розрахуватися' }))
    expect(h.onPaySalary).toHaveBeenCalledWith(t)
    fireEvent.click(screen.getByRole('button', { name: 'Додати частину зарплати' }))
    expect(h.onAddSalaryPart).toHaveBeenCalledWith(t)
  })

  it('ADMIN on a senior IOU: settle reaches the settlement handler', () => {
    const h = handlers()
    const t = tx({ type: 'SENIOR_PENDING_PAYOUT', status: 'PENDING_PAYMENT' })
    renderButtons(t, 'ADMIN', h)
    fireEvent.click(screen.getByRole('button', { name: 'Розрахуватися' }))
    expect(h.onSettleSeniorPayout).toHaveBeenCalledWith(t)
    expect(h.onPaySalary).not.toHaveBeenCalled()
  })

  it('ADMIN on a pending payout: confirm payment, no edit', () => {
    const h = handlers()
    const t = tx({ type: 'PAYOUT', status: 'PENDING_PAYMENT' })
    renderButtons(t, 'ADMIN', h)
    expect(names()).toEqual(['Підтвердити оплату', 'Прикріпити чек'])
    fireEvent.click(screen.getByRole('button', { name: 'Підтвердити оплату' }))
    expect(h.onConfirmPayout).toHaveBeenCalledWith(t)
  })

  it('SENIOR: own validated income → payout initiation with the id', () => {
    const h = handlers()
    const t = tx({ type: 'SENIOR_INCOME', status: 'VALIDATED', receiverId: ME })
    renderButtons(t, 'SENIOR', h)
    expect(names()).toEqual(['Сплатити компанії'])
    fireEvent.click(screen.getByRole('button', { name: 'Сплатити компанії' }))
    expect(h.onInitiatePayout).toHaveBeenCalledWith('tx-1')
  })

  it('SENIOR: own pending payout → payout detail with the request id', () => {
    const h = handlers()
    const t = tx({
      type: 'PAYOUT',
      status: 'PENDING_PAYMENT',
      payoutRequestId: 'pr-9',
      senderId: ME,
    })
    renderButtons(t, 'SENIOR', h)
    fireEvent.click(screen.getByRole('button', { name: 'Оплатити' }))
    expect(h.onOpenPayoutDetail).toHaveBeenCalledWith('pr-9')
  })

  it('SENIOR: rejected income → fix', () => {
    const h = handlers()
    const t = tx({ type: 'SENIOR_INCOME', status: 'REJECTED', receiverId: ME })
    renderButtons(t, 'SENIOR', h)
    fireEvent.click(screen.getByRole('button', { name: 'Виправити' }))
    expect(h.onEdit).toHaveBeenCalledWith(t)
  })

  it('SENIOR: a rejected income sent by the viewer, received by someone else → no fix', () => {
    const t = tx({ type: 'SENIOR_INCOME', status: 'REJECTED', senderId: ME, receiverId: 'other' })
    renderButtons(t, 'SENIOR', handlers())
    expect(names()).not.toContain('Виправити')
  })

  it('a gate without its handler renders nothing (read-only consumer)', () => {
    const t = tx({ type: 'SENIOR_INCOME', status: 'VALIDATED', receiverId: ME })
    renderButtons(t, 'SENIOR', {})
    expect(names()).toEqual([])
  })

  it('author with a receipt on an unpaid row: replace receipt', () => {
    const h = handlers()
    const t = tx({ createdBy: ME, status: 'PENDING', receiptDocumentId: 'doc' })
    renderButtons(t, 'SENIOR', h)
    expect(names()).toEqual(['Замінити чек'])
    fireEvent.click(screen.getByRole('button', { name: 'Замінити чек' }))
    expect(h.onAttachReceipt).toHaveBeenCalledWith(t)
  })

  it('the money action is filled, the second one is not', () => {
    renderButtons(tx({ type: 'SALARY', status: 'PENDING' }), 'ADMIN', handlers())
    expect(screen.getByTestId('row-action-salary')).toHaveClass('bg-primary')
    expect(screen.getByTestId('row-action-part')).toHaveClass('bg-secondary')
  })

  it('an unknown outcome holds every action of the row with its reason, a new part of a salary too', async () => {
    const t = tx({ type: 'SALARY', status: 'PENDING' })
    await trackRowWrite(t, () =>
      Promise.reject(Object.assign(new Error('x'), { response: { status: 504 } })),
    ).catch(() => undefined)
    const h = handlers()
    renderButtons(t, 'ADMIN', h)
    const reason = 'Недоступно: результат попередньої дії ще невідомий'
    for (const id of ['row-action-salary', 'row-action-edit']) {
      const button = screen.getByTestId(id)
      expect(button).toHaveAttribute('aria-disabled', 'true')
      expect(button).toHaveAccessibleDescription(reason)
      fireEvent.click(button)
    }
    await openMenu()
    expect(screen.getByRole('menuitem')).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('menuitem')).toHaveTextContent(reason)
    fireEvent.click(screen.getByTestId('row-action-part'))
    expect(screen.getByTestId('row-action-part')).toHaveAttribute('aria-disabled', 'true')
    expect(h.onPaySalary).not.toHaveBeenCalled()
    expect(h.onAdminEdit).not.toHaveBeenCalled()
    expect(h.onAddSalaryPart).not.toHaveBeenCalled()
  })
})
