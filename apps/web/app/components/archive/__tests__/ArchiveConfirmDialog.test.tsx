/**
 * ArchiveConfirmDialog (`components/archive/`) — the generic
 * user/team/project archive-confirmation dialog used by
 * `AdminActionsMenu.tsx` (projects/users/team pages).
 *
 * task-i18n-stage3a (Task 1), Step 6, fix-round 1 (FR-4). This directory
 * had ZERO tests for this file at all before this round — the previous
 * round's mutation-gate follow-up found 20 surviving mutants + 13
 * no-coverage lines on a scoped `mutation:changed` run, entirely because
 * nothing exercised `renderImpactText`'s seven role/entity branches or the
 * dialog's own title/confirm-label/expected-name logic. Mirrors the
 * coverage depth already established for the two sibling archive dialogs
 * (`components/users/ArchiveConfirmDialog.tsx`,
 * `components/user-profile/admin-actions/ArchiveUserDialog.tsx`).
 *
 * Text assertions below match the copy-review round-1 fixes on this same
 * PR (#700, review 5262646217): «сеньйор» not «синьйор» (COPY-H-2),
 * «джуніор» not «джун»/raw `JUNIOR` enum (COPY-M-7/M-8), the team-branch
 * tautology fix "В архів підуть:" not "При архівації будуть архівовані:"
 * (COPY-M-13), and the reworded loading/no-dependencies copy (COPY-M-11).
 */

import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { said } from '@/test/feedback'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { clearSnackbars } from '@/lib/undo-toast'

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
    patch: vi.fn(),
  },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

import { api } from '@/lib/axios'
import { toast } from 'sonner'
import { ArchiveConfirmDialog } from '../ArchiveConfirmDialog'

beforeEach(async () => {
  vi.clearAllMocks()
  clearSnackbars()
  await loadCatalog('uk')
})

function renderDialog(
  props: Partial<Parameters<typeof ArchiveConfirmDialog>[0]> & {
    entityType: 'user' | 'team' | 'project'
    entityId: string
    entityName: string
  },
  onClose = vi.fn(),
) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const utils = render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <ArchiveConfirmDialog onClose={onClose} {...props} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  return { ...utils, queryClient: qc, onClose }
}

function mockGet(data: unknown) {
  ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({ data })
}

describe('ArchiveConfirmDialog — fetch + loading', () => {
  it('fetches archive-impact from the endpoint matching entityType', async () => {
    mockGet({ type: 'project', activeMembersCount: 0 })
    renderDialog({ entityType: 'project', entityId: 'p-1', entityName: 'Alpha' })

    await screen.findByRole('dialog')
    expect(api.get).toHaveBeenCalledWith('/projects/p-1/archive-impact')
  })

  it('shows a loading skeleton (not the impact text) while the query is pending', async () => {
    ;(api.get as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}))
    renderDialog({ entityType: 'user', entityId: 'u-1', entityName: 'Oleksiy' })

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByText(/піде в архів/)).not.toBeInTheDocument()
    // Input + footer buttons render regardless of the impact query state.
    expect(screen.getByTestId('archive-confirm-input')).toBeInTheDocument()
    expect(screen.getByTestId('archive-confirm-submit')).toBeInTheDocument()
  })

  it.each([
    [
      'the reason of a refusal',
      {
        response: {
          data: { statusCode: 403, code: 'MANAGER_TEAM_OUT_OF_SCOPE', message: 'English fallback' },
        },
      },
      'Це не ваша команда',
    ],
    [
      'a general text without a reason',
      new Error('500'),
      'Не вдалося порахувати наслідки архівації',
    ],
  ])('a failed impact shows %s and offers no confirm', async (_case, error, expected) => {
    ;(api.get as ReturnType<typeof vi.fn>).mockRejectedValue(error)
    renderDialog({ entityType: 'team', entityId: 't-1', entityName: 'Gamma' })

    expect((await screen.findByRole('alert')).textContent).toBe(expected)
    expect(screen.queryByText('Рахуємо, що зміниться')).not.toBeInTheDocument()
    expect(screen.queryByText(/Для підтвердження введіть/)).not.toBeInTheDocument()
    expect(screen.queryByTestId('archive-confirm-input')).not.toBeInTheDocument()
    expect(screen.queryByTestId('archive-confirm-submit')).not.toBeInTheDocument()
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription('Підтвердження архівації.')
  })

  it('a refused reload takes the confirm away, although old numbers are still in the cache', async () => {
    mockGet({ type: 'project', activeMembersCount: 4 })
    const { queryClient } = renderDialog({
      entityType: 'project',
      entityId: 'p-1',
      entityName: 'Project X',
    })
    await screen.findByText(/Для підтвердження введіть/)

    ;(api.get as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('500'))
    await act(() => queryClient.invalidateQueries())

    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText(/Для підтвердження введіть/)).not.toBeInTheDocument()
    expect(screen.queryByTestId('archive-confirm-input')).not.toBeInTheDocument()
    expect(screen.queryByTestId('archive-confirm-submit')).not.toBeInTheDocument()
  })

  it('before the impact answers there is no name to type and no confirm', async () => {
    ;(api.get as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}))
    const user = userEvent.setup()
    renderDialog({ entityType: 'team', entityId: 't-1', entityName: 'Gamma' })

    await user.type(await screen.findByTestId('archive-confirm-input'), 'Gamma')
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(
      'Підтвердження архівації. Введіть ім’я для підтвердження дії.',
    )
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText(/Для підтвердження введіть/)).not.toBeInTheDocument()
    expect(screen.getByTestId('archive-confirm-submit')).toBeDisabled()
  })
})

