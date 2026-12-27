/** §9.2 row writes on the row: status-slot markers, money action blocked, detail banner. */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import type { TransactionDto } from '@crm/shared'
import type { MessageDescriptor } from '@lingui/core'
import { i18n } from '@/lib/i18n'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { optimisticRowId } from '../../draft-view'
import { getRowWrite, resetRowWrites, trackRowWrite } from '../../row-writes'
import { RowStatusPill } from '../RowStatusPill'
import { swipeTilesFor } from '../TransactionList'
import { buildRowActionItems } from '../RowActionButtons'
import { RowWriteUnknownBanner } from '../RowWriteUnknownBanner'

beforeAll(async () => {
  await loadCatalog('uk')
})

const pendingIncome = {
  id: 'tx-1',
  type: 'SENIOR_INCOME',
  status: 'PENDING',
  amount: '10',
  currency: 'USD',
  senderId: null,
  receiverId: null,
  payoutRequestId: null,
  deletedAt: null,
  createdBy: 'other',
  receiptDocumentId: null,
  receiptExternalUrl: null,
} as unknown as TransactionDto

const unknownFail = () =>
  trackRowWrite(pendingIncome, () =>
    Promise.reject(Object.assign(new Error('x'), { response: { status: 504 } })),
  ).catch(() => undefined)

const wrap = (ui: React.ReactNode) => render(<I18nTestProvider>{ui}</I18nTestProvider>)

beforeEach(() => resetRowWrites())

describe('RowStatusPill with a row write', () => {
  it('shows the status when no write runs', () => {
    wrap(<RowStatusPill tx={pendingIncome} />)
    expect(screen.getByTestId('tx-status-badge-pending')).toBeInTheDocument()
  })

  it.each([
    ['a deleted row', { status: 'PAID', deletedAt: '2026-12-01T00:00:00.000Z' }, 'Видалено'],
    ['a paid row', { status: 'PAID' }, ''],
    ['a create on its way', { id: optimisticRowId('d1') }, 'Зберігаємо'],
  ] as const)('%s says «$2»', (_, over, says) => {
    const { container } = wrap(<RowStatusPill tx={{ ...pendingIncome, ...over }} />)
    expect(container.textContent).toBe(says)
  })

  it('shows «Зберігається» while the write runs', async () => {
    let resolve!: () => void
    const p = trackRowWrite(pendingIncome, () => new Promise<void>((r) => (resolve = r)))
    wrap(<RowStatusPill tx={pendingIncome} />)
    expect(screen.getByTestId('tx-row-write-pending-tx-1')).toHaveTextContent(/^Зберігається$/)
    await act(async () => {
      resolve()
      await p
    })
    expect(screen.queryByTestId('tx-row-write-pending-tx-1')).toBeNull()
    expect(screen.getByTestId('tx-status-badge-pending')).toBeInTheDocument()
  })

  it('shows «Результат невідомий» after an unknown outcome', async () => {
    await unknownFail()
    wrap(<RowStatusPill tx={pendingIncome} />)
    expect(screen.getByTestId('tx-row-write-unknown-tx-1')).toHaveTextContent('Результат невідомий')
    // §7 Live regions: announced as an alert
    expect(screen.getByTestId('tx-row-write-unknown-tx-1')).toHaveAttribute('role', 'alert')
  })
})

describe('money action while the outcome is unknown', () => {
  const tr = (d: MessageDescriptor) => i18n._(d)

  it('the primary item carries the reason and does not run', async () => {
    await unknownFail()
    const onValidate = vi.fn()
    const items = buildRowActionItems(pendingIncome, 'ADMIN', 'me', { onValidate }, tr)
    const primary = items.find((i) => i.kind === 'primary')
    expect(primary?.disabledReason).toBe('Недоступно: результат попередньої дії ще невідомий')
    primary?.run()
    expect(onValidate).not.toHaveBeenCalled()
    // the swipe tile is the same item: it does not run either
    const [tile] = swipeTilesFor(items)
    expect(tile?.disabledReason).toBe('Недоступно: результат попередньої дії ще невідомий')
    tile?.run()
    expect(onValidate).not.toHaveBeenCalled()
  })

  it('SOL4-M-1: every write on the row is held with the same reason (delete, receipt, edit)', async () => {
    await unknownFail()
    const onDelete = vi.fn()
    const onAttachReceipt = vi.fn()
    const onAdminEdit = vi.fn()
    const items = buildRowActionItems(
      pendingIncome,
      'ADMIN',
      'me',
      { onValidate: vi.fn(), onDelete, onAttachReceipt, onAdminEdit },
      tr,
    )
    for (const key of ['delete', 'receipt', 'edit']) {
      const item = items.find((i) => i.key === key)
      expect(item?.disabledReason).toBe('Недоступно: результат попередньої дії ще невідомий')
      item?.run()
    }
    expect(onDelete).not.toHaveBeenCalled()
    expect(onAttachReceipt).not.toHaveBeenCalled()
    expect(onAdminEdit).not.toHaveBeenCalled()
  })

  it('a create on its way has no action at all', () => {
    const onItsWay = { ...pendingIncome, id: 'draft:d1' }
    expect(buildRowActionItems(onItsWay, 'ADMIN', 'me', { onValidate: vi.fn() }, tr)).toEqual([])
  })

  it('adding a salary part is held too: whether a part is still owed is not known (RF-M-4)', async () => {
    const salary = { ...pendingIncome, id: 'sal-1', type: 'SALARY' } as TransactionDto
    await trackRowWrite(salary, () =>
      Promise.reject(Object.assign(new Error('x'), { response: { status: 504 } })),
    ).catch(() => undefined)
    const onAddSalaryPart = vi.fn()
    const items = buildRowActionItems(salary, 'ADMIN', 'me', { onAddSalaryPart }, tr)
    const part = items.find((i) => i.key === 'part')
    expect(part?.disabledReason).toBe('Недоступно: результат попередньої дії ще невідомий')
    part?.run()
    expect(onAddSalaryPart).not.toHaveBeenCalled()
  })

  it('without a write the item runs as before', () => {
    const onValidate = vi.fn()
    const items = buildRowActionItems(pendingIncome, 'ADMIN', 'me', { onValidate }, tr)
    expect(items[0]?.disabledReason).toBeUndefined()
    items[0]?.run()
    expect(onValidate).toHaveBeenCalledOnce()
  })
})

