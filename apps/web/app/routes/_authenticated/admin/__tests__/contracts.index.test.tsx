/**
 * PR #1526 (ACCOUNTANT removal) — /admin/contracts lists one template card per
 * role that signs a contract: HR, SENIOR, JUNIOR and DROP, in that order. ADMIN and
 * MANAGER never sign one, and the retired ACCOUNTANT role gets no card either.
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { expectRoutePendingPhases } from '@/test/route-pending'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
  createFileRoute: () => (options: unknown) => ({ options }),
}))

let query: { data: unknown; isLoading: boolean } = { data: [], isLoading: false }
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => query,
}))

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn() } }))

import { Route } from '../contracts.index'

function renderPage() {
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  return render(<Page />, { wrapper: I18nTestProvider })
}

describe('/admin/contracts — template cards', () => {
  beforeEach(async () => {
    query = { data: [], isLoading: false }
    await loadCatalog('uk')
  })

  it('shows no skeleton before the pending delay, then the skeleton while templates load', async () => {
    query = { data: undefined, isLoading: true }
    renderPage()
    await expectRoutePendingPhases()
    expect(screen.queryByTestId(/^contract-template-card-/)).toBeNull()
  })

  it('renders exactly the HR, SENIOR, JUNIOR and DROP cards, in that order', () => {
    renderPage()
    const cards = screen.getAllByTestId(/^contract-template-card-/)
    expect(cards.map((c) => c.getAttribute('data-testid'))).toEqual([
      'contract-template-card-hr',
      'contract-template-card-senior',
      'contract-template-card-junior',
      'contract-template-card-drop',
    ])
  })

  it('has no card for the retired ACCOUNTANT role, for ADMIN, or for a stored MANAGER template', () => {
    query = { data: [{ targetRole: 'MANAGER', isActive: true }], isLoading: false }
    renderPage()
    expect(screen.queryByTestId('contract-template-card-manager')).not.toBeInTheDocument()
    expect(screen.queryByTestId('contract-template-card-accountant')).not.toBeInTheDocument()
    expect(screen.queryByTestId('contract-template-card-admin')).not.toBeInTheDocument()
  })
})