// task-i18n-stage3b (Task 2 / PR2), Step 2: the seven user-role branches
// this dialog used to own (SENIOR+DROP pair-cascade, HR, JUNIOR,
// ADMIN, both no-team sub-cases) moved verbatim into
// `components/archive/UserArchiveImpact.tsx` — that file's own test suite
// (`archive/__tests__/UserArchiveImpact.test.tsx`) now owns per-role/locale
// text coverage. What THIS dialog still needs its own test for is only the
// delegation itself: entityType='user' renders `<UserArchiveImpact>` with
// the right `entityName`/`impact` props, picked out by its stable testids.
describe('ArchiveConfirmDialog — renderImpactText: user delegates to UserArchiveImpact', () => {
  it('user/SENIOR (with team) renders via UserArchiveImpact — testid + name + team text present', async () => {
    mockGet({
      type: 'user',
      role: 'SENIOR',
      teamName: 'Alpha Team',
      projectsCount: 2,
      projectNames: ['Project A', 'Project B'],
      hrAccountantsOnTeam: 3,
      juniorsAffected: 4,
    })
    renderDialog({ entityType: 'user', entityId: 'u-1', entityName: 'Oleksiy Kovalenko' })

    const dialog = await screen.findByRole('dialog')
    const block = await within(dialog).findByTestId('archive-warning-senior')
    expect(within(block).getByTestId('archive-confirm-user-name')).toHaveTextContent(
      'Oleksiy Kovalenko',
    )
    expect(block.textContent).toContain('Alpha Team')
  })

  it('user/HR renders via UserArchiveImpact — testid archive-warning-hr', async () => {
    mockGet({ type: 'user', role: 'HR', teamsCount: 5 })
    renderDialog({ entityType: 'user', entityId: 'u-1', entityName: 'Nina' })

    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByTestId('archive-warning-hr')).toBeInTheDocument()
  })

  it('user/ADMIN renders via UserArchiveImpact — testid archive-warning-admin', async () => {
    mockGet({ type: 'user', role: 'ADMIN' })
    renderDialog({ entityType: 'user', entityId: 'u-1', entityName: 'Root Admin' })

    const dialog = await screen.findByRole('dialog')
    const block = await within(dialog).findByTestId('archive-warning-admin')
    expect(block.textContent).toContain('Root Admin')
  })
})

