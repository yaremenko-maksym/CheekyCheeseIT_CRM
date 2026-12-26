/**
 * AdminActionsMenu.item-labels.test.tsx — task-i18n-stage3b (Task 1),
 * mutation-gate coverage. "Нотатка адміністратора" (`set-note`) and
 * "Архівувати" (`archive`) had zero unit assertion pinning their resolved
 * text — E2E (`admin-actions.spec.ts`) covers them, but the mutation gate
 * cannot see Playwright specs (only Vitest).
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ActionKey, UserProfileDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

// The dialogs read on open; an answer that never comes keeps them quiet.
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(() => new Promise(() => {})) } }))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useBlocker: () => ({ status: 'idle' }),
  useNavigate: () => vi.fn(),
}))

import { AdminActionsMenu } from '../AdminActionsMenu'

const BASE_USER = {
  id: 'u-1',
  email: 'u1@example.com',
  displayName: 'Oleksiy Kovalenko',
  avatarUrl: null,
  avatarDocumentId: null,
  role: 'SENIOR',
  telegram: null,
  phone: null,
  techStack: [],
  paymentMethod: 'USDT_ERC20',
  walletUsdtErc20: null,
  walletUsdtLabel: null,
  bankUahRecipient: null,
  bankUahIban: null,
  bankUahRnokpp: null,
  bankUahBankName: null,
  seniorSharePercent: 26,
  dropSharePercent: null,
  legalFullName: null,
  registrationAddress: null,
  monthlySalary: null,
  salaryCurrency: 'USD',
  archivedAt: null,
  adminNote: null,
  createdAt: new Date(),
  personalEmail: null,
  personalContactVisible: false,
  personalEmailCanLogin: null,
} as unknown as UserProfileDto

function renderMenu(actions: ActionKey[], user = BASE_USER) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <AdminActionsMenu userId={BASE_USER.id} user={user} actions={actions} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('AdminActionsMenu — set-note / archive item text', () => {
  it('shows "Нотатка адміністратора" for the set-note action', async () => {
    renderMenu(['set-note'])
    const user = userEvent.setup()
    await user.click(screen.getByTestId('admin-actions-trigger'))
    expect(screen.getByRole('menuitem', { name: 'Нотатка адміністратора' })).toBeInTheDocument()
  })

  it('shows "Архівувати" for the archive action (not-yet-archived user)', async () => {
    renderMenu(['archive'])
    const user = userEvent.setup()
    await user.click(screen.getByTestId('admin-actions-trigger'))
    expect(screen.getByRole('menuitem', { name: 'Архівувати' })).toBeInTheDocument()
  })
})

// QA-LOW-2 of PR 1790: Esc in a dialog opened from the menu left focus on <body>.
describe('AdminActionsMenu: focus after a dialog', () => {
  it.each([
    ['set-note', 'Нотатка адміністратора'],
    ['archive', 'Архівувати'],
    ['change-personal-email', 'Додати особистий email'],
    ['edit-profile', 'Редагувати'],
  ] as const)('%s: Esc gives focus back to the "Actions" button', async (action, name) => {
    renderMenu([action], { ...BASE_USER, personalContactVisible: true })
    const user = userEvent.setup()
    await user.click(screen.getByTestId('admin-actions-trigger'))
    await user.click(screen.getByRole('menuitem', { name }))
    const role = action === 'archive' ? 'alertdialog' : 'dialog'
    const dialog = await screen.findByRole(role)
    // eslint-disable-next-line testing-library/no-node-access -- any field of the dialog may hold the focus
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole(role)).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('admin-actions-trigger')).toHaveFocus())
  })
})
