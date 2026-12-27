/** «Копіювати хеш» (§3.8): in the detail and in the desktop table of a JUNIOR. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { TransactionDto } from '@crm/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { CopyHashButton } from '../CopyHashButton'
import { SalaryTable } from '../SalaryTable'

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))

const HASH = `0x${'ab'.repeat(32)}`
const writeText = vi.fn<(text: string) => Promise<void>>()
const button = (name: string) => screen.getByRole('button', { name })
const press = (name = 'Копіювати хеш') => act(async () => void fireEvent.click(button(name)))

beforeEach(async () => {
  await loadCatalog('uk')
  toastError.mockReset()
  writeText.mockReset().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('CopyHashButton', () => {
  it('copies the complete hash and says so for two seconds', async () => {
    vi.useFakeTimers()
    render(<CopyHashButton hash={HASH} />, { wrapper: I18nTestProvider })
    await press()
    expect(writeText.mock.calls).toEqual([[HASH]])
    expect(button('Скопійовано')).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1999))
    expect(button('Скопійовано')).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1))
    expect(button('Копіювати хеш')).toBeInTheDocument()
    expect(toastError).not.toHaveBeenCalled()
  })

  it('a second press starts the two seconds again', async () => {
    vi.useFakeTimers()
    render(<CopyHashButton hash={HASH} />, { wrapper: I18nTestProvider })
    await press()
    act(() => vi.advanceTimersByTime(1500))
    await press('Скопійовано')
    act(() => vi.advanceTimersByTime(1500))
    expect(button('Скопійовано')).toBeInTheDocument()
  })

  it('leaves no timer behind', async () => {
    vi.useFakeTimers()
    const view = render(<CopyHashButton hash={HASH} />, { wrapper: I18nTestProvider })
    await press()
    expect(vi.getTimerCount()).toBe(1)
    view.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a refused clipboard says what to do and never claims a copy', async () => {
    writeText.mockRejectedValue(new Error('denied'))
    render(<CopyHashButton hash={HASH} />, { wrapper: I18nTestProvider })
    await press()
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith('Не вдалося скопіювати. Виділіть хеш вручну.'),
    )
    expect(button('Копіювати хеш')).toBeInTheDocument()
  })
})

describe('the salary table', () => {
  const row = {
    id: 's1',
    type: 'SALARY',
    status: 'PAID',
    amount: '100',
    currency: 'USD',
    salaryMonth: '2026-11',
    projectName: 'Альфа',
    txDate: '2026-11-09T00:00:00.000Z',
    createdAt: '2026-11-09T00:00:00.000Z',
    txHash: HASH,
  } as TransactionDto
  const table = (over: Partial<TransactionDto> = {}, isJunior = true) => {
    const onDetail = vi.fn()
    render(
      <SalaryTable
        rows={[{ ...row, ...over }]}
        loading={false}
        isSkeletonShown={false}
        error={false}
        onRetry={vi.fn()}
        updatedAt={1}
        onDetail={onDetail}
        showProject={isJunior}
        showHash={isJunior}
      />,
      { wrapper: I18nTestProvider },
    )
    return onDetail
  }

  it('copies the hash without opening the row, by press and by key', async () => {
    const onDetail = table()
    await press()
    expect(writeText).toHaveBeenCalledWith(HASH)
    fireEvent.keyDown(button('Скопійовано'), { key: 'Enter' })
    expect(onDetail).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('row', { name: /^Відкрити транзакцію/ }), { key: 'Enter' })
    expect(onDetail).toHaveBeenCalledTimes(1)
  })

  it('a row opens by a press and by a space, and by no other key', () => {
    const onDetail = table()
    const opener = screen.getByRole('row', { name: /^Відкрити транзакцію/ })
    fireEvent.keyDown(opener, { key: 'a' })
    expect(onDetail).not.toHaveBeenCalled()
    fireEvent.click(opener)
    fireEvent.keyDown(opener, { key: ' ' })
    expect(onDetail).toHaveBeenCalledTimes(2)
    expect(onDetail).toHaveBeenLastCalledWith(expect.objectContaining({ id: 's1' }))
  })

  it.each([
    ['Альфа', 'Альфа'],
    [null, 'Без проєкту'],
  ])('the project %s reads «%s»', (projectName, says) => {
    table({ projectName })
    expect(screen.getByRole('cell', { name: says })).toBeInTheDocument()
  })

  it('the row is named by its month, and by its day when it has none', () => {
    table()
    expect(screen.getByRole('row', { name: /^Відкрити транзакцію за/ })).toHaveAccessibleName(
      'Відкрити транзакцію за листопад 2026 р.',
    )
    cleanup()
    table({ salaryMonth: null })
    expect(screen.getByRole('row', { name: /^Відкрити транзакцію за/ })).toHaveAccessibleName(
      'Відкрити транзакцію за 09.11.2026',
    )
  })

  it.each([
    ['JUNIOR', true, ['Сума', 'Проєкт', 'Місяць', 'Дата', 'Статус', 'Хеш транзакції'], 0],
    ['HR', false, ['Місяць', 'Дата', 'Статус', 'Сума'], 3],
  ] as const)('%s: the columns, and the amount is money received', (_role, isJunior, heads, at) => {
    table({}, isJunior)
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual(heads)
    const cells = screen.getAllByRole('cell')
    expect(cells).toHaveLength(heads.length)
    expect(cells[at]).toHaveTextContent(/^\+100,00\sUSD$/)
  })

  it('a row without a hash offers nothing to copy', () => {
    table({ txHash: null })
    expect(screen.queryByTestId('copy-hash')).not.toBeInTheDocument()
  })
})
