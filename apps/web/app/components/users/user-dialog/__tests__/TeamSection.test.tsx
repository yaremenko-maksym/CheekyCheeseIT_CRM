/**
 * Characterization tests for `TeamSection` after it moved out of `UserDialog.tsx`
 * verbatim. SECURITY-SENSITIVE (RBAC team assignment): pins which role/mode
 * renders which sub-block (DROP create, SENIOR create/edit incl. the
 * CREATE_NEW / JOIN_DROP_TEAM split, JUNIOR create/edit, no section for the
 * rest), the HR wiring, the vacant-drop-team picker and the JUNIOR
 * project lists through a real TanStack form.
 */
import { render as rtlRender, screen, fireEvent, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useForm } from '@tanstack/react-form'
import type { ReactElement } from 'react'
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { ProjectDto, TeamDto, UserProfileDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { TeamSection } from '../TeamSection'

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>()
  return {
    ...actual,
    Link: ({
      children,
      to,
      onClick,
    }: {
      children?: React.ReactNode
      to?: string
      onClick?: () => void
    }) => (
      <a href={to ?? '#'} onClick={onClick}>
        {children}
      </a>
    ),
  }
})

function render(ui: ReactElement) {
  return rtlRender(ui, { wrapper: I18nTestProvider })
}

const hr = (id: string, displayName: string) =>
  ({
    id,
    displayName,
    avatarUrl: null,
    email: `${id}@x.io`,
    role: 'HR',
  }) as unknown as UserProfileDto
const HR_A = hr('hr-a', 'Hanna HR')
const HR_B = hr('hr-b', 'Hlib HR')

const dropTeam = (id: string, name: string, withDrop: boolean, hrs: string[]): TeamDto =>
  ({
    id,
    name,
    type: 'DROP',
    members: [
      ...(withDrop
        ? [{ userId: 'd1', role: 'DROP', leftAt: null, displayName: 'Dmytro Drop' }]
        : []),
      ...hrs.map((h, i) => ({ userId: `h${i}`, role: 'HR', leftAt: null, displayName: h })),
      { userId: 'x', role: 'HR', leftAt: '2026-01-01', displayName: 'Left HR' },
    ],
  }) as unknown as TeamDto

const project = (id: string, name: string, companyName: string): ProjectDto =>
  ({ id, name, companyName, members: [] }) as unknown as ProjectDto

interface Overrides {
  defaults?: Partial<{
    dropTeamId: string
  }>
  role?: string
  teamMode?: string
  isCreate?: boolean
  accountCreated?: boolean
  hrUsers?: UserProfileDto[]
  selectedHrIds?: string[]
  hrError?: string
  vacantDropTeams?: TeamDto[]
  availableJuniorProjects?: ProjectDto[]
  juniorActiveProjects?: ProjectDto[]
}

interface Spies {
  handleHrChange: Mock<(next: string[]) => void>
  onClose: Mock<() => void>
}

function Harness({ o = {}, spies }: { o?: Overrides; spies: Spies }) {
  const form = useForm({
    defaultValues: {
      role: o.role ?? 'SENIOR',
      teamMode: o.teamMode ?? 'CREATE_NEW',
      dropTeamId: '',
      projectId: '',
      ...o.defaults,
    },
  })
  const isCreate = o.isCreate ?? true
  return (
    <>
      <TeamSection
        form={form}
        isCreate={isCreate}
        accountCreated={o.accountCreated}
        isEdit={!isCreate}
        hrUsers={o.hrUsers ?? [HR_A, HR_B]}
        selectedHrIds={o.selectedHrIds ?? []}
        handleHrChange={spies.handleHrChange}
        hrError={o.hrError}
        vacantDropTeams={o.vacantDropTeams ?? []}
        availableJuniorProjects={o.availableJuniorProjects ?? []}
        juniorActiveProjects={o.juniorActiveProjects ?? []}
        onClose={spies.onClose}
      />
      <button
        type="button"
        data-testid="act-validate"
        onClick={() => void form.validateAllFields('blur')}
      />
      <button
        type="button"
        data-testid="act-set-drop"
        onClick={() => form.setFieldValue('dropTeamId', 't1')}
      />
      <button
        type="button"
        data-testid="act-clear-drop"
        onClick={() => form.setFieldValue('dropTeamId', '')}
      />
      {(['dropTeamId'] as const).map((name) => (
        <button
          key={name}
          type="button"
          data-testid={`act-untouch-${name}`}
          onClick={() => form.setFieldMeta(name, (m) => ({ ...m, isTouched: false }))}
        />
      ))}
      <form.Subscribe selector={(s) => s.values}>
        {(v) => <output data-testid="values">{JSON.stringify(v)}</output>}
      </form.Subscribe>
    </>
  )
}

