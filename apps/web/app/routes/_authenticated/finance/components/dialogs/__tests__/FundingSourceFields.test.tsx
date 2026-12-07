/**
 * FundingSourceFields — the company-account option for an ADMIN payer (no `selfPayer`).
 *
 * Manager-role plan PR 7b wrapped this option in `!selfPayer && …`; these cases pin what an
 * ADMIN still sees: the live company balance, the selected / unselected / disabled styling, and
 * the "selected" dot, which is shown only for a selectable, selected company account.
 */
import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: undefined }) }))

const getMock = vi.fn().mockResolvedValue({ data: [] })
vi.mock('@/lib/axios', () => ({
  api: { get: (...args: unknown[]) => getMock(...(args as [string])) },
}))

const getAccountMock = vi.fn().mockResolvedValue({ balance: 4321 })
vi.mock('../../../api', () => ({
  companyAccountApi: { getAccount: () => getAccountMock() },
}))

import { COMPANY_ACCOUNT_VALUE, FundingSourceFields } from '../FundingSourceFields'

function renderFields(props: { account: string; disableCompanyAccount?: boolean }) {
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
