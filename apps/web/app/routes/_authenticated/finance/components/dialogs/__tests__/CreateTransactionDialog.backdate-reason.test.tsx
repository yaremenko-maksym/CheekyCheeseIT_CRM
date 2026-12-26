/**
 * The server refuses an ADMIN's day older than the backdating window without a reason, so the
 * create form must be able to give one. Real react-query + dialog; only the API is mocked.
 */
import { useState } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { kyivToday } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

let role = 'ADMIN'
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<object>()),
  useBlocker: () => ({ status: 'idle' }),
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'viewer-1', role, displayName: 'Tester' } }),
}))

const USERS = [
  { id: 'viewer-1', displayName: 'Admin One', role: 'ADMIN' },
  { id: 'junior-1', displayName: 'Junior One', role: 'JUNIOR' },
]
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi
      .fn()
      .mockImplementation((url: string) =>
        Promise.resolve({ data: url.startsWith('/users') ? USERS : [] }),
      ),
  },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/telemetry', () => ({ trackFeatureClick: vi.fn() }))

const createSalary = vi.fn().mockResolvedValue({ id: 'tx-1' })
vi.mock('../../../api', () => ({
  financeApi: {
    createSalary: (...a: unknown[]) => createSalary(...a),
    getSalaryParts: vi.fn().mockResolvedValue({ parts: [] }),
    getCashParties: vi.fn().mockResolvedValue([]),
  },
}))

