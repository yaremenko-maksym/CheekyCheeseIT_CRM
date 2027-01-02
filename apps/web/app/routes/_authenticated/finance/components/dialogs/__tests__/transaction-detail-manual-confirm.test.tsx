/**
 * The control that opens the manual confirmation of a payout (owner, 2026-12-27): an ADMIN sees it
 * in the details of a payout the endpoint accepts, and nobody else sees it.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AxiosError, type AxiosResponse } from 'axios'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'

import type { TransactionDto } from '@crm/shared'
import { FinanceTab } from '@/components/user-profile/tabs/FinanceTab'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

import { resetRowWrites, trackRowWrite } from '../../../row-writes'
import { RowActionMenu } from '../../RowActionButtons'
import { TransactionDetailDialog, TransactionDetailPane } from '../TransactionDetailDialog'
import { MANAGER_DTO } from '../../__tests__/__fixtures__/manager-mapped-dtos'

let role = 'ADMIN'
const env = vi.hoisted(() => ({ device: 'desktop' }))
vi.mock('@/hooks/use-device-class', async (orig) => ({
  ...(await orig<object>()),
  useDeviceClass: () => env.device,
}))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'viewer-1', role } }) }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  useNavigate: () => vi.fn(),
  useBlocker: () => ({ status: 'idle' }),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const REQUEST = '00000000-0000-4000-8000-0000000000aa'
const PAYOUT_REQUEST = {
  id: REQUEST,
  seniorName: 'Senior',
  incomeAmount: '5000',
  payableAmount: '1300',
  contractAddress: null,
  txHash: null,
  status: 'PENDING',
  transactions: [],
  createdAt: '2026-06-20T00:00:00.000Z',
}
let currentTx: TransactionDto
/** The payout is paid on the server: by the press of the test, or by somebody else before it. */
let paid = false
const ALREADY_PAID = { status: 409, data: { statusCode: 409, message: 'x' } } as AxiosResponse
let refused = false
const serverTx = () => (paid ? { ...currentTx, status: 'PAID' } : currentTx)
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) => {
      if (url === `/payout-requests/${REQUEST}`)
        return Promise.resolve({ data: { ...PAYOUT_REQUEST, status: paid ? 'PAID' : 'PENDING' } })
      if (url === `/transactions/${currentTx.id}`) return Promise.resolve({ data: serverTx() })
      if (url === '/users/senior-1/transactions') return Promise.resolve({ data: [serverTx()] })
      if (url.startsWith('/balances/total-earned/'))
        return Promise.resolve({ data: { total: 0, breakdown: {} } })
      return Promise.resolve({
        data: { usdUah: '41', usdtUah: '41', eurUah: '45', date: '2026-12-01' },
      })
    }),
    post: vi.fn(() => {
      paid = true
      return refused
        ? Promise.reject(new AxiosError('x', undefined, undefined, undefined, ALREADY_PAID))
        : Promise.resolve({ data: {} })
    }),
  },
}))

const PAYOUT: TransactionDto = {
  ...MANAGER_DTO.authoredHandoverOwnLink,
  type: 'PAYOUT',
  status: 'PENDING_PAYMENT',
  payoutRequestId: REQUEST,
}

/** A page: the row stays chosen until the window closes. */
function Page() {
  const [tx, setTx] = useState<TransactionDto | null>(currentTx)
  return <TransactionDetailDialog tx={tx} onClose={() => setTx(null)} />
}

/** Waits for the answer of the server, so that "no control" is about the final screen. */
async function openDetail(over: Partial<TransactionDto> = {}) {
  currentTx = { ...PAYOUT, ...over }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  await vi.waitFor(() => {
    expect(client.getQueryData(['transaction', currentTx.id])).toEqual(currentTx)
  })
}

const control = () => screen.queryByTestId('row-action-manual-confirm')

beforeAll(async () => {
  await loadCatalog('uk')
})
beforeEach(() => {
  role = 'ADMIN'
  env.device = 'desktop'
  resetRowWrites()
  paid = false
  refused = false
})

describe('manual confirmation from the details of a payout', () => {
  it.each(['desktop', 'tablet', 'mobile'])(
    '%s: takes an ADMIN from the details to the manual section and closes the details',
    async (device) => {
      env.device = device
      await openDetail()
      expect(control()).toHaveTextContent('Підтвердити вручну')
      expect(control()).toHaveClass('h-11')
      expect(screen.queryByTestId('detail-quick-payout')).not.toBeInTheDocument()
      fireEvent.click(control()!)
      expect(await screen.findByTestId('payout-detail-manual-submit')).toBeInTheDocument()
      expect(control()).not.toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
      await vi.waitFor(() => {
        expect(screen.queryByTestId('payout-detail-dialog')).not.toBeInTheDocument()
      })
    },
  )

  it('the dialog of a desktop has its close button beside it', async () => {
    await openDetail()
    expect(screen.getByTestId('detail-close')).toBeInTheDocument()
  })

  it.each(['MANAGER', 'SENIOR', 'DROP', 'HR', 'JUNIOR'])(
    'is not there for a %s',
    async (viewer) => {
      role = viewer
      await openDetail()
      expect(control()).not.toBeInTheDocument()
      expect(screen.queryByTestId('detail-close')).not.toBeInTheDocument()
    },
  )

  it.each([
    ['a paid payout', { status: 'PAID' }],
    ['a cancelled payout', { status: 'REJECTED' }],
    ['a payout without a request', { payoutRequestId: null }],
    ['another kind of transaction', { type: 'SENIOR_INCOME' }],
    ['a deleted payout', { deletedAt: '2026-12-01T00:00:00.000Z' }],
    ['a payout of the former partner period', { adminPeriod: true }],
  ] as [string, Partial<TransactionDto>][])('is not there for %s', async (_name, over) => {
    await openDetail(over)
    expect(control()).not.toBeInTheDocument()
  })
})

