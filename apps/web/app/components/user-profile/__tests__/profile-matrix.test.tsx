/**
 * Who sees which part of whose profile: the viewer to target contract of Task 2.2, pinned on the
 * page as main draws it. `permissions` repeats what `UsersAccessService.getViewPermissions` answers
 * for the pair (its own specs hold that half); the table here is what the web makes of it. A redesign
 * may change how a block is found (`BLOCKS`), never a row of `MATRIX`.
 */
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActionKey, Role, TabKey } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const viewer = vi.hoisted(() => ({ id: 'viewer', role: 'ADMIN' }))
const http = vi.hoisted(() => ({ get: vi.fn() }))

vi.mock('@/lib/axios', () => ({ api: http }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: viewer }) }))
vi.mock('@/context/onboarding', () => ({
  useOnboardingGate: () => ({ isComplete: true, isError: false }),
}))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<object>()),
  useBlocker: () => ({ status: 'idle' }),
  useNavigate: () => vi.fn(),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}))

import { UserProfileShell } from '../UserProfileShell'

const EDITS: ActionKey[] = [
  'edit-profile',
  'change-role',
  'change-salary',
  'change-requisites',
  'set-note',
  'archive',
  'resend-personal-invite',
  'change-personal-email',
]
const ADMIN_TABS: TabKey[] = [
  'overview',
  'finance',
  'projects',
  'team',
  'requisites',
  'documents',
  'contract',
]
const OWN = ['paymentMethodKpi', 'registrationDate', 'techStack', 'requisites', 'personalContact']
const BY_ADMIN = [...OWN, 'adminNote']

type Row = {
  viewer: Role
  target: Role
  self?: boolean
  tabs: TabKey[]
  fields: string[]
  actions?: ActionKey[]
  /** The sections offered, in their order. */
  sections: string[]
  /** The blocks of the overview and the header, sorted. */
  blocks: string[]
}

const WORK = ['Огляд', 'Фінанси', 'Проєкти', 'Команда', 'Реквізити', 'Документи']
const MENU = ['Редагувати', 'Змінити особистий email', 'Нотатка адміністратора', 'Архівувати']

