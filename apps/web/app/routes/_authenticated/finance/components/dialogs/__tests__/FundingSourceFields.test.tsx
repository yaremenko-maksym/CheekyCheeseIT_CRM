/**
 * FundingSourceFields — the company-account option for an ADMIN payer (no `selfPayer`).
 *
 * Manager-role plan PR 7b wrapped this option in `!selfPayer && …`; these cases pin what an
 * ADMIN still sees: the live company balance, the selected / unselected / disabled styling, and
 * the "selected" dot, which is shown only for a selectable, selected company account.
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

const getAccountMock = vi.fn().mockResolvedValue({ balance: 4321 })
// Manager finance parity: a MANAGER's payer list reads `/finance/cash-parties` (the manager's
// own id is filtered out even if the API ever returned it).
const getCashPartiesMock = vi.fn().mockResolvedValue([
  { id: 'admin-a', displayName: 'Адмін А' },
  { id: 'manager-id', displayName: 'Менеджер' },
  { id: 'admin-b', displayName: 'Адмін Б' },
])
vi.mock('../../../api', () => ({
  companyAccountApi: { getAccount: () => getAccountMock() },
  financeApi: { getCashParties: () => getCashPartiesMock() },
}))

import { COMPANY_ACCOUNT_VALUE, FundingSourceFields } from '../FundingSourceFields'

function renderFields(props: {
  account: string
  disableCompanyAccount?: boolean
  selfPayer?: { id: string; displayName: string }
  enabled?: boolean
}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <FundingSourceFields
        account={props.account}
        onSelectAccount={() => {}}
        hideCurrency
        testIdPrefix="fsf"
        disableCompanyAccount={props.disableCompanyAccount ?? false}
        disableCompanyAccountReason="reason"
        selfPayer={props.selfPayer}
        {...(props.enabled === undefined ? {} : { enabled: props.enabled })}
      />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

const companyButton = () => screen.getByTestId('fsf-account-company')
const selectedDot = () => screen.queryByTestId('fsf-account-company-selected')

beforeEach(async () => {
  await loadCatalog('uk')
  getAccountMock.mockClear()
  getMock.mockClear()
  getCashPartiesMock.mockClear()
  currentUser = undefined
})

describe('FundingSourceFields — company account for an ADMIN payer', () => {
  it('reads the company balance and shows it when the company account is selected', async () => {
    renderFields({ account: COMPANY_ACCOUNT_VALUE })
    await waitFor(() =>
      expect(screen.getByTestId('fsf-company-balance-hint')).toHaveTextContent(/321/),
    )
    expect(getAccountMock).toHaveBeenCalled()
  })

  it('marks a selected, selectable company account with the selected style and dot', () => {
    renderFields({ account: COMPANY_ACCOUNT_VALUE })
    expect(companyButton()).toHaveClass('rounded-lg', 'border-primary')
    expect(companyButton()).not.toHaveClass('cursor-not-allowed')
    expect(selectedDot()).not.toBeNull()
  })

  it('shows an unselected company account muted, without the dot', () => {
    renderFields({ account: 'admin-id' })
    expect(companyButton()).toHaveClass('bg-muted/20')
    expect(companyButton()).not.toHaveClass('border-primary')
    expect(selectedDot()).toBeNull()
  })

  it('shows a disabled company account as not allowed, without the dot, even when selected', () => {
    renderFields({ account: COMPANY_ACCOUNT_VALUE, disableCompanyAccount: true })
    expect(companyButton()).toBeDisabled()
    expect(companyButton()).toHaveClass('cursor-not-allowed')
    expect(companyButton()).not.toHaveClass('border-primary')
    expect(selectedDot()).toBeNull()
  })
})

describe('FundingSourceFields — payer list (manager finance parity)', () => {
  it('ADMIN: partners come from /users filtered to ADMIN, plus the company account', async () => {
    getMock.mockResolvedValueOnce({
      data: [
        { id: 'admin-a', displayName: 'Адмін А', role: 'ADMIN' },
        { id: 'hr-1', displayName: 'HR', role: 'HR' },
      ],
    })
    renderFields({ account: COMPANY_ACCOUNT_VALUE })
    expect(await screen.findByTestId('fsf-account-admin-admin-a')).toHaveTextContent(
      'З особистого рахунку партнера',
    )
    expect(screen.queryByTestId('fsf-account-admin-hr-1')).not.toBeInTheDocument()
    expect(companyButton()).toBeInTheDocument()
    expect(getCashPartiesMock).not.toHaveBeenCalled()
  })

  it('MANAGER: himself first, then the cash-party ADMINs; no company account or balance', async () => {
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
    expect(screen.queryByTestId('fsf-account-company')).not.toBeInTheDocument()
    expect(getMock).not.toHaveBeenCalled()
    expect(getAccountMock).not.toHaveBeenCalled()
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

// MQA-2 (fix round 3): a failed cash-party list shows an alert with a retry (MANAGER only).
describe('FundingSourceFields — cash-parties load error', () => {
  it('MANAGER: a failed list shows the payers error, a retry refetches and clears it', async () => {
    currentUser = MANAGER
    getCashPartiesMock.mockRejectedValueOnce(new Error('network'))
    renderFields({ account: MANAGER.id, selfPayer: { id: MANAGER.id, displayName: 'Менеджер' } })
    const alert = await screen.findByTestId('fsf-payers-error')
    expect(alert).toHaveTextContent('Не вдалося завантажити список платників.')
    expect(screen.getByTestId('fsf-account-admin-manager-id')).toBeInTheDocument()
    expect(getCashPartiesMock).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Спробувати ще раз' }))
    await waitFor(() => expect(getCashPartiesMock).toHaveBeenCalledTimes(2))
    expect(await screen.findByTestId('fsf-account-admin-admin-a')).toBeInTheDocument()
    expect(screen.queryByTestId('fsf-payers-error')).not.toBeInTheDocument()
  })

  it('ADMIN: no payers error — the cash parties are never queried', async () => {
    getCashPartiesMock.mockRejectedValue(new Error('network'))
    try {
      renderFields({ account: COMPANY_ACCOUNT_VALUE })
      await waitFor(() => expect(getMock).toHaveBeenCalled())
      expect(getCashPartiesMock).not.toHaveBeenCalled()
      expect(screen.queryByTestId('fsf-payers-error')).not.toBeInTheDocument()
    } finally {
      getCashPartiesMock.mockReset()
      getCashPartiesMock.mockResolvedValue([
        { id: 'admin-a', displayName: 'Адмін А' },
        { id: 'manager-id', displayName: 'Менеджер' },
        { id: 'admin-b', displayName: 'Адмін Б' },
      ])
    }
  })
})