function setup(o: Overrides = {}) {
  const spies: Spies = {
    handleHrChange: vi.fn<(next: string[]) => void>(),
    onClose: vi.fn<() => void>(),
  }
  render(<Harness o={o} spies={spies} />)
  return spies
}

function values() {
  return JSON.parse(screen.getByTestId('values').textContent ?? '{}') as Record<string, unknown>
}

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('TeamSection — role gating', () => {
  // manager-role plan PR 2: a MANAGER is created with no team (create dialog treats him generically)
  it.each(['ADMIN', 'HR', 'MANAGER'])('%s renders no team section', (role) => {
    setup({ role })
    expect(screen.queryByRole('heading')).not.toBeInTheDocument()
    expect(screen.queryByTestId('user-dialog-hr-multiselect')).not.toBeInTheDocument()
  })

  it('DROP in edit mode renders no team section (role lock, PATCH path)', () => {
    setup({ role: 'DROP', isCreate: false })
    expect(screen.queryByRole('heading')).not.toBeInTheDocument()
    expect(screen.queryByTestId('user-dialog-hr-multiselect')).not.toBeInTheDocument()
  })
})

describe('TeamSection — DROP (create)', () => {
  it('renders the drop-team heading, and the HR picker (no accountant picker)', () => {
    setup({ role: 'DROP' })
    expect(screen.getByRole('heading', { name: 'Команда дропа' })).toBeInTheDocument()
    expect(screen.getByTestId('user-dialog-hr-multiselect')).toBeInTheDocument()
    expect(screen.queryByText('Бухгалтер')).not.toBeInTheDocument()
    // No senior-only controls on the drop flow.
    expect(screen.queryByTestId('user-dialog-team-mode')).not.toBeInTheDocument()
  })

  it('HR is marked required and shows the inline hrError', () => {
    setup({ role: 'DROP', hrError: 'Оберіть мінімум одного HR' })
    expect(screen.getByText('Оберіть мінімум одного HR')).toBeInTheDocument()
    expect(screen.getByText('*')).toBeInTheDocument()
  })

  it('shows no hrError text when none is set', () => {
    setup({ role: 'DROP' })
    expect(screen.queryByText('Оберіть мінімум одного HR')).not.toBeInTheDocument()
  })

  it('removing a selected HR forwards the remaining ids to handleHrChange', () => {
    const spies = setup({ role: 'DROP', selectedHrIds: ['hr-a', 'hr-b'] })
    fireEvent.click(screen.getByTestId('user-dialog-hr-remove-hr-a'))
    expect(spies.handleHrChange).toHaveBeenCalledWith(['hr-b'])
  })

  it('a single HR in the system is locked (onlyHr): no remove button', () => {
    setup({ role: 'DROP', hrUsers: [HR_A], selectedHrIds: ['hr-a'] })
    expect(screen.getByTestId('user-dialog-hr-chip-hr-a')).toBeInTheDocument()
    expect(screen.queryByTestId('user-dialog-hr-remove-hr-a')).not.toBeInTheDocument()
  })

  it('two HRs in the system are removable (onlyHr false)', () => {
    setup({ role: 'DROP', selectedHrIds: ['hr-a'] })
    expect(screen.getByTestId('user-dialog-hr-remove-hr-a')).toBeInTheDocument()
  })
})

