/** Phone / tablet detail actions: every §1.2 gate reaches its handler, nothing else renders. */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { RowActionButtons, type RowActionHandlers } from '../RowActionButtons'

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
  }
}

function renderButtons(t: TransactionDto, role: string, h: RowActionHandlers) {
  return render(
    <I18nTestProvider>
      <RowActionButtons tx={t} role={role} currentUserId={ME} {...h} />
    </I18nTestProvider>,
  )
}

const names = () => screen.queryAllByRole('button').map((b) => b.textContent?.trim())

describe('RowActionButtons', () => {
  it('ADMIN on a pending senior income: validate, attach, edit, delete (P11 order)', () => {
    const h = handlers()
    const t = tx({ type: 'SENIOR_INCOME', status: 'PENDING' })
    renderButtons(t, 'ADMIN', h)
    expect(names()).toEqual(['Валідувати', 'Прикріпити чек', 'Редагувати', 'Видалити'])
    fireEvent.click(screen.getByRole('button', { name: 'Валідувати' }))
    expect(h.onValidate).toHaveBeenCalledWith(t)
    fireEvent.click(screen.getByRole('button', { name: 'Видалити' }))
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
      'Видалити',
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
})