vi.mock('@/components/ui/date-picker', () => ({
  DatePickerField: ({ value, onChange }: { value: string; onChange: (day: string) => void }) => (
    <input data-testid="tx-date" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}))

import { CreateTransactionDialog } from '../CreateTransactionDialog'
import { openDraft, resetCreateDrafts } from '../../../create-drafts'
import { http } from '../../../__tests__/draft-fixtures'
import { setSessionCheck } from '@/lib/session-check'
import { cancelForm, pickKind } from './pick-kind'

const daysAgo = (days: number) =>
  new Date(Date.parse(kyivToday()) - days * 86_400_000).toISOString().slice(0, 10)
const pickDay = (day: string) =>
  fireEvent.change(screen.getByTestId('tx-date'), { target: { value: day } })
const reasonField = () => screen.queryByLabelText('Причина давньої дати')

beforeEach(async () => {
  await loadCatalog('uk')
  role = 'ADMIN'
  localStorage.clear()
  resetCreateDrafts()
  createSalary.mockClear()
  setSessionCheck({
    confirmUserId: () => Promise.resolve('viewer-1'),
    knownUserId: () => 'viewer-1',
  })
})

/** The page keeps the sheet: it closes it, and opens it again. */
function Page() {
  const [isOpen, setIsOpen] = useState(true)
  return (
    <>
      <button onClick={() => setIsOpen(true)}>Нова транзакція</button>
      <CreateTransactionDialog open={isOpen} onClose={() => setIsOpen(false)} />
    </>
  )
}

function open() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <Page />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

async function openSalary() {
  open()
  await screen.findByTestId('create-transaction-kind-trigger')
  pickKind('salary')
  fireEvent.click(screen.getByTestId('create-transaction-receiver-trigger'))
  fireEvent.click(await screen.findByRole('option', { name: /Junior One/ }))
  fireEvent.change(screen.getByTestId('amount-currency-amount-input'), { target: { value: '500' } })
}

describe('CreateTransactionDialog: a day older than the backdating window', () => {
  it('asks an ADMIN for the reason, saves only with one and sends it', async () => {
    await openSalary()
    pickDay(daysAgo(40))
    const field = reasonField()!
    expect(field).toHaveAttribute('placeholder', expect.stringContaining('31'))
    expect(field).not.toHaveAttribute('aria-invalid')
    // The closed select gives its trigger the focus back in a later task.
    await waitFor(() =>
      expect(screen.getByTestId('create-transaction-receiver-trigger')).toHaveFocus(),
    )
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(await screen.findByText('Вкажіть, чому дата така давня')).toBeInTheDocument()
    expect(field).toBeInvalid()
    expect(field).toHaveFocus()
    expect(field).toHaveAccessibleDescription('Вкажіть, чому дата така давня')
    // The form has an alert of its own beside the submit; this one is the field's.
    expect(
      screen.getByText('Вкажіть, чому дата така давня', { selector: '[role="alert"]' }),
    ).toHaveTextContent('Вкажіть, чому дата така давня')
    expect(createSalary).not.toHaveBeenCalled()

    fireEvent.change(reasonField()!, { target: { value: ' late invoice ' } })
    expect(screen.queryByText('Вкажіть, чому дата така давня')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(createSalary).toHaveBeenCalledTimes(1))
    expect(createSalary.mock.lastCall![0]).toMatchObject({
      txDate: daysAgo(40),
      backdateReason: 'late invoice',
    })
  })

  it('takes spaces alone as no reason', async () => {
    await openSalary()
    pickDay(daysAgo(40))
    fireEvent.change(reasonField()!, { target: { value: '   ' } })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(await screen.findByText('Вкажіть, чому дата така давня')).toBeInTheDocument()
    expect(createSalary).not.toHaveBeenCalled()
  })

  it('cancel clears a typed reason', async () => {
    await openSalary()
    pickDay(daysAgo(40))
    fireEvent.change(reasonField()!, { target: { value: 'late invoice' } })
    cancelForm()
    expect(reasonField()).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('Нова транзакція'))
    pickDay(daysAgo(40))
    expect(reasonField()).toHaveValue('')
  })

  it('asks from the first day outside the window and drops the reason on a recent day', async () => {
    await openSalary()
    pickDay(daysAgo(31))
    expect(reasonField()).not.toBeInTheDocument()
    pickDay(daysAgo(32))
    fireEvent.change(reasonField()!, { target: { value: 'late invoice' } })
    pickDay(daysAgo(3))
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(createSalary).toHaveBeenCalledTimes(1))
    expect(createSalary.mock.lastCall![0]).not.toHaveProperty('backdateReason')
  })

  it('forgets the missing reason when the day changes', async () => {
    await openSalary()
    pickDay(daysAgo(40))
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(await screen.findByTestId('create-transaction-field-error-summary')).toBeInTheDocument()
    pickDay(daysAgo(0))
    expect(screen.queryByTestId('create-transaction-field-error-summary')).not.toBeInTheDocument()
    pickDay(daysAgo(40))
    expect(reasonField()).not.toHaveAttribute('aria-invalid')
  })

  it('a refused create opens again with its reason and sends it under the same key', async () => {
    createSalary.mockRejectedValueOnce(http(400))
    await openSalary()
    pickDay(daysAgo(40))
    fireEvent.change(reasonField()!, { target: { value: 'late invoice' } })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(createSalary).toHaveBeenCalledTimes(1))
    const sent = JSON.parse(localStorage.getItem('crm:new-transaction-sent:viewer-1')!) as object
    act(() => openDraft(Object.keys(sent)[0]!))
    expect(await screen.findByTestId('create-transaction-submit-error')).toBeInTheDocument()
    expect(reasonField()).toHaveValue('late invoice')
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(createSalary).toHaveBeenCalledTimes(2))
    expect(createSalary.mock.calls[1]![0]).toEqual(createSalary.mock.calls[0]![0])
  })

  it('moves the focus to the empty reason on every submit, not only the first', async () => {
    await openSalary()
    pickDay(daysAgo(40))
    // The closed select gives its trigger the focus back in a later task.
    await waitFor(() =>
      expect(screen.getByTestId('create-transaction-receiver-trigger')).toHaveFocus(),
    )
    const submit = screen.getByTestId('create-transaction-submit')
    for (let press = 0; press < 2; press++) {
      submit.focus()
      fireEvent.click(submit)
      await waitFor(() => expect(reasonField()).toHaveFocus())
    }
    expect(createSalary).not.toHaveBeenCalled()
  })

  it('the refusal of the old day is shown when the create is opened, and leaves when the day changes', async () => {
    createSalary.mockRejectedValueOnce(http(400))
    await openSalary()
    pickDay(daysAgo(40))
    fireEvent.change(reasonField()!, { target: { value: 'late invoice' } })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(createSalary).toHaveBeenCalledTimes(1))
    const sent = JSON.parse(localStorage.getItem('crm:new-transaction-sent:viewer-1')!) as object
    act(() => openDraft(Object.keys(sent)[0]!))
    expect(await screen.findByTestId('create-transaction-submit-error')).toBeInTheDocument()
    pickDay(daysAgo(3))
    expect(screen.queryByTestId('create-transaction-submit-error')).not.toBeInTheDocument()
  })

  it('never asks a MANAGER: the server refuses that day from them in any case', () => {
    role = 'MANAGER'
    open()
    pickDay(daysAgo(40))
    expect(reasonField()).not.toBeInTheDocument()
  })
})
