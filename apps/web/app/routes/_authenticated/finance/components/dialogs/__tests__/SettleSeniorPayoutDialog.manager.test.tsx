/**
 * Manager-role plan PR 7b (item 5): a MANAGER settles a company IOU of his own snapshot with
 * ADMIN_PERSONAL funding, payer = himself by default or (manager finance parity, D-WEB) an active
 * ADMIN from `/finance/cash-parties`. His row is masked (`dropCascadeOrigin` arrives null); the
 * dialog must still submit with him as the payer rather than demand an ADMIN pick.
 */
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const MANAGER = { id: 'manager-id', displayName: 'Менеджер', role: 'MANAGER' }
const ADMIN = { id: 'maksym-id', displayName: 'Максим', role: 'ADMIN' }
let currentUser = MANAGER

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: currentUser }),
}))

const FAKE_RATES = { usdUah: '41.50', usdtUah: '41.50', eurUah: '44.80', date: '20261201' }
const KOSTYA = { id: 'kostya-id', displayName: 'Костя', role: 'ADMIN' }
const getMock = vi.fn().mockImplementation((url: string) => {
  if (url.startsWith('/finance/exchange-rate')) return Promise.resolve({ data: FAKE_RATES })
  return Promise.resolve({ data: [] })
})
vi.mock('@/lib/axios', () => ({
  api: {
    get: (...args: unknown[]) => getMock(...(args as [string])),
    post: vi.fn().mockResolvedValue({ data: {} }),
    patch: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const settleMock = vi.fn().mockResolvedValue({})
const defaultParties = () => Promise.resolve([ADMIN, KOSTYA])
// Per-test override of the cash-parties answer (error, pending, a list without the viewer).
let partiesResponse: () => Promise<unknown> = defaultParties
const getCashPartiesMock = vi.fn(() => partiesResponse())
vi.mock('../../../api', () => ({
  financeApi: {
    settleSeniorPayoutFromTransaction: (...args: unknown[]) => settleMock(...args),
    getCashParties: () => getCashPartiesMock(),
  },
}))

import { clearSnackbars } from '@/lib/undo-toast'
import { toldNow } from '@/test/told'
import { SettleSeniorPayoutDialog } from '../SettleSeniorPayoutDialog'

// The masked rows a MANAGER reads: no parties, no cascade-origin flag.
const masked = {
  status: 'PENDING_PAYMENT',
  amount: '560',
  currency: 'USDT',
  receiverName: null,
  projectName: 'Managed Project',
  dropCascadeOrigin: null,
  createdAt: '2026-12-01T00:00:00.000Z',
}
const SENIOR_IOU = { ...masked, id: 'senior-iou-1', type: 'SENIOR_PENDING_PAYOUT' }
const DROP_IOU = { ...masked, id: 'drop-iou-1', type: 'DROP_PENDING_PAYOUT' }

function renderDialog(tx: unknown) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <SettleSeniorPayoutDialog tx={tx as never} onClose={() => {}} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

beforeEach(async () => {
  // A MANAGER's default date depends on today.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T10:00:00Z') })
  await loadCatalog('uk')
  currentUser = MANAGER
  partiesResponse = defaultParties
  getCashPartiesMock.mockClear()
  settleMock.mockClear()
  getMock.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('SettleSeniorPayoutDialog — MANAGER settles from his own pocket (PR 7b)', () => {
  it('offers himself first, then the cash-party ADMINs, and never asks for the ADMIN directory', async () => {
    renderDialog(SENIOR_IOU)
    expect(await screen.findByTestId('settle-senior-account-admin-manager-id')).toHaveTextContent(
      'З вашого особистого рахунку',
    )
    expect(screen.queryByTestId('settle-senior-account-company')).not.toBeInTheDocument()
    expect(await screen.findByTestId('settle-senior-account-admin-maksym-id')).toHaveTextContent(
      'Максим',
    )
    expect(getMock.mock.calls.filter(([url]) => String(url).startsWith('/users'))).toHaveLength(0)
  })

  // D-RECEIPT: the API scopes his receipt upload by an existing cash row in his scope; a settlement
  // books new rows, so no row id reaches the field and he gets the link field only.
  it('offers a receipt link only, never a file upload (a UAH IOU, where an ADMIN gets the toggle)', async () => {
    renderDialog({ ...SENIOR_IOU, currency: 'UAH' })
    expect(await screen.findByTestId('receipt-input-url-field')).toBeInTheDocument()
    expect(screen.queryByTestId('receipt-input-mode-file')).not.toBeInTheDocument()
  })

  it.each([
    ['a SENIOR IOU', SENIOR_IOU],
    ['a masked DROP IOU (cascade origin unknown)', DROP_IOU],
  ])('submits %s as ADMIN_PERSONAL with himself as payerAdminId', async (_label, tx) => {
    renderDialog(tx)
    fireEvent.change(await screen.findByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    await waitFor(() => expect(settleMock).toHaveBeenCalledTimes(1))
    const [id, payload] = settleMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(id).toBe(tx.id)
    // A DROP settle also sends its currency (the obligation's own USDT); a SENIOR one does not.
    expect(payload).toEqual({
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: 'manager-id',
      ...(tx.type === 'DROP_PENDING_PAYOUT' ? { currency: 'USDT' } : {}),
      txDate: '2026-12-01',
      receiptDocumentId: null,
      receiptExternalUrl: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}`,
    })
  })
})

// MQA-2 (fix round 3): a failed cash-party list never passes silently for "only me".
describe('SettleSeniorPayoutDialog — MANAGER sees a failed payer list and can retry (MQA-2)', () => {
  it('shows the load error, retries, and clears it once the list loads', async () => {
    getCashPartiesMock.mockClear()
    getCashPartiesMock.mockRejectedValueOnce(new Error('network'))
    renderDialog(SENIOR_IOU)
    const alert = await screen.findByTestId('settle-senior-payers-error')
    expect(alert).toHaveTextContent('Не вдалося завантажити список платників.')
    expect(screen.getByTestId('settle-senior-account-admin-manager-id')).toBeInTheDocument()
    expect(getCashPartiesMock).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(getCashPartiesMock).toHaveBeenCalledTimes(2))
    expect(await screen.findByTestId('settle-senior-account-admin-maksym-id')).toBeInTheDocument()
    expect(screen.queryByTestId('settle-senior-payers-error')).not.toBeInTheDocument()
  })
})

// Owner decision (fix round 7, SO-2): an IOU that already carries a receipt he did not bind is
// settled without a new one; the existing receipt stays on the row unchanged.
describe('SettleSeniorPayoutDialog — MANAGER keeps a receipt already on the IOU (fix round 7)', () => {
  it('shows the kept-receipt note and no receipt input', async () => {
    renderDialog({ ...SENIOR_IOU, payKeepsReceipt: true })
    expect(await screen.findByTestId('settle-senior-receipt-kept')).toHaveTextContent(
      'Чек уже додано',
    )
    expect(screen.queryByTestId('receipt-input-url-field')).not.toBeInTheDocument()
  })

  it('submits without any receipt key and without the mandatory-receipt error', async () => {
    renderDialog({ ...SENIOR_IOU, payKeepsReceipt: true })
    await screen.findByTestId('settle-senior-receipt-kept')
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    await waitFor(() => expect(settleMock).toHaveBeenCalledTimes(1))
    const [, payload] = settleMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(payload).not.toHaveProperty('receiptDocumentId')
    expect(payload).not.toHaveProperty('receiptExternalUrl')
    expect(screen.queryByTestId('settle-senior-error-receipt')).not.toBeInTheDocument()
  })

  it('submits ADMIN_PERSONAL with the ADMIN he picked as payerAdminId', async () => {
    renderDialog({ ...SENIOR_IOU, payKeepsReceipt: true })
    fireEvent.click(await screen.findByTestId('settle-senior-account-admin-maksym-id'))
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    await waitFor(() => expect(settleMock).toHaveBeenCalledTimes(1))
    const [, payload] = settleMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(payload).toMatchObject({ fundingSource: 'ADMIN_PERSONAL', payerAdminId: 'maksym-id' })
  })

  it('keeps the receipt input when the flag is false', async () => {
    renderDialog({ ...SENIOR_IOU, payKeepsReceipt: false })
    expect(await screen.findByTestId('receipt-input-url-field')).toBeInTheDocument()
    expect(screen.queryByTestId('settle-senior-receipt-kept')).not.toBeInTheDocument()
  })

  // Moved from SettleSeniorPayoutDialog.test.tsx (fix round 8, CR-L-2): the missing-receipt error
  // also reaches the input itself (`error={receiptError ?? undefined}`): red border.
  it('blocks submit without a receipt and marks the receipt input red when the flag is false', async () => {
    renderDialog({ ...SENIOR_IOU, payKeepsReceipt: false })
    await screen.findByTestId('receipt-input-url-field')
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    expect(settleMock).not.toHaveBeenCalled()
    expect(screen.getByTestId('settle-senior-error-receipt')).toHaveTextContent(
      'Чек обов’язковий: додайте файл або посилання',
    )
    expect(screen.getByTestId('receipt-input-url-field')).toHaveClass('border-destructive')
  })
})

describe('SettleSeniorPayoutDialog — a server error stays with its row (fix round 9, QA-LOW-2)', () => {
  // One client per test, so a rerender keeps the mutation (and its error) of the dialog it renders.
  let qc: QueryClient
  beforeEach(() => {
    qc = new QueryClient()
  })

  function dialog(tx: unknown, onClose: () => void = () => {}) {
    return (
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <SettleSeniorPayoutDialog tx={tx as never} onClose={onClose} />
        </QueryClientProvider>
      </I18nTestProvider>
    )
  }

  async function failOnce(tx: unknown) {
    settleMock.mockRejectedValueOnce(
      Object.assign(new Error('Server said no'), {
        response: { status: 400 },
      }),
    )
    const view = render(dialog(tx))
    fireEvent.change(await screen.findByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    expect(await screen.findByTestId('settle-senior-error')).toHaveTextContent('Server said no')
    return view
  }

  // Fix round 10 (SO9 SO-2): Cancel closes (the page sets no row), then the SAME row reopens, so
  // only the reset on close can clear the error: a row switch is not what clears it here.
  it('closing the dialog clears the server error, even when the same row reopens', async () => {
    const view = await failOnce(SENIOR_IOU)
    fireEvent.click(screen.getByTestId('settle-senior-cancel'))
    view.rerender(dialog(null))
    view.rerender(dialog(SENIOR_IOU))
    await screen.findByTestId('receipt-input-url-field')
    expect(screen.queryByTestId('settle-senior-error')).not.toBeInTheDocument()
  })

  it('switching to another row without closing clears the server error too', async () => {
    const view = await failOnce(SENIOR_IOU)
    view.rerender(dialog({ ...SENIOR_IOU, id: 'senior-iou-2' }))
    await screen.findByTestId('receipt-input-url-field')
    expect(screen.queryByTestId('settle-senior-error')).not.toBeInTheDocument()
  })

  it('a server refusal leaves when the day changes', async () => {
    await failOnce(SENIOR_IOU)
    fireEvent.click(screen.getByTestId('settle-senior-txdate'))
    const calendar = within(await screen.findByRole('grid'))
    fireEvent.click(calendar.getByRole('button', { name: /20-е грудня 2026/ }))
    await waitFor(() => expect(screen.queryByTestId('settle-senior-error')).not.toBeInTheDocument())
  })

  // SO8 SO-2: a settle whose read-back is refused answers 201 with `created: []`.
  it('a settle answered with no created rows still succeeds and closes', async () => {
    clearSnackbars()
    settleMock.mockResolvedValueOnce({ obligation: {}, created: [] })
    const onClose = vi.fn()
    render(dialog(DROP_IOU, onClose))
    fireEvent.change(await screen.findByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(toldNow()).toEqual([expect.stringMatching(/^Розрахунок проведено: /)])
  })
})

// SPEC-L-3 + QA-L-1 (S1 fix round): there is exactly one ADMIN (owner decision 2026-12-16), so an
// ADMIN viewer's payer defaults to himself, the same way a MANAGER's does. A hand pick still wins.
describe('SettleSeniorPayoutDialog — ADMIN defaults to himself as payer', () => {
  const ADMIN_IOU = { ...SENIOR_IOU, receiverName: 'Senior Person', payKeepsReceipt: true }

  beforeEach(() => {
    currentUser = ADMIN
  })

  it('preselects his own card and no other', async () => {
    renderDialog(ADMIN_IOU)
    expect(await screen.findByTestId('settle-senior-account-admin-maksym-id')).toHaveClass(
      'border-primary',
    )
    expect(screen.getByTestId('settle-senior-account-admin-kostya-id')).not.toHaveClass(
      'border-primary',
    )
  })

  it('submits without a click: ADMIN_PERSONAL with himself as payerAdminId', async () => {
    renderDialog(ADMIN_IOU)
    await screen.findByTestId('settle-senior-account-admin-maksym-id')
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    await waitFor(() => expect(settleMock).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId('settle-senior-error-account')).not.toBeInTheDocument()
    const [, payload] = settleMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(payload).toMatchObject({ fundingSource: 'ADMIN_PERSONAL', payerAdminId: 'maksym-id' })
  })

  it('a hand-picked partner still wins over the default', async () => {
    renderDialog(ADMIN_IOU)
    fireEvent.click(await screen.findByTestId('settle-senior-account-admin-kostya-id'))
    expect(screen.getByTestId('settle-senior-account-admin-maksym-id')).not.toHaveClass(
      'border-primary',
    )
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    await waitFor(() => expect(settleMock).toHaveBeenCalledTimes(1))
    const [, payload] = settleMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(payload).toMatchObject({ fundingSource: 'ADMIN_PERSONAL', payerAdminId: 'kostya-id' })
  })
})

// S1 fix round 2: the ADMIN default is only the card he can see. A failed, pending or foreign
// list leaves no payer picked, so nothing is sent for a payer the UI never showed.
describe('SettleSeniorPayoutDialog — ADMIN default follows the payer list he sees', () => {
  const ADMIN_IOU = { ...SENIOR_IOU, receiverName: 'Senior Person', payKeepsReceipt: true }

  beforeEach(() => {
    currentUser = ADMIN
  })

  it('a closed dialog (no row) asks for no payer list', async () => {
    renderDialog(null)
    await new Promise((r) => setTimeout(r, 0))
    expect(getCashPartiesMock).not.toHaveBeenCalled()
  })

  async function expectBlocked() {
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    expect(screen.getByTestId('settle-senior-error-account')).toHaveTextContent(
      'Виберіть рахунок, з якого оплачено',
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(settleMock).not.toHaveBeenCalled()
  }

  it('his own card says it is his own account; a partner card says partner', async () => {
    renderDialog(ADMIN_IOU)
    expect(await screen.findByTestId('settle-senior-account-admin-maksym-id')).toHaveTextContent(
      'З вашого особистого рахунку',
    )
    expect(screen.getByTestId('settle-senior-account-admin-kostya-id')).toHaveTextContent(
      'З особистого рахунку партнера',
    )
  })

  it('a failed payer list: load error, no card, submit sends nothing; a retry restores the default', async () => {
    partiesResponse = () => Promise.reject(new Error('network'))
    renderDialog(ADMIN_IOU)
    expect(await screen.findByTestId('settle-senior-payers-error')).toHaveTextContent(
      'Не вдалося завантажити список платників.',
    )
    expect(screen.queryByTestId('settle-senior-account-admin-maksym-id')).not.toBeInTheDocument()
    await expectBlocked()

    partiesResponse = defaultParties
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByTestId('settle-senior-account-admin-maksym-id')).toHaveClass(
      'border-primary',
    )
    expect(screen.queryByTestId('settle-senior-payers-error')).not.toBeInTheDocument()
  })

  it('a payer list still loading: submit sends nothing', async () => {
    partiesResponse = () => new Promise(() => {})
    renderDialog(ADMIN_IOU)
    await screen.findByTestId('settle-senior-submit')
    await expectBlocked()
  })

  it('a payer-required error from a failed list goes once a retry loads it and his card is picked', async () => {
    partiesResponse = () => Promise.reject(new Error('network'))
    renderDialog(ADMIN_IOU)
    await screen.findByTestId('settle-senior-payers-error')
    await expectBlocked()

    partiesResponse = defaultParties
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByTestId('settle-senior-account-admin-maksym-id')).toHaveClass(
      'border-primary',
    )
    expect(screen.queryByTestId('settle-senior-error-account')).not.toBeInTheDocument()
    expect(settleMock).not.toHaveBeenCalled()
  })

  it('a payer list without him: nothing preselected, submit sends nothing', async () => {
    partiesResponse = () => Promise.resolve([KOSTYA])
    renderDialog(ADMIN_IOU)
    expect(await screen.findByTestId('settle-senior-account-admin-kostya-id')).not.toHaveClass(
      'border-primary',
    )
    await expectBlocked()
  })

  it('after a hand pick, opening another row brings his default back', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const at = (tx: unknown) => (
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <SettleSeniorPayoutDialog tx={tx as never} onClose={() => {}} />
        </QueryClientProvider>
      </I18nTestProvider>
    )
    const view = render(at(ADMIN_IOU))
    fireEvent.click(await screen.findByTestId('settle-senior-account-admin-kostya-id'))
    view.rerender(at({ ...ADMIN_IOU, id: 'senior-iou-2' }))
    expect(await screen.findByTestId('settle-senior-account-admin-maksym-id')).toHaveClass(
      'border-primary',
    )
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    await waitFor(() => expect(settleMock).toHaveBeenCalledTimes(1))
    const [id, payload] = settleMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(id).toBe('senior-iou-2')
    expect(payload).toMatchObject({ fundingSource: 'ADMIN_PERSONAL', payerAdminId: 'maksym-id' })
  })
})

// A MANAGER may go back 31 days at most; an ADMIN has no such limit.
describe('SettleSeniorPayoutDialog — the default date of an old IOU', () => {
  const OLD_IOU = { ...SENIOR_IOU, payKeepsReceipt: true, createdAt: '2026-09-01T09:00:00.000Z' }

  it.each([
    ['MANAGER', MANAGER, '2026-11-19'],
    ['ADMIN', ADMIN, '2026-09-01'],
  ])('%s starts on the first day the server takes from that role', async (_role, viewer, day) => {
    currentUser = viewer
    renderDialog(OLD_IOU)
    await screen.findByTestId('settle-senior-account-admin-maksym-id')
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    await waitFor(() => expect(settleMock).toHaveBeenCalledTimes(1))
    expect(settleMock.mock.calls[0]?.[1]).toMatchObject({ txDate: day })
  })

  it('the calendar offers a MANAGER no day before that one', async () => {
    renderDialog(OLD_IOU)
    fireEvent.click(await screen.findByTestId('settle-senior-txdate'))
    const calendar = within(await screen.findByRole('grid'))
    expect(calendar.getByRole('button', { name: /18-е листопада 2026/ })).toBeDisabled()
    expect(calendar.getByRole('button', { name: /19-е листопада 2026/ })).toBeEnabled()
  })
})

it('a refused settlement reads the lists again, so a row that is closed by now loses its button', async () => {
  settleMock.mockRejectedValueOnce(
    Object.assign(new Error('Forbidden'), { response: { status: 403 } }),
  )
  const qc = new QueryClient()
  const reread = vi.spyOn(qc, 'invalidateQueries')
  render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <SettleSeniorPayoutDialog
          tx={{ ...SENIOR_IOU, payKeepsReceipt: true } as never}
          onClose={() => {}}
        />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  fireEvent.click(await screen.findByTestId('settle-senior-submit'))
  expect(await screen.findByTestId('settle-senior-error')).toHaveTextContent('Forbidden')
  const read = reread.mock.calls.map(([filter]) => filter?.queryKey)
  expect(read).toContainEqual(['transactions'])
  expect(read).toContainEqual(['pending-obligations'])
})