describe('ArchiveConfirmDialog — renderImpactText: team (SENIOR default vs DROP)', () => {
  it('legacy SENIOR team (teamType absent): uses seniorName, says that the name is missing', async () => {
    mockGet({
      type: 'team',
      isPaired: true,
      teamName: 'Beta Team',
      seniorName: '',
      projectsCount: 1,
      membersAffected: 2,
    })
    renderDialog({ entityType: 'team', entityId: 't-1', entityName: 'Beta Team' })

    const dialog = await screen.findByRole('dialog')
    await screen.findByText(/і її сеньйор/)
    const text = dialog.textContent ?? ''
    expect(text).toContain('Beta Team')
    expect(text).toContain('(ім’я не вказано)')
    expect(text).not.toContain('дроп')
    // COPY-M-13: no more "При архівації будуть архівовані" tautology.
    expect(text).toContain('В архів підуть')
    expect(text).not.toContain('При архівації будуть архівовані')
    // `{' '}` boundaries: "сеньйор" -> seniorName/fallback, block1 -> block2.
    expect(text).toContain('сеньйор (ім’я не вказано): це пов’язана пара')
    expect(text).toContain('стосується. Це еквівалентно')
    // MUT-1 (fix-round 2): the `</Trans>{' '}<Trans>` boundary itself
    // (legacy-SENIOR branch's own copy of the same block1→block2 join —
    // a SEPARATE source line from the pair-cascade one above).
    expect(text).toContain('). 2 HR у команді залишаються активними учасниками')
    expect(text).toContain('Архівація їх не стосується')
    // The closing "equivalent to archiving the senior" sentence repeats the fallback.
    expect(text).toContain('Це еквівалентно архівації сеньйора (ім’я не вказано).')
  })

  it('legacy SENIOR team with a senior name: both sentences name the senior', async () => {
    mockGet({
      type: 'team',
      isPaired: true,
      teamName: 'Beta Team',
      seniorName: 'Ihor Senior',
      projectsCount: 1,
      membersAffected: 2,
    })
    renderDialog({ entityType: 'team', entityId: 't-1', entityName: 'Beta Team' })

    const dialog = await screen.findByRole('dialog')
    await screen.findByText(/і її сеньйор/)
    const text = dialog.textContent ?? ''
    expect(text).toContain('Це еквівалентно архівації сеньйора Ihor Senior.')
  })

  it('DROP team: uses dropName (trimmed), NOT the senior word (no cross-read of ROLE_RU.SENIOR)', async () => {
    mockGet({
      type: 'team',
      isPaired: true,
      teamName: 'Gamma Team',
      seniorName: 'Ihor Senior',
      teamType: 'DROP',
      dropName: '  Dmytro Drop  ',
      projectsCount: 2,
      membersAffected: 1,
      seniorWillBeDetached: true,
    })
    renderDialog({ entityType: 'team', entityId: 't-2', entityName: 'Gamma Team' })

    const dialog = await screen.findByRole('dialog')
    await screen.findByText(/і її дроп/)
    const text = dialog.textContent ?? ''
    expect(text).toContain('Dmytro Drop')
    expect(text).toContain('профіль')
    expect(text).toContain('дропа')
    expect(text).toContain('В архів підуть')
    expect(text).toContain(
      'Активного сеньйора буде від’єднано від команди без архівації: Ihor Senior.',
    )
    // `{' '}` boundaries: "дроп" -> dropName, block1 -> block2.
    expect(text).toContain('дроп Dmytro Drop')
    expect(text).toContain('стосується. Активного сеньйора')
    // MUT-1 (fix-round 2): the `</Trans>{' '}<Trans>` boundary itself,
    // right after block1's closing ").").
    expect(text).toContain(
      '). Профіль і команду можна відновити з архіву, а проєкти відновлюються окремо. 1 HR у команді залишається активним учасником',
    )
    expect(text).toContain('Архівація його не стосується')
  })

  it('DROP team: seniorWillBeDetached=false renders the "немає" branch, not the detach sentence', async () => {
    mockGet({
      type: 'team',
      isPaired: true,
      teamName: 'Gamma Team',
      seniorName: '',
      teamType: 'DROP',
      dropName: 'Dmytro Drop',
      projectsCount: 0,
      membersAffected: 0,
      seniorWillBeDetached: false,
    })
    renderDialog({ entityType: 'team', entityId: 't-2', entityName: 'Gamma Team' })

    const dialog = await screen.findByRole('dialog')
    await screen.findByText(/і її дроп/)
    const text = dialog.textContent ?? ''
    expect(text).toContain('Активного сеньйора в команді немає')
    expect(text).not.toContain('від’єднано')
    expect(text).toContain('стосується. Активного сеньйора')
  })

  it('DROP team: seniorWillBeDetached=true with NO seniorName says so', async () => {
    // Pins the fallback for a missing name — every
    // other seniorWillBeDetached=true test in this file provides a
    // non-empty seniorName, so that branch had zero coverage.
    mockGet({
      type: 'team',
      isPaired: true,
      teamName: 'Gamma Team',
      seniorName: '',
      teamType: 'DROP',
      dropName: 'Dmytro Drop',
      projectsCount: 0,
      membersAffected: 0,
      seniorWillBeDetached: true,
    })
    renderDialog({ entityType: 'team', entityId: 't-2', entityName: 'Gamma Team' })

    const dialog = await screen.findByRole('dialog')
    await screen.findByText(/і її дроп/)
    const text = dialog.textContent ?? ''
    expect(text).toContain(
      'Активного сеньйора буде від’єднано від команди без архівації: (ім’я не вказано).',
    )
  })

  it('DROP team: a blank drop name counts as no drop', async () => {
    mockGet({
      type: 'team',
      isPaired: true,
      teamName: 'Gamma Team',
      seniorName: '',
      teamType: 'DROP',
      dropName: '  ',
      projectsCount: 0,
      membersAffected: 5,
    })
    renderDialog({ entityType: 'team', entityId: 't-2', entityName: 'Gamma Team' })

    const dialog = await screen.findByRole('dialog')
    await within(dialog).findByText(/В архів піде тільки/)
    expect(dialog.textContent).toContain('відновити команду з архіву не можна. 5 HR у команді')
    expect(dialog.textContent).toContain('не стосується. Активного сеньйора в команді немає.')
    expect(dialog.textContent).not.toContain('і її дроп')
  })
})

