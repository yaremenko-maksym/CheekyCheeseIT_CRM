/**
 * The profile of an archived person is only read, at every width: «Відновити з архіву» is all that
 * can be done with it. The same profile, not archived, is the control of every case.
 */
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Role } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const http = vi.hoisted(() => ({ get: vi.fn() }))
const device = vi.hoisted(() => ({ now: 'desktop' }))

vi.mock('@/lib/axios', () => ({ api: http }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'viewer', role: 'ADMIN' } }) }))
vi.mock('@/context/onboarding', () => ({
  useOnboardingGate: () => ({ isComplete: true, isError: false }),
}))
vi.mock('@/hooks/use-device-class', () => ({ useDeviceClass: () => device.now }))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<object>()),
  useBlocker: () => ({ status: 'idle' }),
  useNavigate: () => vi.fn(),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}))
vi.mock('../contract/ContractTab', () => ({
  ContractTab: ({ canEdit }: { canEdit: boolean }) => <p>{canEdit ? 'edits' : 'reads'}</p>,
}))

import { UserProfileShell } from '../UserProfileShell'

const PASSWORD = {
  id: 'c0000000-0000-4000-8000-000000000001',
  projectId: 'c0000000-0000-4000-8000-000000000002',
  label: 'Пошта',
  login: 'oleh',
  url: null,
  notes: null,
  createdAt: '2026-01-15T10:00:00.000Z',
  updatedAt: '2026-01-15T10:00:00.000Z',
}
const RESUME = { resume: null, canEdit: true, canConfirm: true }

async function open(role: Role, archivedAt: string | null, tab = 'overview') {
  const user = {
    id: 'target',
    role,
    displayName: 'Олег Ткач',
    email: 'oleh@example.com',
    phone: null,
    telegram: null,
    avatarUrl: null,
    avatarDocumentId: null,
    archivedAt,
    createdAt: '2026-01-15T10:00:00.000Z',
    personalEmail: 'own@example.com',
    personalEmailCanLogin: false,
    personalContactVisible: true,
    adminNote: 'Нотатка',
    monthlySalary: '1200.00',
    salaryCurrency: 'USD',
    seniorSharePercent: 26,
    dropSharePercent: null,
    techStack: ['React'],
    technicalRoles: [],
    paymentMethod: 'USDT_ERC20',
    walletUsdtErc20: `0x${'0'.repeat(40)}`,
    pendingSeniorShare: null,
  }
  const profile = {
    user,
    permissions: {
      tabs: ['overview', 'requisites', 'contract', 'resume'],
      actions: [
        'edit-profile',
        'change-salary',
        'change-requisites',
        'set-note',
        'archive',
        'resend-personal-invite',
        'change-personal-email',
      ],
      fields: { salary: true, techStack: true, requisites: true, projectCredentials: true },
    },
    data: { overview: { adminNote: user.adminNote } },
  }
  http.get.mockImplementation((url: string) => {
    if (url === '/users/target') return Promise.resolve({ data: profile })
    if (url.endsWith('/resume')) return Promise.resolve({ data: RESUME })
    return Promise.resolve({ data: url.includes('credentials') ? [PASSWORD] : [] })
  })
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <UserProfileShell mode="view" userId="target" tab={tab} onTabChange={vi.fn()} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  expect((await screen.findAllByText('Олег Ткач'))[0]).toBeInTheDocument()
}
const edits = () =>
  screen
    .queryAllByRole('button', { name: /змінити|редагувати|додати/i })
    .map((one) => one.getAttribute('aria-label') ?? one.textContent)

const ARCHIVED = '2026-03-05T10:00:00.000Z'

beforeEach(() => loadCatalog('uk'))

describe.each(['mobile', 'tablet', 'desktop'])('an archived person, %s', (now) => {
  beforeEach(() => void (device.now = now))

  it.each([
    [null, 4],
    [ARCHIVED, 0],
  ])('archived %s: %i edits on the overview, the passwords and the note stay', async (at, n) => {
    await open('JUNIOR', at)
    expect(await screen.findByText('Пошта')).toBeInTheDocument()
    expect(screen.getByText('Нотатка')).toBeInTheDocument()
    expect(edits()).toHaveLength(n)
  })

  it.each([
    [null, ['Змінити реквізити']],
    [ARCHIVED, []],
  ])('archived %s: the edits of the payout details are %j', async (at, expected) => {
    await open('JUNIOR', at, 'requisites')
    expect(screen.getByText('Спосіб виплати')).toBeInTheDocument()
    expect(edits()).toEqual(expected)
  })

  it.each([
    [null, 'edits'],
    [ARCHIVED, 'reads'],
  ])('archived %s: the contract %s', async (at, text) => {
    await open('JUNIOR', at, 'contract')
    expect(screen.getByText(text)).toBeInTheDocument()
  })

  it.each([
    [null, 1],
    [ARCHIVED, 0],
  ])('archived %s: %i ways to fill in the resume', async (at, n) => {
    await open('SENIOR', at, 'resume')
    expect(await screen.findByTestId('resume-tab')).toBeInTheDocument()
    expect(screen.queryAllByRole('button', { name: 'Заповнити вручну' })).toHaveLength(n)
  })
})

it.each([
  [
    null,
    [
      'Редагувати',
      'Надіслати запрошення знову',
      'Змінити особистий email',
      'Нотатка адміністратора',
      'Архівувати',
    ],
  ],
  [ARCHIVED, ['Відновити з архіву']],
])('archived %s: the menu of the profile is %j', async (at, expected) => {
  device.now = 'desktop'
  await open('SENIOR', at)
  await userEvent.setup().click(screen.getByRole('button', { name: 'Інші дії' }))
  expect(screen.getAllByRole('menuitem').map((one) => one.textContent)).toEqual(expected)
  expect(screen.queryAllByRole('separator')).toHaveLength(at ? 0 : 2)
})
