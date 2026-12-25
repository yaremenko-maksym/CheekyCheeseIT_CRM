/**
 * The create wizard on real queries and mutations: what may change while `POST /users` runs, and
 * what the wizard keeps after "Back". The sibling specs mock `useMutation`, so there a create is
 * never pending.
 */
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { UserProfileDto } from '@crm/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'admin-1', role: 'ADMIN', displayName: 'Admin' } }),
}))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children?: React.ReactNode }) => <a href="#">{children}</a>,
}))
vi.mock('../user-dialog/WizardStep2', () => ({ WizardStep2: () => null }))
const { get, post, patch, toastError } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  toastError: vi.fn(),
}))
vi.mock('@/lib/axios', () => ({ api: { get, post, patch } }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: toastError, info: vi.fn() } }))

import { UserDialog } from '../UserDialog'

const HR = '11111111-1111-4111-8111-111111111111'
const TEAM = '22222222-2222-4222-8222-222222222222'
const member = (userId: string, role: string) => ({ userId, role, displayName: role, leftAt: null })
const team = (...members: object[]) => ({
  id: TEAM,
  name: 'Drop Team',
  type: 'DROP',
  archivedAt: null,
  members: [member('drop-1', 'DROP'), ...members],
})
const answers: Record<string, unknown> = {}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
  Object.assign(answers, {
    '/users': [{ id: HR, role: 'HR', archivedAt: null, displayName: 'Hr One', email: 'hr@x.io' }],
    '/teams': [team()],
    '/projects': [],
  })
  get.mockImplementation((url: string) => Promise.resolve({ data: answers[url] ?? null }))
  patch.mockResolvedValue({ data: {} })
})
afterEach(() => onlineManager.setOnline(true))

function show(dialog: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: 0 } } })
  render(<QueryClientProvider client={client}>{dialog}</QueryClientProvider>, {
    wrapper: I18nTestProvider,
  })
  return client
}

/** `POST /users` that waits until the test answers it. */
function heldCreate() {
  const held = Promise.withResolvers<unknown>()
  post.mockReturnValueOnce(held.promise)
  return held
}

type User = ReturnType<typeof userEvent.setup>
const byId = (id: string) => screen.getByTestId(id)
const type = (id: string, value: string) => fireEvent.change(byId(id), { target: { value } })
const next = (user: User) => user.click(byId('wizard-next-btn'))
const step = (n: number) =>
  waitFor(() => expect(byId(`wizard-step-${n}`)).toHaveAttribute('data-state', 'active'))
async function back(user: User) {
  await step(2)
  await user.click(byId('wizard-back-btn'))
  await step(1)
}

async function fillJunior() {
  type('user-dialog-email', 'new@example.com')
  type('user-dialog-name', 'New Person')
  type('user-dialog-legal-full-name', 'New Legal Person')
  type('user-dialog-bank-recipient', 'Тестов Тест')
  type('user-dialog-bank-iban', 'UA123456789012345678901234567')
  type('user-dialog-bank-rnokpp', '1234567890')
  type('amount-currency-amount-input', '1000')
}

async function fillSenior(user: User) {
  type('user-dialog-email', 'new@example.com')
  type('user-dialog-name', 'New Person')
  type('user-dialog-legal-full-name', 'New Legal Person')
  await user.click(byId('user-dialog-role-trigger'))
  await user.click(
    within(await screen.findByRole('listbox')).getByRole('option', { name: 'Сеньйор' }),
  )
  await user.click(byId('roles-section-add-trigger'))
  await user.click(byId('roles-section-option-BACKEND_ENGINEER'))
  await user.keyboard('{Escape}')
  type('user-dialog-wallet', '0x1234567890abcdef1234567890abcdef12345678')
}

async function joinDropTeam(user: User) {
  await waitFor(() => expect(byId('user-dialog-team-mode-join-drop')).toBeEnabled())
  await user.click(byId('user-dialog-team-mode-join-drop'))
  await user.click(byId('user-dialog-drop-team-trigger'))
  await user.click(await screen.findByRole('option', { name: /Drop Team/ }))
}

const CREATED_NOTE = /Користувача вже створено/