describe('ArchiveConfirmDialog — a team whose name starts with the word "команда"', () => {
  it.each([
    ['with a drop', 'Dmytro Drop', 'Команда Гама і її дроп Dmytro Drop: це пов’язана пара'],
    ['without a drop', undefined, 'В архів піде тільки Команда Гама: активного дропа'],
  ])('%s: the word stands once', async (_case, dropName, expected) => {
    mockGet({
      type: 'team',
      isPaired: true,
      teamName: 'Команда Гама',
      seniorName: '',
      teamType: 'DROP',
      dropName,
      projectsCount: 0,
      membersAffected: 0,
    })
    renderDialog({ entityType: 'team', entityId: 't-2', entityName: 'Команда Гама' })

    const dialog = await screen.findByRole('dialog')
    await screen.findByText(/Для підтвердження введіть/)
    expect(dialog.textContent).toContain(expected)
    expect(dialog.textContent).not.toMatch(/команда команда/i)
  })
})

describe('ArchiveConfirmDialog — renderImpactText: project', () => {
  it('a long name without spaces wraps inside the dialog', async () => {
    mockGet({ type: 'project', activeMembersCount: 0 })
    renderDialog({ entityType: 'project', entityId: 'p-1', entityName: 'x'.repeat(120) })
    // happy-dom runs no layout, so check the class that wraps the word.
    expect((await screen.findByRole('dialog')).innerHTML).toContain('text-sm break-words')
  })

  it('project: activeMembersCount pluralizes, clarifies senior/team are NOT archived', async () => {
    mockGet({ type: 'project', activeMembersCount: 4 })
    renderDialog({ entityType: 'project', entityId: 'p-1', entityName: 'Project X' })

    const dialog = await screen.findByRole('dialog')
    await screen.findByText(/піде в архів/)
    const text = dialog.textContent ?? ''
    expect(text).toContain('Project X')
    // few-form (4): "4 активних джуніорів" — mod10 4 is few per uk plural
    // rules; genitive form matches the JUNIOR-role pattern in
    // UserArchiveImpact.tsx (COPY-H-3 fix round A).
    expect(text).toContain('4 активних джуніорів')
    expect(text).toContain('не')
    expect(text).toContain('в архів не підуть')
    // `{' '}` boundaries: "відв’язано" -> count -> ". Сеньйор".
    expect(text).toContain('буде відв’язано 4 активних джуніорів')
    // COPY-H-2: the standalone capitalized "Синьйор" sentence-opener in
    // this branch was missed by the first (lowercase-only) sweep.
    expect(text).toContain('Сеньйор і команда')
    expect(text).not.toContain('Синьйор')
  })
})