describe('TeamSection — SENIOR', () => {
  it('create: shows the team-mode picker with the senior heading', () => {
    setup()
    expect(screen.getByRole('heading', { name: 'Команда' })).toBeInTheDocument()
    expect(screen.getByTestId('user-dialog-team-mode')).toBeInTheDocument()
    expect(screen.getByTestId('user-dialog-team-mode-create-new')).toBeInTheDocument()
    expect(screen.getByTestId('user-dialog-team-mode-join-drop')).toBeInTheDocument()
  })

  it('edit: no team-mode picker, legacy HR control', () => {
    setup({ isCreate: false })
    expect(screen.queryByTestId('user-dialog-team-mode')).not.toBeInTheDocument()
    expect(screen.getByTestId('user-dialog-hr-multiselect')).toBeInTheDocument()
    expect(screen.queryByTestId('user-dialog-drop-team-trigger')).not.toBeInTheDocument()
  })

  it('edit: HR is not marked required', () => {
    setup({ isCreate: false })
    expect(screen.queryByText('*')).not.toBeInTheDocument()
  })

  it('create + CREATE_NEW: HR is required and shows hrError', () => {
    setup({ hrError: 'Оберіть мінімум одного HR' })
    expect(screen.getByText('Оберіть мінімум одного HR')).toBeInTheDocument()
    // team-mode field + HR field are both required in create
    expect(screen.getAllByText('*')).toHaveLength(2)
    expect(screen.queryByTestId('user-dialog-drop-team-trigger')).not.toBeInTheDocument()
  })

  it('CREATE_NEW: removing HR forwards to the parent handler', () => {
    const spies = setup({ selectedHrIds: ['hr-a', 'hr-b'] })
    fireEvent.click(screen.getByTestId('user-dialog-hr-remove-hr-b'))
    expect(spies.handleHrChange).toHaveBeenCalledWith(['hr-a'])
  })

  it('CREATE_NEW: a single HR is locked', () => {
    setup({ hrUsers: [HR_A], selectedHrIds: ['hr-a'] })
    expect(screen.queryByTestId('user-dialog-hr-remove-hr-a')).not.toBeInTheDocument()
  })

  it('JOIN radio is disabled and says so when there are no vacant drop-teams', () => {
    setup()
    expect(screen.getByTestId('user-dialog-team-mode-join-drop')).toBeDisabled()
    expect(screen.getByText('Немає команд дропа без активного сеньйора.')).toBeInTheDocument()
  })

  it('JOIN radio is enabled and pluralises the vacant count', () => {
    setup({ vacantDropTeams: [dropTeam('t1', 'Alpha', true, ['H1'])] })
    expect(screen.getByTestId('user-dialog-team-mode-join-drop')).toBeEnabled()
    expect(screen.getByText('1 команда доступна.')).toBeInTheDocument()
    expect(screen.queryByText('Немає команд дропа без активного сеньйора.')).not.toBeInTheDocument()
  })

  it('JOIN radio pluralises few / many', () => {
    setup({
      vacantDropTeams: [
        dropTeam('t1', 'A', true, []),
        dropTeam('t2', 'B', true, []),
        dropTeam('t3', 'C', true, []),
      ],
    })
    expect(screen.getByText('3 команди доступні.')).toBeInTheDocument()
  })

  it('picking JOIN_DROP_TEAM swaps HR for the drop-team picker', async () => {
    const user = userEvent.setup()
    setup({ vacantDropTeams: [dropTeam('t1', 'Alpha', true, ['H1'])] })
    await user.click(screen.getByTestId('user-dialog-team-mode-join-drop'))
    await waitFor(() => expect(values().teamMode).toBe('JOIN_DROP_TEAM'))
    expect(screen.getByTestId('user-dialog-drop-team-trigger')).toBeInTheDocument()
    expect(screen.queryByTestId('user-dialog-hr-multiselect')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('user-dialog-team-mode-create-new'))
    await waitFor(() => expect(values().teamMode).toBe('CREATE_NEW'))
    expect(screen.getByTestId('user-dialog-hr-multiselect')).toBeInTheDocument()
  })

  it('JOIN_DROP_TEAM + no vacant teams: shows the empty hint, no select', () => {
    setup({ teamMode: 'JOIN_DROP_TEAM' })
    expect(
      screen.getByText(
        'Немає команд дропа без активного сеньйора. Створіть дропа або оберіть «Створити свою команду».',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('user-dialog-drop-team-trigger')).not.toBeInTheDocument()
  })

  it('JOIN_DROP_TEAM: lists vacant teams with active drop + active HRs and writes dropTeamId', async () => {
    const user = userEvent.setup()
    setup({
      teamMode: 'JOIN_DROP_TEAM',
      vacantDropTeams: [
        dropTeam('t1', 'Alpha', true, ['Hanna', 'Hlib']),
        dropTeam('t2', 'Beta', false, []),
      ],
    })
    await user.click(screen.getByTestId('user-dialog-drop-team-trigger'))
    const listbox = await screen.findByRole('listbox')
    const alpha = within(listbox).getByRole('option', { name: /Alpha/ })
    expect(alpha).toHaveTextContent('Dmytro Drop · HR: Hanna, Hlib')
    expect(alpha).not.toHaveTextContent('Left HR')
    const beta = within(listbox).getByRole('option', { name: /Beta/ })
    expect(beta).toHaveTextContent('Дропа не призначено')
    expect(beta).not.toHaveTextContent('HR:')
    await user.click(alpha)
    await waitFor(() => expect(values().dropTeamId).toBe('t1'))
  })
})

describe('TeamSection — JUNIOR', () => {
  it('create: lists eligible projects and writes projectId; "none" resets it', async () => {
    const user = userEvent.setup()
    setup({
      role: 'JUNIOR',
      availableJuniorProjects: [project('p1', 'Website', 'Acme'), project('p2', 'App', 'Beta')],
    })
    expect(screen.getByRole('heading', { name: 'Команда' })).toBeInTheDocument()
    expect(screen.getByText('Проєкт')).toBeInTheDocument()
    expect(screen.getByText('Можна прикріпити пізніше в розділі «Проєкти»')).toBeInTheDocument()
    await user.click(screen.getByRole('combobox'))
    const listbox = await screen.findByRole('listbox')
    expect(within(listbox).getByRole('option', { name: 'Acme — Website' })).toBeInTheDocument()
    expect(within(listbox).getByRole('option', { name: 'Beta — App' })).toBeInTheDocument()
    await user.click(within(listbox).getByRole('option', { name: 'Acme — Website' }))
    await waitFor(() => expect(values().projectId).toBe('p1'))
    await user.click(screen.getByRole('combobox'))
    await user.click(await screen.findByRole('option', { name: '— не обрано —' }))
    await waitFor(() => expect(values().projectId).toBe(''))
  })

  it('create: placeholder shows "— не обрано —" while nothing is chosen', () => {
    setup({ role: 'JUNIOR', availableJuniorProjects: [project('p1', 'Website', 'Acme')] })
    expect(screen.getByRole('combobox')).toHaveTextContent('— не обрано —')
  })

  it('create: no eligible projects shows the empty hint instead of a select', () => {
    setup({ role: 'JUNIOR' })
    expect(screen.getByText('Немає проєктів без активного джуніора')).toBeInTheDocument()
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
  })

  it('create: ignores juniorActiveProjects (edit-only data)', () => {
    setup({
      role: 'JUNIOR',
      juniorActiveProjects: [project('p9', 'Hidden', 'Nope')],
    })
    expect(screen.queryByText('Nope — Hidden')).not.toBeInTheDocument()
    expect(screen.queryByTestId('user-dialog-junior-projects')).not.toBeInTheDocument()
  })

  it('edit: shows active projects as badges and the manage link, no select', () => {
    setup({
      role: 'JUNIOR',
      isCreate: false,
      availableJuniorProjects: [project('p1', 'Website', 'Acme')],
      juniorActiveProjects: [project('p9', 'Portal', 'Gamma')],
    })
    expect(screen.getByText('Активні проєкти')).toBeInTheDocument()
    expect(screen.getByTestId('user-dialog-junior-projects')).toHaveTextContent('Gamma — Portal')
    expect(screen.queryByText('Acme — Website')).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    expect(screen.queryByText('Немає активних проєктів')).not.toBeInTheDocument()
    const link = screen.getByRole('link', { name: 'Керувати в розділі «Проєкти» →' })
    expect(link).toHaveAttribute('href', '/projects')
  })

  it('edit: empty active projects shows the empty hint, still offers the link', () => {
    const spies = setup({ role: 'JUNIOR', isCreate: false })
    expect(screen.getByText('Немає активних проєктів')).toBeInTheDocument()
    expect(screen.queryByTestId('user-dialog-junior-projects')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('link', { name: 'Керувати в розділі «Проєкти» →' }))
    expect(spies.onClose).toHaveBeenCalledTimes(1)
  })
})

const DROP_TEAM_ERR = 'Оберіть команду дропа'

describe('TeamSection — JOIN_DROP_TEAM picker', () => {
  const teams = [dropTeam('t1', 'Alpha', true, ['Hanna'])]

  it('shows the field label and the placeholder while nothing is chosen', () => {
    setup({ teamMode: 'JOIN_DROP_TEAM', vacantDropTeams: teams })
    expect(screen.getByText('Команда дропа')).toBeInTheDocument()
    // team-mode field + drop-team field are both required in create
    expect(screen.getAllByText('*')).toHaveLength(2)
    expect(screen.getByTestId('user-dialog-drop-team-trigger')).toHaveTextContent(
      '— оберіть команду дропа —',
    )
  })

  it('shows the chosen team in the trigger and marks it selected in the list', async () => {
    const user = userEvent.setup()
    setup({ teamMode: 'JOIN_DROP_TEAM', vacantDropTeams: teams })
    fireEvent.click(screen.getByTestId('act-set-drop'))
    const trigger = screen.getByTestId('user-dialog-drop-team-trigger')
    await waitFor(() => expect(trigger).toHaveTextContent('Alpha'))
    expect(trigger).not.toHaveTextContent('— оберіть команду дропа —')
    await user.click(trigger)
    expect(await screen.findByRole('option', { name: /Alpha/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  it('the drop is the member with role DROP who has not left; HRs are only active HRs', async () => {
    const user = userEvent.setup()
    const team = {
      id: 't1',
      name: 'Alpha',
      type: 'DROP',
      members: [
        { userId: 'h0', role: 'HR', leftAt: null, displayName: 'First HR' },
        { userId: 'd0', role: 'DROP', leftAt: '2026-01-01', displayName: 'Old Drop' },
        { userId: 'd1', role: 'DROP', leftAt: null, displayName: 'Current Drop' },
      ],
    } as unknown as TeamDto
    setup({ teamMode: 'JOIN_DROP_TEAM', vacantDropTeams: [team] })
    await user.click(screen.getByTestId('user-dialog-drop-team-trigger'))
    const option = await screen.findByRole('option', { name: /Alpha/ })
    expect(option).toHaveTextContent('AlphaCurrent Drop · HR: First HR')
    expect(option).not.toHaveTextContent('Old Drop')
  })

  it('a team whose only DROP left shows "no drop assigned"; no HRs → no HR suffix', async () => {
    const user = userEvent.setup()
    const team = {
      id: 't1',
      name: 'Alpha',
      type: 'DROP',
      members: [{ userId: 'd0', role: 'DROP', leftAt: '2026-01-01', displayName: 'Old Drop' }],
    } as unknown as TeamDto
    setup({ teamMode: 'JOIN_DROP_TEAM', vacantDropTeams: [team] })
    await user.click(screen.getByTestId('user-dialog-drop-team-trigger'))
    const option = await screen.findByRole('option', { name: /Alpha/ })
    expect(option).toHaveTextContent(/^AlphaДропа не призначено$/)
  })

  it('required error: a pristine validate is silent', async () => {
    setup({ teamMode: 'JOIN_DROP_TEAM', vacantDropTeams: teams })
    fireEvent.click(screen.getByTestId('act-validate'))
    await new Promise((r) => setTimeout(r, 30))
    expect(screen.queryByText(DROP_TEAM_ERR)).not.toBeInTheDocument()
  })

  it('required error: a pristine validate leaves no stale error once the field is later edited', async () => {
    setup({ teamMode: 'JOIN_DROP_TEAM', vacantDropTeams: teams })
    fireEvent.click(screen.getByTestId('act-validate'))
    await new Promise((r) => setTimeout(r, 30))
    fireEvent.click(screen.getByTestId('act-set-drop'))
    fireEvent.click(screen.getByTestId('act-clear-drop'))
    expect(screen.queryByText(DROP_TEAM_ERR)).not.toBeInTheDocument()
  })

  it('required error: dirty + emptied + validated shows the message, hidden when untouched', async () => {
    setup({ teamMode: 'JOIN_DROP_TEAM', vacantDropTeams: teams })
    fireEvent.click(screen.getByTestId('act-set-drop'))
    fireEvent.click(screen.getByTestId('act-clear-drop'))
    fireEvent.click(screen.getByTestId('act-validate'))
    expect(await screen.findByText(DROP_TEAM_ERR)).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('act-untouch-dropTeamId'))
    expect(screen.queryByText(DROP_TEAM_ERR)).not.toBeInTheDocument()
  })

  it('a chosen team raises no required error when validated', async () => {
    setup({ teamMode: 'JOIN_DROP_TEAM', vacantDropTeams: teams })
    fireEvent.click(screen.getByTestId('act-set-drop'))
    fireEvent.click(screen.getByTestId('act-validate'))
    await new Promise((r) => setTimeout(r, 30))
    expect(screen.queryByText(DROP_TEAM_ERR)).not.toBeInTheDocument()
  })
})

describe('TeamSection — team-mode radio styling', () => {
  // The radio card styling lives on the wrapping <label>; no accessible query reaches it.
  const label = (testId: string) =>
    // eslint-disable-next-line testing-library/no-node-access
    screen.getByTestId(testId).closest('label') as HTMLElement

  it('selected card is highlighted, the other is neutral; JOIN dims when no vacant teams', () => {
    setup()
    const createNew = label('user-dialog-team-mode-create-new')
    const join = label('user-dialog-team-mode-join-drop')
    expect(createNew).toHaveClass('cursor-pointer', 'border-primary/50', 'bg-primary/5')
    expect(createNew).not.toHaveClass('border-input')
    expect(join).toHaveClass('cursor-pointer', 'border-input', 'hover:bg-muted/40', 'opacity-60')
    expect(join).not.toHaveClass('border-primary/50')
  })

  it('with vacant teams JOIN is not dimmed; selecting it swaps the highlight', () => {
    setup({ teamMode: 'JOIN_DROP_TEAM', vacantDropTeams: [dropTeam('t1', 'Alpha', true, [])] })
    const createNew = label('user-dialog-team-mode-create-new')
    const join = label('user-dialog-team-mode-join-drop')
    expect(join).toHaveClass('border-primary/50', 'bg-primary/5')
    expect(join).not.toHaveClass('border-input')
    expect(join).not.toHaveClass('opacity-60')
    expect(createNew).toHaveClass('border-input', 'hover:bg-muted/40')
    expect(createNew).not.toHaveClass('border-primary/50')
  })
})

describe('TeamSection — JUNIOR create select sentinel', () => {
  it('the "none" option is the selected one while projectId is empty', async () => {
    const user = userEvent.setup()
    setup({ role: 'JUNIOR', availableJuniorProjects: [project('p1', 'Website', 'Acme')] })
    await user.click(screen.getByRole('combobox'))
    expect(await screen.findByRole('option', { name: '— не обрано —' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })
})

// After "Back" the wizard saves without these fields, so a change was lost.
describe('TeamSection — once the wizard has created the account', () => {
  const join = {
    teamMode: 'JOIN_DROP_TEAM',
    defaults: { dropTeamId: 't1' },
    vacantDropTeams: [dropTeam('t1', 'Team One', true, [])],
  }
  const junior = { role: 'JUNIOR', availableJuniorProjects: [project('p1', 'Alpha', 'Acme')] }

  it.each([true, false])('team mode and drop team: accountCreated %s', (accountCreated) => {
    setup({ ...join, accountCreated })
    for (const id of [
      'user-dialog-team-mode-create-new',
      'user-dialog-team-mode-join-drop',
      'user-dialog-drop-team-trigger',
    ]) {
      expect((screen.getByTestId(id) as HTMLButtonElement).disabled).toBe(accountCreated)
    }
    expect(screen.getByTestId('user-dialog-drop-team-trigger')).toHaveTextContent('Team One')
  })

  it.each([true, false])('project of a junior: accountCreated %s', (accountCreated) => {
    setup({ ...junior, accountCreated })
    const trigger = screen.getByTestId('user-dialog-junior-project-trigger') as HTMLButtonElement
    expect(trigger.disabled).toBe(accountCreated)
  })

  it('the HR chips of an own team stay open: a later save sends them', () => {
    const spies = setup({ accountCreated: true, selectedHrIds: ['hr-a', 'hr-b'] })
    fireEvent.click(screen.getByTestId('user-dialog-hr-remove-hr-a'))
    expect(spies.handleHrChange).toHaveBeenCalledWith(['hr-b'])
  })
})