const MATRIX: Row[] = [
  {
    viewer: 'ADMIN',
    target: 'ADMIN',
    self: true,
    tabs: ADMIN_TABS.filter((one) => one !== 'contract'),
    fields: ['techStack', 'requisites', 'personalContact'],
    sections: ['Огляд', 'Реквізити', 'Сповіщення'],
    blocks: ['language', 'personal', 'stack', 'tos'],
  },
  {
    viewer: 'SENIOR',
    target: 'SENIOR',
    self: true,
    tabs: ['overview', 'projects', 'team', 'requisites', 'documents', 'finance', 'resume'],
    fields: [...OWN, 'share', 'sharePending'],
    sections: ['Огляд', 'Реквізити', 'Резюме', 'Сповіщення'],
    blocks: [
      'availability',
      'board',
      'language',
      'payMethod',
      'personal',
      'registered',
      'roles',
      'share',
      'tos',
    ],
  },
  ...(['JUNIOR', 'HR'] as const).map((role): Row => ({
    viewer: role,
    target: role,
    self: true,
    tabs:
      role === 'JUNIOR'
        ? ['overview', 'requisites']
        : ['overview', 'projects', 'team', 'requisites', 'documents', 'finance'],
    fields: [...OWN, 'salary'],
    sections: ['Огляд', 'Реквізити', 'Сповіщення'],
    // The API never tells a JUNIOR about the terms, not even his own.
    blocks: ['language', 'payMethod', 'personal', 'registered', 'salary', 'stack'].concat(
      role === 'JUNIOR' ? [] : 'tos',
    ),
  })),
  {
    viewer: 'DROP',
    target: 'DROP',
    self: true,
    tabs: ['overview', 'requisites'],
    fields: [...OWN, 'share', 'sharePending'],
    sections: ['Огляд', 'Реквізити', 'Сповіщення'],
    blocks: ['language', 'payMethod', 'personal', 'registered', 'share', 'stack', 'tos'],
  },
  {
    viewer: 'MANAGER',
    target: 'MANAGER',
    self: true,
    tabs: ['overview', 'requisites', 'contract'],
    fields: OWN,
    sections: ['Огляд', 'Реквізити', 'Сповіщення'],
    blocks: ['language', 'payMethod', 'personal', 'registered', 'stack', 'tos'],
  },
  {
    viewer: 'ADMIN',
    target: 'SENIOR',
    tabs: [...ADMIN_TABS, 'resume'],
    fields: [...BY_ADMIN, 'share', 'sharePending'],
    actions: EDITS,
    sections: [...WORK, 'Контракт', 'Резюме'],
    blocks: ['availability', 'board', 'note', 'payMethod', 'registered', 'roles', 'share', 'tos'],
  },
  {
    viewer: 'ADMIN',
    target: 'JUNIOR',
    tabs: ADMIN_TABS,
    fields: [...BY_ADMIN, 'salary', 'projectCredentials', 'editCredentials'],
    actions: EDITS,
    sections: [...WORK, 'Контракт'].map((one) => (one === 'Проєкти' ? 'Проєкт' : one)),
    blocks: ['note', 'passwords', 'payMethod', 'registered', 'salary', 'stack', 'tos'],
  },
  {
    viewer: 'ADMIN',
    target: 'HR',
    tabs: ADMIN_TABS,
    fields: [...BY_ADMIN, 'salary'],
    actions: EDITS,
    sections: [...WORK, 'Контракт'],
    blocks: ['note', 'payMethod', 'registered', 'salary', 'stack', 'tos'],
  },
  {
    viewer: 'ADMIN',
    target: 'DROP',
    tabs: ADMIN_TABS,
    fields: [...BY_ADMIN, 'share', 'sharePending'],
    actions: EDITS,
    sections: [...WORK, 'Контракт'],
    blocks: ['note', 'payMethod', 'registered', 'share', 'stack', 'tos'],
  },
  {
    viewer: 'ADMIN',
    target: 'ADMIN',
    tabs: ADMIN_TABS.filter((one) => one !== 'contract'),
    fields: [...BY_ADMIN, 'share', 'sharePending'],
    actions: EDITS,
    sections: WORK,
    blocks: ['note', 'payMethod', 'registered', 'share', 'stack', 'tos'],
  },
  {
    // The API lists the contract tab; the web takes it off, a MANAGER has none.
    viewer: 'ADMIN',
    target: 'MANAGER',
    tabs: ADMIN_TABS,
    fields: [...BY_ADMIN, 'managerShare'],
    actions: EDITS,
    sections: WORK,
    blocks: ['managerShare', 'note', 'payMethod', 'registered', 'stack', 'tos'],
  },
  {
    viewer: 'HR',
    target: 'SENIOR',
    tabs: ['overview', 'projects', 'team', 'interviews', 'resume'],
    fields: ['techStack', 'registrationDate'],
    sections: ['Огляд', 'Проєкти', 'Команда', 'Співбесіди', 'Резюме'],
    blocks: ['board', 'registered', 'roles'],
  },
  {
    viewer: 'HR',
    target: 'JUNIOR',
    tabs: ['overview', 'projects', 'team'],
    fields: ['techStack', 'registrationDate', 'projectCredentials', 'editCredentials'],
    sections: ['Огляд', 'Проєкт', 'Команда'],
    blocks: ['passwords', 'registered', 'stack'],
  },
  {
    viewer: 'HR',
    target: 'DROP',
    tabs: ['overview', 'projects', 'team'],
    fields: ['techStack', 'registrationDate'],
    sections: ['Огляд', 'Проєкти', 'Команда'],
    blocks: ['registered', 'stack'],
  },
  {
    viewer: 'HR',
    target: 'HR',
    tabs: ['overview', 'team'],
    fields: ['techStack', 'registrationDate'],
    sections: ['Огляд', 'Команда'],
    blocks: ['registered', 'stack'],
  },
  {
    // The API sends him the admin note; the page has never drawn it, and still does not.
    viewer: 'MANAGER',
    target: 'SENIOR',
    tabs: ['overview', 'finance', 'documents', 'contract', 'resume'],
    fields: ['techStack', 'registrationDate', 'adminNote', 'contractWrite'],
    actions: ['archive'],
    sections: ['Огляд', 'Фінанси', 'Документи', 'Контракт', 'Резюме'],
    blocks: ['availability', 'board', 'registered', 'roles'],
  },
  {
    viewer: 'MANAGER',
    target: 'JUNIOR',
    tabs: ['overview', 'finance', 'documents', 'contract'],
    fields: ['techStack', 'registrationDate', 'adminNote'],
    sections: ['Огляд', 'Фінанси', 'Документи', 'Контракт'],
    blocks: ['registered', 'stack'],
  },
]

const text = (words: string | RegExp) => () => screen.queryAllByText(words).length > 0
/** How each block is found on the page. */
const BLOCKS: Record<string, () => boolean> = {
  availability: text('Доступність'),
  board: text('Дошка співбесід'),
  language: text('Мова інтерфейсу'),
  managerShare: text('Частка чистого прибутку'),
  note: text('Нотатка адміністратора'),
  passwords: text('Паролі проєкту'),
  payMethod: text('Спосіб виплати'),
  personal: () => screen.queryByTestId('profile-edit-contacts') !== null,
  registered: text(/Дата реєстрації/),
  roles: text('Технічні ролі'),
  salary: text('Зарплата'),
  share: text('Частка'),
  stack: () => screen.queryByTestId('profile-tech-stack') !== null,
  tos: text('Умови використання'),
}
const SECTIONS = [...WORK, 'Проєкт', 'Співбесіди', 'Контракт', 'Резюме', 'Сповіщення']
const sections = () =>
  screen
    .getAllByRole('button')
    .map((one) => one.textContent ?? '')
    .filter((one) => SECTIONS.includes(one))