describe('RowWriteUnknownBanner', () => {
  it('renders nothing without an unknown outcome', () => {
    wrap(<RowWriteUnknownBanner txId="tx-1" onRefresh={() => Promise.resolve(true)} />)
    expect(screen.queryByTestId('row-write-unknown-banner')).toBeNull()
  })

  it('«Оновити» refetches, «Зрозуміло» ends the marker', async () => {
    await unknownFail()
    const onRefresh = vi.fn(() => new Promise<boolean>(() => {}))
    wrap(<RowWriteUnknownBanner txId="tx-1" onRefresh={onRefresh} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Невідомо, чи збережено зміни')
    fireEvent.click(screen.getByRole('button', { name: 'Оновити' }))
    expect(onRefresh).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Зрозуміло' }))
    expect(getRowWrite('tx-1')).toBeUndefined()
    expect(screen.queryByTestId('row-write-unknown-banner')).toBeNull()
  })

  const text = () => screen.getByTestId('row-write-unknown-banner-text')
  const again = () => screen.getByRole('button', { name: 'Оновити' })
  /** The banner, and the answer to its check. */
  const open = async () => {
    await unknownFail()
    let answer = (_: boolean) => {}
    const onRefresh = vi.fn(() => new Promise<boolean>((done) => (answer = done)))
    wrap(<RowWriteUnknownBanner txId="tx-1" onRefresh={onRefresh} />)
    return { onRefresh, answer: (isRead: boolean) => act(async () => answer(isRead)) }
  }

  it('one text is seen at a time, in the place of all three; what a check found is read out once', async () => {
    const texts = [/^Оновіть: статус/, /^Поки невідомо/, /^Не вдалося перевірити/].map(
      (name) => () => screen.getByText(name, { selector: 'p' }),
    )
    const seen = () => texts.map((el) => !el().classList.contains('invisible'))
    const spoken = () => texts.map((el) => el().getAttribute('aria-hidden') === 'false')
    const { answer } = await open()
    expect(seen()).toEqual([true, false, false])
    expect(spoken()).toEqual([true, false, false])
    expect(again()).not.toHaveAttribute('aria-disabled')
    vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 11, 20, 14, 32).getTime())
    fireEvent.click(again())
    await answer(true)
    vi.mocked(Date.now).mockRestore()
    expect(text()).toHaveTextContent('Перевірено о 14:32.')
    expect(seen()).toEqual([false, true, false])
    expect(spoken()).toEqual([false, false, false])
    fireEvent.click(again())
    await answer(false)
    expect(seen()).toEqual([false, false, true])
    expect(spoken()).toEqual([false, false, false])
  })

  it('says what to do, and nothing is read out but the title', async () => {
    await open()
    expect(text()).toHaveTextContent(
      'Оновіть: статус покаже, чи зміну збережено. Не повторюйте дію, доки статус не оновиться.',
    )
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it('while it reads the button is busy, keeps its name and the focus, and asks once', async () => {
    const { onRefresh, answer } = await open()
    again().focus()
    fireEvent.click(again())
    fireEvent.click(again())
    expect(onRefresh).toHaveBeenCalledOnce()
    expect(again()).toHaveAttribute('aria-busy', 'true')
    expect(again()).toHaveAttribute('aria-disabled', 'true')
    expect(again()).toBeEnabled()
    expect(again()).toHaveFocus()
    await answer(true)
    expect(again()).not.toHaveAttribute('aria-busy')
    expect(again()).toHaveFocus()
  })

  it('an unchanged row proves nothing: still not known, with the time; the mark stays', async () => {
    const { answer } = await open()
    fireEvent.click(again())
    await answer(true)
    expect(text()).toHaveTextContent(/^Поки невідомо\. Перевірено о \d\d:\d\d\.$/)
    expect(screen.getByRole('status')).toHaveTextContent(/^Поки невідомо\. Перевірено о/)
    expect(getRowWrite('tx-1')?.phase).toBe('unknown')
  })

  it('a read that failed says so and can be repeated', async () => {
    const { onRefresh, answer } = await open()
    fireEvent.click(again())
    await answer(false)
    const failed = 'Не вдалося перевірити. Спробуйте ще раз трохи пізніше.'
    expect(text()).toHaveTextContent(failed)
    expect(screen.getByRole('status')).toHaveTextContent(failed)
    fireEvent.click(again())
    // Emptied first, so the same words are read out again.
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    await answer(true)
    expect(onRefresh).toHaveBeenCalledTimes(2)
    expect(text()).toHaveTextContent('Поки невідомо')
  })
})
