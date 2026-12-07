/**
 * FinanceTab.type-label-role.test.tsx — PR 7b fix round 4 (CPY-3).
 *
 * The profile type filter must label each type through `typeLabelMessage(value, role)`, as
 * `TransactionsTable` does, so a MANAGER reads «Дохід з проєкту» for ADMIN_INCOME on both
 * surfaces. The option list is only observable by opening the Radix `<Select>`, which happy-dom
 * cannot do (see FinanceTab.type-options.test.tsx), so this spies on the helper instead and checks
 * the role it receives.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const TARGET_ID = 'fe000000-0000-4000-8000-000000000002'

let viewerRole = 'MANAGER'
const typeLabelSpy = vi.fn()

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'viewer-1', role: viewerRole } }),
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@/lib/axios', () => ({
  api: {
    get: (url: string) =>
      Promise.resolve({
        data: url.includes('/finance/exchange-rate') ? { usdUah: '41.5', eurUah: '44.8' } : [],
      }),
  },
}))
vi.mock('@/routes/_authenticated/finance/api', () => ({
  financeApi: { getTransactions: () => Promise.resolve([]) },
}))
vi.mock('@/routes/_authenticated/finance/components/TransactionRow', () => ({
  TransactionRow: () => null,
}))
vi.mock('@/routes/_authenticated/finance/components/dialogs/TransactionDetailDialog', () => ({
  TransactionDetailDialog: () => null,
}))
vi.mock('@/routes/_authenticated/finance/constants', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/routes/_authenticated/finance/constants')>()
  return {
    ...real,
    typeLabelMessage: (...args: Parameters<typeof real.typeLabelMessage>) => {
      typeLabelSpy(...args)
      return real.typeLabelMessage(...args)
    },
  }
})

import { FinanceTab } from '../FinanceTab'

function renderTab() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <FinanceTab userId={TARGET_ID} targetRole="JUNIOR" />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

describe('FinanceTab — type filter labels follow the viewer role (CPY-3)', () => {
  beforeEach(async () => {
    typeLabelSpy.mockReset()
    await loadCatalog('uk')
  })
  afterEach(() => {
    vi.clearAllMocks()
  })

  it.each(['MANAGER', 'ADMIN'])(
    'labels ADMIN_INCOME for a %s viewer with his role',
    async (role) => {
      viewerRole = role
      renderTab()
      await waitFor(() => {
        expect(screen.getByPlaceholderText('Пошук…')).toBeInTheDocument()
      })
      expect(typeLabelSpy).toHaveBeenCalledWith('ADMIN_INCOME', role)
    },
  )
})