describe('UserDialog — while the create is on its way', () => {
  it('the role stays, so the wizard goes on to the contract', async () => {
    const user = userEvent.setup()
    show(<UserDialog mode="create" open onClose={vi.fn()} />)
    await fillJunior()
    const create = heldCreate()
    await next(user)

    await waitFor(() => expect(byId('user-dialog-role-trigger')).toBeDisabled())
    for (const id of ['user-dialog-email', 'user-dialog-personal-email', 'user-locale-select']) {
      expect(byId(id)).toBeDisabled()
    }
    // There is no account yet.
    expect(screen.queryByText(CREATED_NOTE)).toBeNull()

    act(() => create.resolve({ data: { id: 'new-1', role: 'JUNIOR' } }))
    await back(user)
    expect(screen.getByText(CREATED_NOTE)).toBeInTheDocument()
    expect(byId('user-dialog-role-trigger')).toBeDisabled()
  })

  it('the team choice stays, so the later save sends no HR list to a joined team', async () => {
    const user = userEvent.setup()
    // Two, so that none is chosen for him: a joined team needs no HR from here.
    const hr = { role: 'HR', archivedAt: null }
    answers['/users'] = [
      { ...hr, id: HR, displayName: 'Hr One', email: 'hr1@x.io' },
      { ...hr, id: TEAM, displayName: 'Hr Two', email: 'hr2@x.io' },
    ]
    const client = show(<UserDialog mode="create" open onClose={vi.fn()} />)
    await fillSenior(user)
    await joinDropTeam(user)
    const create = heldCreate()
    await next(user)

    await waitFor(() => expect(byId('user-dialog-team-mode-create-new')).toBeDisabled())
    expect(byId('user-dialog-drop-team-trigger')).toBeDisabled()
    await user.click(byId('user-dialog-team-mode-create-new'))
    act(() => create.resolve({ data: { id: 'new-1', role: 'SENIOR' } }))
    await back(user)

    // CR-L-2: a refetch brings the team with the new senior in it, and it is still offered.
    answers['/teams'] = [team(member('new-1', 'SENIOR'), member(HR, 'HR'))]
    void client.refetchQueries({ queryKey: ['teams'] })
    await screen.findByText(/· HR: HR/)
    expect(byId('user-dialog-drop-team-trigger')).toHaveTextContent('Drop Team')
    await next(user)
    await waitFor(() => expect(patch).toHaveBeenCalledOnce())
    expect(post.mock.calls[0]?.[1]).toMatchObject({ teamMode: 'JOIN_DROP_TEAM', dropTeamId: TEAM })
    expect(patch.mock.calls[0]?.[1]).not.toHaveProperty('hrIds')
  })

  it('a failed create opens every field again', async () => {
    const user = userEvent.setup()
    show(<UserDialog mode="create" open onClose={vi.fn()} />)
    await fillSenior(user)
    await joinDropTeam(user)
    const create = heldCreate()
    await next(user)
    const locked = [
      'user-dialog-email',
      'user-dialog-personal-email',
      'user-dialog-role-trigger',
      'user-locale-select',
      'user-dialog-team-mode-create-new',
      'user-dialog-drop-team-trigger',
    ]
    await waitFor(() => locked.forEach((id) => expect(byId(id)).toBeDisabled()))

    act(() => create.reject(new Error('refused')))
    await waitFor(() => locked.forEach((id) => expect(byId(id)).toBeEnabled()))
    expect(screen.queryByText(CREATED_NOTE)).toBeNull()
  })
})

describe('UserDialog — the save after "Back"', () => {
  it('needs an HR for an own team, like the first one', async () => {
    const hr = { id: HR, role: 'HR', archivedAt: null, displayName: 'Hr One', email: 'hr@x.io' }
    answers['/users'] = [hr, { ...hr, id: TEAM, displayName: 'Hr Two' }]
    post.mockResolvedValue({ data: { id: 'new-1', role: 'SENIOR' } })
    const user = userEvent.setup()
    show(<UserDialog mode="create" open onClose={vi.fn()} />)
    await fillSenior(user)
    await user.click(byId('user-dialog-hr-add-trigger'))
    await user.click(await screen.findByTestId(`user-dialog-hr-option-${HR}`))
    await next(user)
    await back(user)

    await user.click(byId(`user-dialog-hr-remove-${HR}`))
    await next(user)
    const refusal = 'Виберіть щонайменше одного HR'
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(refusal))
    expect(screen.getByText(refusal)).toBeInTheDocument()
    expect(patch).not.toHaveBeenCalled()
  })
})

describe('UserDialog — edit, offline', () => {
  it('says that the profile did not load, and loads it after the reconnect', async () => {
    onlineManager.setOnline(false)
    const junior = { id: 'j-1', role: 'JUNIOR', displayName: 'Junior', email: 'j@x.io' }
    answers['/users/j-1'] = { user: junior }
    show(<UserDialog mode="edit" user={junior as UserProfileDto} onClose={vi.fn()} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Не вдалося завантажити профіль')
    expect(byId('user-dialog-submit')).toBeDisabled()
    expect(byId('user-dialog-submit')).toHaveTextContent('Зберегти')

    act(() => onlineManager.setOnline(true))
    await waitFor(() => expect(byId('user-dialog-submit')).toBeEnabled())
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