const NOTE = 'Лише для адміністраторів'

/** What the API answers for the pair. */
function answer(row: Row, id: string) {
  const may = (field: string) => row.fields.includes(field)
  const user = {
    id,
    role: row.target,
    displayName: 'Олег Ткач',
    email: 'oleh@example.com',
    phone: '+380671234567',
    telegram: 'oleh_tkach',
    avatarUrl: null,
    avatarDocumentId: null,
    archivedAt: null,
    createdAt: '2026-01-15T10:00:00.000Z',
    personalEmail: may('personalContact') ? 'own@example.com' : null,
    personalEmailCanLogin: may('personalContact') ? true : null,
    personalContactVisible: may('personalContact'),
    adminNote: may('adminNote') ? NOTE : null,
    monthlySalary: may('salary') ? '1200.00' : null,
    salaryCurrency: may('salary') ? 'USD' : null,
    seniorSharePercent: may('share') ? 26 : 0,
    dropSharePercent: may('share') && row.target === 'DROP' ? 5 : null,
    techStack: ['React'],
    technicalRoles: row.target === 'SENIOR' ? ['BACKEND_ENGINEER'] : [],
    paymentMethod: may('requisites') ? 'USDT_ERC20' : null,
    walletUsdtErc20: may('requisites') ? `0x${'0'.repeat(40)}` : null,
    pendingSeniorShare: null,
    ...(may('managerShare') && { managerSharePercent: 40 }),
  }
  return {
    user,
    permissions: {
      tabs: row.tabs,
      actions: row.actions ?? [],
      fields: Object.fromEntries(row.fields.map((one) => [one, true])),
    },
    data: { overview: { adminNote: user.adminNote, tosAcceptedAt: null, tosVersion: null } },
  }
}

async function open(row: Row, tab = 'overview') {
  viewer.role = row.viewer
  const id = row.self ? viewer.id : 'target'
  http.get.mockImplementation((url: string) =>
    /^\/users\/(me|target)$/.test(url)
      ? Promise.resolve({ data: answer(row, id) })
      : url.endsWith('/availability')
        ? Promise.resolve({ data: { availability: 'BUSY', availableFrom: null } })
        : Promise.resolve({ data: [] }),
  )
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <UserProfileShell
        mode={row.self ? 'self' : 'view'}
        userId={id}
        tab={tab}
        onTabChange={vi.fn()}
      />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  expect(await screen.findByRole('heading', { name: 'Олег Ткач' })).toBeInTheDocument()
}

beforeEach(() => loadCatalog('uk'))
afterEach(cleanup)

describe('the profile, viewer by target', () => {
  describe.each(
    MATRIX.map((row) => [`${row.viewer} ${row.self ? 'self' : `on ${row.target}`}`, row] as const),
  )('%s', (_, row) => {
    it('has these sections and these blocks', async () => {
      await open(row)
      expect(sections()).toEqual(row.sections)
      const seen = Object.keys(BLOCKS).filter((block) => BLOCKS[block]!())
      expect(seen).toEqual(row.blocks)
    })

    it('has these actions', async () => {
      await open(row)
      const button = screen.queryByRole('button', { name: /дії/i })
      expect(button !== null).toBe((row.actions ?? []).length > 0)
      if (button) await userEvent.setup().click(button)
      expect(screen.queryAllByRole('menuitem').map((one) => one.textContent)).toEqual(
        row.actions === EDITS ? MENU : row.actions ? ['Архівувати'] : [],
      )
    })

    it('offers «Змінити» only where a save is allowed', async () => {
      await open(row)
      const offers = ['contacts', 'money', 'work'].filter((group) =>
        screen.queryByTestId(`profile-edit-${group}`),
      )
      const edits = row.actions === EDITS
      expect(offers).toEqual([
        ...(row.self ? ['contacts'] : []),
        ...(edits && screen.queryByTestId('profile-money') ? ['money'] : []),
        ...((edits || row.self) && screen.queryByTestId('profile-work') ? ['work'] : []),
      ])
    })

    it('shows the admin note to an ADMIN only', async () => {
      await open(row)
      expect(screen.queryByText(NOTE) !== null).toBe(row.blocks.includes('note'))
    })
  })
})

describe('payout details', () => {
  const shown = MATRIX.filter((row) => row.sections.includes('Реквізити'))
  it.each(shown.map((row) => [row.viewer, row.self ? 'self' : row.target, row] as const))(
    '%s on %s: the owner and whoever may edit him change them',
    async (_, __, row) => {
      await open(row, 'requisites')
      expect(screen.queryByTestId('profile-edit-requisites') !== null).toBe(
        row.self === true || row.actions === EDITS,
      )
    },
  )
})
