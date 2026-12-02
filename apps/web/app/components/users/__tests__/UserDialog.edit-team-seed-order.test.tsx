/**
 * PR #1571 QA-MED-1 — an untouched save of a SENIOR must not wipe his team's Telegram channel.
 *
 * The edit dialog seeds the team fields from `/teams?archived=all` (useTeamSelection) and
 * re-seeds the whole form from the full `/users/:id` profile (`form.reset`). When the teams
 * query resolved first, the later reset blanked the seeded channel, the payload builder saw
 * '' != seeded channel and sent `teamTelegramChannel: null`. The result must not depend on
 * which of the two queries resolves first.
 */
import {
  render as rtlRender,
  screen,
  waitFor,
  within,
  fireEvent,
  type RenderOptions,
} from '@testing-library/react'
import type { ReactElement } from 'react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { i18n } from '@lingui/core'
import type { UserProfileDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

function render(ui: ReactElement, options?: RenderOptions) {
  return rtlRender(ui, { wrapper: I18nTestProvider, ...options })
}

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'admin-1', role: 'ADMIN', displayName: 'Admin' } }),
}))

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>()
  return {
    ...actual,
    Link: ({ children, to }: { children?: React.ReactNode; to?: string }) => (
      <a href={to ?? '#'}>{children}</a>
    ),
    useNavigate: () => vi.fn(),
  }
})

const mockPatch = vi.fn()
vi.mock('@/lib/axios', () => ({
  api: {
    post: vi.fn(),
    patch: (...args: unknown[]) => mockPatch(...args),
    get: vi.fn().mockResolvedValue({ data: [] }),
  },
}))