describe('on the finance page', () => {
  const onOpenPayoutDetail = vi.fn()
  const show = (ui: ReactNode) =>
    render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>, {
      wrapper: I18nTestProvider,
    })
  beforeEach(() => {
    onOpenPayoutDetail.mockReset()
    currentTx = PAYOUT
  })

  it('the panel beside the list opens the window of the page', async () => {
    show(<TransactionDetailPane tx={PAYOUT} actions={{ onOpenPayoutDetail }} />)
    fireEvent.click(await screen.findByTestId('row-action-manual-confirm'))
    expect(onOpenPayoutDetail).toHaveBeenCalledExactlyOnceWith(REQUEST)
  })

  it('so does the screen of a phone, without a window of its own', async () => {
    env.device = 'mobile'
    const onClose = vi.fn()
    show(<TransactionDetailDialog tx={PAYOUT} onClose={onClose} actions={{ onOpenPayoutDetail }} />)
    fireEvent.click(await screen.findByTestId('row-action-manual-confirm'))
    expect(onOpenPayoutDetail).toHaveBeenCalledExactlyOnceWith(REQUEST)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('waits while another write on the row runs, and says why', async () => {
    void trackRowWrite(PAYOUT, () => new Promise(() => {}))
    show(<TransactionDetailPane tx={PAYOUT} actions={{ onOpenPayoutDetail }} />)
    const button = await screen.findByTestId('row-action-manual-confirm')
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAccessibleDescription('Зберігається')
    fireEvent.click(button)
    expect(onOpenPayoutDetail).not.toHaveBeenCalled()
  })

  it('waits while the outcome of another write is unknown, and says so', async () => {
    const lost = new AxiosError('x', undefined, undefined, undefined, {
      status: 504,
    } as AxiosError['response'] & object)
    await trackRowWrite(PAYOUT, () => Promise.reject(lost)).catch(() => undefined)
    show(<TransactionDetailPane tx={PAYOUT} actions={{ onOpenPayoutDetail }} />)
    const button = await screen.findByTestId('row-action-manual-confirm')
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAccessibleDescription('Недоступно: результат попередньої дії ще невідомий')
  })

  it('the menu of a row does not have it', async () => {
    show(
      <RowActionMenu
        tx={PAYOUT}
        role="ADMIN"
        currentUserId="viewer-1"
        onOpen={() => {}}
        open
        onOpenPayoutDetail={onOpenPayoutDetail}
      />,
    )
    expect(await screen.findByRole('menu')).toBeInTheDocument()
    expect(screen.queryByText('Підтвердити вручну')).not.toBeInTheDocument()
  })
})

describe('after a manual confirmation', () => {
  /** The finance tab of a profile: a real list whose row opens the details. */
  async function confirmFromProfile() {
    currentTx = PAYOUT
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    })
    render(
      <QueryClientProvider client={client}>
        <FinanceTab userId="senior-1" targetRole="SENIOR" />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    await openFromRow()
    fireEvent.click(await screen.findByTestId('row-action-manual-confirm'))
    fireEvent.click(await screen.findByTestId('payout-detail-manual-submit'))
  }
  const row = () => screen.getByTestId(`tx-row-${PAYOUT.id}`)
  async function openFromRow() {
    await screen.findByTestId(`tx-row-${PAYOUT.id}`)
    row().focus()
    fireEvent.click(row())
  }

  it('the row of the profile is paid, has focus, and its details have no button', async () => {
    await confirmFromProfile()
    await waitFor(() => {
      expect(row()).toHaveTextContent('Оплачено')
    })
    expect(screen.queryByTestId('payout-detail-dialog')).not.toBeInTheDocument()
    await waitFor(() => {
      expect(row()).toHaveFocus()
    })
    await openFromRow()
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toHaveTextContent('Оплачено')
    })
    expect(control()).not.toBeInTheDocument()
  })

  it('a refusal reads the payout again: a payout paid meanwhile has no form', async () => {
    refused = true
    await confirmFromProfile()
    expect(await screen.findByText('Виплата (оплачена)')).toBeInTheDocument()
    expect(screen.queryByTestId('payout-detail-manual-section')).not.toBeInTheDocument()
    expect(screen.queryByTestId('payout-detail-manual-hint')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).not.toBeEmptyDOMElement()
    expect(toast.error).not.toHaveBeenCalled()
  })
})