describe('ArchiveConfirmDialog — pending-transactions list gating', () => {
  it('renders ArchivePendingTransactionsList for user impact', async () => {
    mockGet({
      type: 'user',
      role: 'ADMIN',
      pendingTransactions: [
        {
          id: 'tx-1',
          type: 'SALARY',
          salaryMonth: '2026-08',
          txDate: null,
          amount: '100.00',
          currency: 'USD',
        },
      ],
    })
    renderDialog({ entityType: 'user', entityId: 'u-1', entityName: 'Root' })

    await screen.findByRole('dialog')
    expect(await screen.findByTestId('archive-pending-transactions-warning')).toBeInTheDocument()
  })

  it('does NOT render the list for project impact (project schema has no pendingTransactions field)', async () => {
    mockGet({ type: 'project', activeMembersCount: 0 })
    renderDialog({ entityType: 'project', entityId: 'p-1', entityName: 'Project X' })

    await screen.findByRole('dialog')
    await screen.findByText(/піде в архів/)
    expect(screen.queryByTestId('archive-pending-transactions-warning')).not.toBeInTheDocument()
  })
})

describe('ArchiveConfirmDialog — title + confirm-input label per entity/team-variant', () => {
  it('user: title is "Архівувати користувача", label is "ім\'я"', async () => {
    mockGet({ type: 'user', role: 'ADMIN' })
    renderDialog({ entityType: 'user', entityId: 'u-1', entityName: 'Root' })

    const dialog = await screen.findByRole('dialog')
    await screen.findByText(/Для підтвердження введіть/)
    expect(within(dialog).getByText('Архівувати користувача')).toBeInTheDocument()
    expect(dialog.textContent ?? '').toContain('Для підтвердження введіть ім’я:')
  })

  it('project: title is "Архівувати проєкт", label is "назву проєкту"', async () => {
    mockGet({ type: 'project', activeMembersCount: 0 })
    renderDialog({ entityType: 'project', entityId: 'p-1', entityName: 'Project X' })

    const dialog = await screen.findByRole('dialog')
    await screen.findByText(/Для підтвердження введіть/)
    expect(within(dialog).getByText('Архівувати проєкт')).toBeInTheDocument()
    expect(dialog.textContent ?? '').toContain('Для підтвердження введіть назву проєкту:')
  })

  it('team (SENIOR default): title is "Архівувати команду", label is "ім\'я сеньйора"', async () => {
    mockGet({
      type: 'team',
      isPaired: true,
      teamName: 'Beta',
      seniorName: 'Ihor Senior',
      projectsCount: 0,
      membersAffected: 0,
    })
    renderDialog({ entityType: 'team', entityId: 't-1', entityName: 'Beta' })

    const dialog = await screen.findByRole('dialog')
    await screen.findByText(/Для підтвердження введіть/)
    expect(within(dialog).getByText('Архівувати команду')).toBeInTheDocument()
    expect(dialog.textContent ?? '').toContain('Для підтвердження введіть ім’я сеньйора:')
  })

  it('team (DROP variant): title is "Архівувати команду дропа", label is "ім\'я дропа"', async () => {
    mockGet({
      type: 'team',
      isPaired: true,
      teamName: 'Gamma',
      seniorName: '',
      teamType: 'DROP',
      dropName: 'Dmytro Drop',
      projectsCount: 0,
      membersAffected: 0,
    })
    renderDialog({ entityType: 'team', entityId: 't-2', entityName: 'Gamma' })

    const dialog = await screen.findByRole('dialog')
    await screen.findByText(/Для підтвердження введіть/)
    expect(within(dialog).getByText('Архівувати команду дропа')).toBeInTheDocument()
    expect(dialog.textContent ?? '').toContain('Для підтвердження введіть ім’я дропа:')
  })
})