vi.mock('@/components/user-profile/contract/useEmployeeContract', () => ({
  useEmployeeContract: vi.fn().mockReturnValue({ data: null, isLoading: false, error: null }),
  useSaveContractBody: vi.fn().mockReturnValue({ mutate: vi.fn(), isPending: false }),
  contractKeys: { detail: (id: string) => ['employee-contract', id] },
}))
vi.mock('@/components/user-profile/contract/ContractEditor', () => ({
  ContractEditor: () => <div data-testid="contract-editor-mock" />,
}))
vi.mock('@/components/user-profile/contract/ContractActionBar', () => ({
  ContractActionBar: () => <div data-testid="contract-action-bar-mock" />,
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

// Load state of the two queries the test resolves in either order.
const loaded = { teams: false, profile: false }

const seniorUser = {
  id: 'senior-1',
  email: 'senior@example.com',
  displayName: 'Синьйор Тест',
  role: 'SENIOR',
  avatarUrl: null,
  avatarDocumentId: null,
  telegram: null,
  phone: null,
  techStack: [],
  paymentMethod: 'USDT_ERC20',
  walletUsdtErc20: '0x1234567890123456789012345678901234567890',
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
} as unknown as UserProfileDto

const seniorTeam = {
  id: 'team-1',
  name: 'Team',
  type: 'REGULAR',
  archivedAt: null,
  telegramChannel: 'team_channel_x' as string | null,
  members: [
    { userId: 'senior-1', role: 'SENIOR', leftAt: null },
    { userId: 'hr-1', role: 'HR', leftAt: null },
  ],
}

// Stable references, as TanStack Query returns: a new array per render would re-run the seed effects forever.
const teamsWithChannel = [seniorTeam]
const teamsWithoutChannel = [{ ...seniorTeam, telegramChannel: null }]
let teamsData = teamsWithChannel
let teamsCached = false
const juniorUser = {
  ...seniorUser,
  id: 'junior-1',
  email: 'junior@example.com',
  role: 'JUNIOR',
  // Lets the promoted junior pass the SENIOR "one technical role" guard.
  technicalRoles: ['BACKEND_ENGINEER'],
} as unknown as UserProfileDto
const profiles: Record<string, UserProfileDto> = { 'senior-1': seniorUser, 'junior-1': juniorUser }

vi.mock('@/hooks/use-user-profile', () => ({
  useUser: (id: string | undefined) => ({
    data:
      loaded.profile && id
        ? { user: profiles[id], permissions: { tabs: [], actions: [], fields: {} }, data: {} }
        : undefined,
    isLoading: !loaded.profile,
    error: null,
  }),
}))

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  return {
    ...actual,
    // As in production: a disabled query fetches nothing but still returns what it cached.
    useQuery: ({ queryKey, enabled = true }: { queryKey: unknown[]; enabled?: boolean }) => {
      const isEditTeams =
        queryKey[0] === 'teams' && (queryKey[1] as { archived?: string })?.archived === 'all'
      if (isEditTeams && enabled && loaded.teams) teamsCached = true
      return {
        data: isEditTeams && teamsCached ? teamsData : undefined,
        isLoading: false,
        error: null,
      }
    },
    useQueryClient: vi.fn().mockReturnValue({
      invalidateQueries: vi.fn().mockResolvedValue(undefined),
    }),
    useMutation: vi
      .fn()
      .mockImplementation(
        ({ mutationFn }: { mutationFn: (data: unknown) => Promise<unknown> }) => ({
          mutate: vi.fn(async (data: unknown) => {
            await mutationFn(data)
          }),
          isPending: false,
        }),
      ),
  }
})

import { UserDialog } from '../UserDialog'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'

const onClose = vi.fn()

async function openWithLoadOrder(first: 'teams' | 'profile', laterRenders = 0) {
  const second = first === 'teams' ? 'profile' : 'teams'
  const view = render(<UserDialog mode="edit" user={seniorUser} onClose={onClose} />)
  loaded[first] = true
  view.rerender(<UserDialog mode="edit" user={seniorUser} onClose={onClose} />)
  loaded[second] = true
  view.rerender(<UserDialog mode="edit" user={seniorUser} onClose={onClose} />)
  // QA-M-1 (#1571): any later render of the untouched form (a parent re-render, the dialog's
  // second open) re-applies `useForm`'s defaultValues over the `form.reset` values.
  for (let i = 0; i < laterRenders; i++) {
    view.rerender(<UserDialog mode="edit" user={seniorUser} onClose={onClose} />)
  }
  return { view, channel: screen.getByPlaceholderText('team_channel') }
}

async function submitAndGetBody() {
  await userEvent.setup().click(screen.getByTestId('user-dialog-submit'))
  await waitFor(() => expect(mockPatch).toHaveBeenCalled())
  return (mockPatch.mock.calls[0] as [string, Record<string, unknown>])[1]
}

describe('UserDialog — SENIOR edit: team seed survives the profile re-seed (QA-MED-1)', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    vi.clearAllMocks()
    loaded.teams = false
    loaded.profile = false
    teamsData = teamsWithChannel
    teamsCached = false
    mockPatch.mockResolvedValue({ data: seniorUser })
  })

  it.each(['teams', 'profile'] as const)(
    'untouched save (%s query first) sends neither teamTelegramChannel nor hrIds',
    async (first) => {
      const { channel } = await openWithLoadOrder(first)
      const body = await submitAndGetBody()
      expect(body).not.toHaveProperty('teamTelegramChannel')
      expect(channel).toHaveValue('team_channel_x')
      expect(body).not.toHaveProperty('hrIds')
    },
  )

  it.each(['teams', 'profile'] as const)(
    'a changed channel (%s query first) is sent without the @',
    async (first) => {
      const { channel } = await openWithLoadOrder(first)
      fireEvent.change(channel, { target: { value: '@new_channel' } })
      fireEvent.blur(channel)
      const body = await submitAndGetBody()
      expect(body).toHaveProperty('teamTelegramChannel', 'new_channel')
      expect(body).not.toHaveProperty('hrIds')
    },
  )

  it.each(['teams', 'profile'] as const)(
    'a team without a channel (%s query first): untouched save leaves it unset',
    async (first) => {
      teamsData = teamsWithoutChannel
      const { channel } = await openWithLoadOrder(first)
      const body = await submitAndGetBody()
      expect(channel).toHaveValue('')
      expect(body).not.toHaveProperty('teamTelegramChannel')
    },
  )
  it.each(['teams', 'profile'] as const)(
    'untouched save after a later render (%s query first) still keeps the channel (QA-M-1)',
    async (first) => {
      const { channel } = await openWithLoadOrder(first, 2)
      expect(channel).toHaveValue('team_channel_x')
      const body = await submitAndGetBody()
      expect(body).not.toHaveProperty('teamTelegramChannel')
      expect(body).not.toHaveProperty('hrIds')
    },
  )

  it('both queries landing in one render: untouched save keeps the channel (QA-M-1)', async () => {
    const view = render(<UserDialog mode="edit" user={seniorUser} onClose={onClose} />)
    loaded.teams = true
    loaded.profile = true
    view.rerender(<UserDialog mode="edit" user={seniorUser} onClose={onClose} />)
    expect(screen.getByPlaceholderText('team_channel')).toHaveValue('team_channel_x')
    const body = await submitAndGetBody()
    expect(body).not.toHaveProperty('teamTelegramChannel')
    expect(body).not.toHaveProperty('hrIds')
  })

  it('the same dialog re-opened on a JUNIOR drops the senior seed (S4-3)', async () => {
    const user = userEvent.setup()
    const { view } = await openWithLoadOrder('teams')
    view.rerender(<UserDialog mode="edit" user={juniorUser} onClose={onClose} />)
    // The admin promotes the junior: the team fields appear, seeded from nothing.
    await user.click(screen.getByTestId('user-dialog-role-trigger'))
    const listbox = await screen.findByRole('listbox')
    await user.click(
      within(listbox).getByRole('option', { name: i18n._(ROLE_LABEL_MESSAGES.SENIOR) }),
    )
    expect(screen.getByPlaceholderText('team_channel')).toHaveValue('')
    const body = await submitAndGetBody()
    expect(body).not.toHaveProperty('teamTelegramChannel')
  })
})
