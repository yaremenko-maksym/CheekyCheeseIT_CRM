/**
 * The create wizard on real queries and mutations: what may change while `POST /users` runs. The
 * redesigned wizard sends one POST at its end and holds the whole form meanwhile, so main's cases of
 * a second save after "Back" have nothing to test: there is no such save.
 */
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { UserProfileDto } from '@crm/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/context/auth', () => ({
  isStillSignedInAs: () => Promise.resolve(true),
  useAuth: () => ({ user: { id: 'admin-1', role: 'ADMIN', displayName: 'Admin' } }),
}))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children?: React.ReactNode }) => <a href="#">{children}</a>,
  useBlocker: () => ({ status: 'idle' }),
  useNavigate: () => vi.fn(),
}))
const { get, post, patch, toastError } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  toastError: vi.fn(),
}))
vi.mock('@/lib/axios', () => ({ api: { get, post, patch } }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: toastError, info: vi.fn() } }))

import { UserDialog } from '../UserDialog'
import { submitCreate } from './form-actions'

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

/** Tries to change the form behind the running create. */
async function change(user: User) {
  await user.type(byId('user-dialog-email'), 'x')
  await user.click(byId('user-dialog-role-trigger'))
  expect(screen.queryByRole('listbox')).toBeNull()
}

describe('UserDialog — while the create is on its way', () => {
  it('nothing in the form changes, and the result names who was sent', async () => {
    const user = userEvent.setup()
    show(<UserDialog mode="create" open onClose={vi.fn()} />)
    await fillJunior()
    const create = heldCreate()
    await submitCreate(user)

    await waitFor(() => expect(byId('form-fields')).toHaveAttribute('aria-disabled', 'true'))
    await change(user)
    expect(byId('user-dialog-email')).toHaveValue('new@example.com')
    expect(byId('wizard-back-btn')).toHaveAttribute('aria-disabled', 'true')

    await act(async () => create.resolve({ data: { id: 'new-1', role: 'JUNIOR' } }))
    expect(await screen.findByTestId('user-create-done')).toBeInTheDocument()
    expect(screen.getByRole('dialog')).toHaveTextContent('new@example.com')
    // The account is there: no field of it stands open behind the result.
    expect(screen.queryByTestId('form-fields')).toBeNull()
  })

  it('the team choice stays, and a joined team gets no HR list', async () => {
    const user = userEvent.setup()
    // Two, so that none is chosen for him: a joined team needs no HR from here.
    const hr = { role: 'HR', archivedAt: null }
    answers['/users'] = [
      { ...hr, id: HR, displayName: 'Hr One', email: 'hr1@x.io' },
      { ...hr, id: TEAM, displayName: 'Hr Two', email: 'hr2@x.io' },
    ]
    show(<UserDialog mode="create" open onClose={vi.fn()} />)
    await fillSenior(user)
    await joinDropTeam(user)
    heldCreate()
    await submitCreate(user)

    await waitFor(() => expect(byId('form-fields')).toHaveAttribute('aria-disabled', 'true'))
    await user.click(byId('user-dialog-team-mode-create-new'))
    expect(byId('user-dialog-drop-team-trigger')).toHaveTextContent('Drop Team')
    expect(post.mock.calls[0]?.[1]).toMatchObject({ teamMode: 'JOIN_DROP_TEAM', dropTeamId: TEAM })
    expect(post.mock.calls[0]?.[1].hrIds ?? []).toEqual([])
  })

  it('a failed create opens every field again', async () => {
    const user = userEvent.setup()
    show(<UserDialog mode="create" open onClose={vi.fn()} />)
    await fillJunior()
    const create = heldCreate()
    await submitCreate(user)
    await waitFor(() => expect(byId('form-fields')).toHaveAttribute('aria-disabled', 'true'))

    await act(async () => create.reject({ response: { status: 403, data: {} } }))
    expect(await screen.findByTestId('user-create-failed')).toBeInTheDocument()
    expect(byId('form-fields')).not.toHaveAttribute('aria-disabled')
    expect(byId('form-fields')).toBeEnabled()
    type('user-dialog-email', 'other@example.com')
    expect(byId('user-dialog-email')).toHaveValue('other@example.com')
  })
})

describe('UserDialog — edit, offline', () => {
  it('says that the profile did not load, and loads it after the reconnect', async () => {
    onlineManager.setOnline(false)
    const junior = { id: 'j-1', role: 'JUNIOR', displayName: 'Junior', email: 'j@x.io' }
    answers['/users/j-1'] = { user: junior }
    show(<UserDialog mode="edit" user={junior as UserProfileDto} onClose={vi.fn()} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Не вдалося завантажити профіль')
    expect(byId('user-dialog-submit')).toHaveAttribute('aria-disabled', 'true')
    // Typed meanwhile: it stays when the profile comes.
    type('user-dialog-name', 'Typed Offline')

    act(() => onlineManager.setOnline(true))
    await waitFor(() => expect(byId('user-dialog-submit')).not.toHaveAttribute('aria-disabled'))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(byId('user-dialog-name')).toHaveValue('Typed Offline')
  })
})
