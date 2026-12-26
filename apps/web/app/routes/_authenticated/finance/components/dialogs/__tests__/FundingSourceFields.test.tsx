/**
 * FundingSourceFields — the payer picker offers only personal admin accounts (the company
 * account was removed): an ADMIN sees every ADMIN partner, a MANAGER himself plus the ADMINs.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const MANAGER = { id: 'manager-id', displayName: 'Менеджер', role: 'MANAGER' }
let currentUser: typeof MANAGER | undefined
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: currentUser }) }))

const getMock = vi.fn().mockResolvedValue({ data: [] })
vi.mock('@/lib/axios', () => ({
  api: { get: (...args: unknown[]) => getMock(...(args as [string])) },
}))

// Every payer list reads `/finance/cash-parties` (a manager's own id is filtered out of his list
// even if the API ever returned it).
const getCashPartiesMock = vi.fn().mockResolvedValue([
  { id: 'admin-a', displayName: 'Адмін А' },
  { id: 'manager-id', displayName: 'Менеджер' },
  { id: 'admin-b', displayName: 'Адмін Б' },
])
vi.mock('../../../api', () => ({
  financeApi: { getCashParties: () => getCashPartiesMock() },
}))

import { FundingSourceFields } from '../FundingSourceFields'

function renderFields(props: {
  account: string
  selfPayer?: { id: string; displayName: string }
  enabled?: boolean
  hideCurrency?: boolean
}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <FundingSourceFields
        account={props.account}
        onSelectAccount={() => {}}
        hideCurrency={props.hideCurrency ?? true}
        currency="UAH"
        testIdPrefix="fsf"
        selfPayer={props.selfPayer}
        {...(props.enabled === undefined ? {} : { enabled: props.enabled })}
      />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

beforeEach(async () => {
  await loadCatalog('uk')
  getMock.mockClear()
  getCashPartiesMock.mockClear()
  currentUser = undefined
})

describe('FundingSourceFields — ADMIN payer: personal accounts only', () => {
  it('renders no company account option and no company balance hint', async () => {
    renderFields({ account: '' })
    await screen.findByTestId('fsf-account-admin-admin-a')
    expect(screen.queryByTestId('fsf-account-company')).not.toBeInTheDocument()
    expect(screen.queryByTestId('fsf-company-balance-hint')).not.toBeInTheDocument()
    expect(screen.queryByTestId('fsf-company-disabled-reason')).not.toBeInTheDocument()
    expect(screen.queryByText('Рахунок компанії')).not.toBeInTheDocument()
  })

  it('with no account picked yet, no payer is marked selected', async () => {
    renderFields({ account: '' })
    expect(await screen.findByTestId('fsf-account-admin-admin-a')).not.toHaveClass('border-primary')
    expect(screen.getByTestId('fsf-account-admin-admin-b')).not.toHaveClass('border-primary')
  })

  it('marks only the picked admin as selected', async () => {
    renderFields({ account: 'admin-b' })
    expect(await screen.findByTestId('fsf-account-admin-admin-b')).toHaveClass('border-primary')
    expect(screen.getByTestId('fsf-account-admin-admin-a')).toHaveClass('bg-muted/20')
    expect(screen.getByTestId('fsf-account-admin-admin-a')).not.toHaveClass('border-primary')
  })

  it('the currency select is never locked: enabled with a picked admin and a non-USDT value', async () => {
    renderFields({ account: 'admin-a', hideCurrency: false })
    await screen.findByTestId('fsf-account-admin-admin-a')
    const trigger = screen.getByTestId('fsf-currency-trigger')
    expect(trigger).toBeEnabled()
    expect(trigger).toHaveTextContent('UAH')
  })
})

describe('FundingSourceFields — payer list (manager finance parity)', () => {
  it('says that the payers are loading until they are there', async () => {
    let answer!: (payers: { id: string; displayName: string }[]) => void
    getCashPartiesMock.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    renderFields({ account: '' })
    expect(screen.getByRole('status')).toHaveTextContent('Завантажуємо платників')
    answer([{ id: 'admin-a', displayName: 'Адмін А' }])
    await screen.findByTestId('fsf-account-admin-admin-a')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  // `/users` also holds archived ADMINs, whom the server refuses as payers (backlog 542).
  it('ADMIN: the cards are the cash parties, his own one marked; /users is not read', async () => {
    currentUser = { id: 'admin-b', displayName: 'Адмін Б', role: 'ADMIN' }
    getCashPartiesMock.mockResolvedValueOnce([
      { id: 'admin-a', displayName: 'Адмін А' },
      { id: 'admin-b', displayName: 'Адмін Б' },
    ])
    renderFields({ account: '' })
    expect(await screen.findByTestId('fsf-account-admin-admin-a')).toHaveTextContent(
      'З особистого рахунку партнера',
    )
    expect(screen.getByTestId('fsf-account-admin-admin-b')).toHaveTextContent(
      'З вашого особистого рахунку',
    )
    expect(screen.getAllByTestId(/^fsf-account-/).map((el) => el.dataset.testid)).toEqual([
      'fsf-account-section',
      'fsf-account-admin-admin-a',
      'fsf-account-admin-admin-b',
    ])
    expect(getCashPartiesMock).toHaveBeenCalledTimes(1)
    expect(getMock).not.toHaveBeenCalled()
  })

  it('MANAGER: himself first, then the cash-party ADMINs; /users is not read', async () => {
    currentUser = MANAGER
    renderFields({ account: MANAGER.id, selfPayer: { id: MANAGER.id, displayName: 'Менеджер' } })
    await screen.findByTestId('fsf-account-admin-admin-a')
    const payers = screen
      .getAllByTestId(/^fsf-account-admin-/)
      .map((el) => el.getAttribute('data-testid'))
    expect(payers).toEqual([
      'fsf-account-admin-manager-id',
      'fsf-account-admin-admin-a',
      'fsf-account-admin-admin-b',
    ])
    const self = screen.getByTestId('fsf-account-admin-manager-id')
    expect(self).toHaveTextContent('Я (Менеджер)')
    expect(self).toHaveTextContent('З вашого особистого рахунку')
    expect(screen.getByTestId('fsf-account-admin-admin-a')).toHaveTextContent(
      'З особистого рахунку партнера',
    )
    expect(getMock).not.toHaveBeenCalled()
  })

  // Fix round 1 (CR-H-1): a disabled field (closed dialog) reads no cash parties, even for a
  // MANAGER self-payer; the payer list is then just himself.
  it('MANAGER: a disabled field does not read the cash parties', async () => {
    currentUser = MANAGER
    renderFields({
      account: MANAGER.id,
      selfPayer: { id: MANAGER.id, displayName: 'Менеджер' },
      enabled: false,
    })
    expect(await screen.findByTestId('fsf-account-admin-manager-id')).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 0))
    expect(getCashPartiesMock).not.toHaveBeenCalled()
    expect(screen.queryByTestId('fsf-account-admin-admin-a')).not.toBeInTheDocument()
  })
})

// MQA-2 (fix round 3): a failed cash-party list shows an alert with a retry.
describe('FundingSourceFields — cash-parties load error', () => {
  it('MANAGER: a failed list shows the payers error, a retry refetches and clears it', async () => {
    currentUser = MANAGER
    getCashPartiesMock.mockRejectedValueOnce(new Error('network'))
    renderFields({ account: MANAGER.id, selfPayer: { id: MANAGER.id, displayName: 'Менеджер' } })
    const alert = await screen.findByTestId('fsf-payers-error')
    expect(alert).toHaveTextContent('Не вдалося завантажити список платників.')
    expect(screen.getByTestId('fsf-account-admin-manager-id')).toBeInTheDocument()
    expect(getCashPartiesMock).toHaveBeenCalledTimes(1)
    const retry = screen.getByRole('button', { name: 'Повторити' })
    expect(retry).toHaveClass('pointer-coarse:h-11')
    fireEvent.click(retry)
    await waitFor(() => expect(getCashPartiesMock).toHaveBeenCalledTimes(2))
    expect(await screen.findByTestId('fsf-account-admin-admin-a')).toBeInTheDocument()
    expect(screen.queryByTestId('fsf-payers-error')).not.toBeInTheDocument()
  })

  it('ADMIN: a failed list shows the same payers error and offers no payer', async () => {
    getCashPartiesMock.mockRejectedValueOnce(new Error('network'))
    renderFields({ account: '' })
    expect(await screen.findByTestId('fsf-payers-error')).toBeInTheDocument()
    expect(screen.queryAllByTestId(/^fsf-account-admin-/)).toEqual([])
  })

  it('two places are kept while the partners load, and given back after', async () => {
    let answer: (value: unknown) => void = () => {}
    getCashPartiesMock.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    renderFields({ account: '' })
    expect(await screen.findAllByTestId('fsf-payer-skeleton')).toHaveLength(2)
    answer([{ id: 'admin-a', displayName: 'Адмін А' }])
    expect(await screen.findByTestId('fsf-account-admin-admin-a')).toBeInTheDocument()
    expect(screen.queryByTestId('fsf-payer-skeleton')).toBeNull()
  })

  it('the payers are a named group and the chosen one is told apart', async () => {
    renderFields({ account: 'admin-a' })
    const chosen = await screen.findByTestId('fsf-account-admin-admin-a')
    expect(screen.getByRole('group', { name: 'З якого рахунку оплачено' })).toContainElement(chosen)
    expect(chosen).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('fsf-account-admin-admin-b')).toHaveAttribute('aria-pressed', 'false')
  })
})