describe('ArchiveConfirmDialog — expected/matches + confirm flow', () => {
  it('confirmName prop overrides the computed expected name', async () => {
    mockGet({ type: 'user', role: 'ADMIN' })
    const user = userEvent.setup()
    renderDialog({
      entityType: 'user',
      entityId: 'u-1',
      entityName: 'Root Admin',
      confirmName: 'custom-confirm-token',
    })

    const submit = await screen.findByTestId('archive-confirm-submit')
    const input = screen.getByTestId('archive-confirm-input')
    await user.type(input, 'Root Admin')
    expect(submit).toBeDisabled()

    await user.clear(input)
    await user.type(input, 'custom-confirm-token')
    expect(submit).toBeEnabled()
  })

  it('team DROP: typed value must match dropName (not seniorName / not entityName)', async () => {
    mockGet({
      type: 'team',
      isPaired: true,
      teamName: 'Gamma',
      seniorName: 'Ihor Senior',
      teamType: 'DROP',
      dropName: 'Dmytro Drop',
      projectsCount: 0,
      membersAffected: 0,
    })
    const user = userEvent.setup()
    renderDialog({ entityType: 'team', entityId: 't-2', entityName: 'Gamma' })

    const submit = await screen.findByTestId('archive-confirm-submit')
    const input = screen.getByTestId('archive-confirm-input')
    await user.type(input, 'Ihor Senior')
    expect(submit).toBeDisabled()

    await user.clear(input)
    await user.type(input, 'Dmytro Drop')
    expect(submit).toBeEnabled()
  })

  it.each([
    ['without a drop', {}],
    ['with a blank drop name', { dropName: '   ' }],
  ])(
    'a drop team %s: the text says so, the team name confirms, the toast names the team only',
    async (_case, drop) => {
      mockGet({
        type: 'team',
        isPaired: true,
        teamName: 'Gamma',
        seniorName: 'Ihor',
        ...drop,
        teamType: 'DROP',
        seniorWillBeDetached: true,
        projectsCount: 0,
        membersAffected: 0,
      })
      ;(api.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} })
      const user = userEvent.setup()
      renderDialog({ entityType: 'team', entityId: 't-2', entityName: 'Gamma' })

      const dialog = await screen.findByRole('dialog')
      await within(dialog).findByText(/В архів піде тільки/)
      expect(dialog.textContent).toContain(
        'В архів піде тільки Gamma: активного дропа в команді немає. Без дропа відновити команду з архіву не можна.',
      )
      expect(dialog.textContent).not.toContain('і її дроп')
      expect(dialog.textContent).toContain('Активного сеньйора буде від’єднано')
      expect(dialog.textContent).toContain('Для підтвердження введіть назву команди: Gamma')

      await user.type(screen.getByTestId('archive-confirm-input'), 'Gamma')
      await user.click(screen.getByTestId('archive-confirm-submit'))
      await vi.waitFor(() => expect(said()).toEqual(['Команду архівовано']))
    },
  )

  it('typed value is trimmed before comparing to expected', async () => {
    mockGet({ type: 'user', role: 'ADMIN' })
    const user = userEvent.setup()
    renderDialog({ entityType: 'user', entityId: 'u-1', entityName: 'Root Admin' })

    const submit = await screen.findByTestId('archive-confirm-submit')
    const input = screen.getByTestId('archive-confirm-input')
    await user.type(input, '  Root Admin  ')
    expect(submit).toBeEnabled()
  })

  it('Скасувати closes without calling DELETE', async () => {
    mockGet({ type: 'user', role: 'ADMIN' })
    const user = userEvent.setup()
    const { onClose } = renderDialog({
      entityType: 'user',
      entityId: 'u-1',
      entityName: 'Root Admin',
    })

    await screen.findByRole('dialog')
    await user.click(screen.getByRole('button', { name: 'Скасувати' }))

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(api.delete).not.toHaveBeenCalled()
  })

  it('Архівувати (submit) calls DELETE on the matching entity and then onClose', async () => {
    mockGet({ type: 'user', role: 'ADMIN' })
    ;(api.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} })
    const user = userEvent.setup()
    const { onClose } = renderDialog({
      entityType: 'user',
      entityId: 'u-42',
      entityName: 'Root Admin',
    })

    const input = await screen.findByTestId('archive-confirm-input')
    await user.type(input, 'Root Admin')
    const submit = screen.getByTestId('archive-confirm-submit')
    expect(submit).toBeEnabled()
    await user.click(submit)

    expect(api.delete).toHaveBeenCalledWith('/users/u-42')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  // An uncaught rejection fails the Vitest run by itself, with no assertion here.
  it('two clicks before the next render send one DELETE and close the dialog', async () => {
    mockGet({ type: 'project', activeMembersCount: 0 })
    ;(api.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} })
    const user = userEvent.setup()
    const { onClose } = renderDialog({
      entityType: 'project',
      entityId: 'p-1',
      entityName: 'Apollo',
    })

    await user.type(await screen.findByPlaceholderText('Apollo'), 'Apollo')
    const submit = screen.getByTestId('archive-confirm-submit')
    act(() => {
      submit.click()
      submit.click()
    })

    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(api.delete).toHaveBeenCalledTimes(1)
  })

  it('a refused archive shows the reason once and keeps the dialog open', async () => {
    mockGet({ type: 'project', activeMembersCount: 0 })
    ;(api.delete as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: {
        data: { statusCode: 400, code: 'PROJECT_ALREADY_ARCHIVED', message: 'English fallback' },
      },
    })
    const user = userEvent.setup()
    const { onClose } = renderDialog({
      entityType: 'project',
      entityId: 'p-1',
      entityName: 'Apollo',
    })

    await user.type(await screen.findByTestId('archive-confirm-input'), 'Apollo')
    const submit = screen.getByTestId('archive-confirm-submit')
    await user.click(submit)

    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('Проєкт уже заархівовано'))
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(submit).toBeEnabled()

    await user.click(submit)
    await vi.waitFor(() => expect(api.delete).toHaveBeenCalledTimes(2))
  })

  it('a refused archive keeps the focus on the button and can be sent again', async () => {
    mockGet({ type: 'project', activeMembersCount: 0 })
    let refuse!: (reason: Error) => void
    ;(api.delete as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(new Promise((_resolve, reject) => (refuse = reject)))
      .mockResolvedValue({ data: {} })
    const user = userEvent.setup()
    renderDialog({ entityType: 'project', entityId: 'p-1', entityName: 'Apollo' })

    await user.type(await screen.findByTestId('archive-confirm-input'), 'Apollo')
    const submit = screen.getByTestId('archive-confirm-submit')
    expect(submit).not.toHaveAttribute('aria-disabled')
    await user.click(submit)
    await vi.waitFor(() => expect(submit).toHaveAttribute('aria-disabled', 'true'))
    // A browser drops the focus of a `disabled` button to <body>; jsdom does not, so check the mechanism.
    expect(submit).not.toBeDisabled()
    expect(submit).toHaveClass('aria-disabled:cursor-not-allowed', 'aria-disabled:opacity-50')
    // The busy button takes the second click of a double one itself: nothing behind it gets it.
    expect(submit).not.toHaveClass('aria-disabled:pointer-events-none')
    await user.click(submit)
    expect(api.delete).toHaveBeenCalledOnce()

    refuse(new Error('500'))
    await vi.waitFor(() => expect(submit).not.toHaveAttribute('aria-disabled'))
    expect(submit).toHaveFocus()
    await user.click(submit)
    await vi.waitFor(() => expect(api.delete).toHaveBeenCalledTimes(2))
  })

  it.each([
    ['DROP', { dropName: 'Dmytro Drop' }, 'Dmytro Drop', 'Команду та дропа архівовано'],
    ['SENIOR', {}, 'Ihor Senior', 'Команду та сеньйора архівовано'],
  ])(
    'a %s team: the success text names who was archived with it',
    async (teamType, extra, name, expected) => {
      mockGet({
        type: 'team',
        isPaired: true,
        teamName: 'Gamma Team',
        seniorName: 'Ihor Senior',
        teamType,
        projectsCount: 0,
        membersAffected: 0,
        seniorWillBeDetached: false,
        ...extra,
      })
      ;(api.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} })
      const user = userEvent.setup()
      renderDialog({ entityType: 'team', entityId: 't-2', entityName: 'Gamma Team' })

      // The sentence over the field is its name.
      const field = await screen.findByRole('textbox', { name: /^Для підтвердження введіть/ })
      await user.type(field, name)
      await user.click(screen.getByTestId('archive-confirm-submit'))

      await vi.waitFor(() => expect(said()).toEqual([expected]))
    },
  )
})
