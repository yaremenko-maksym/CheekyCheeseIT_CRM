import { render, screen, within } from '@testing-library/react'
import { pressAt } from '@/test/press-at'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectDetailDto } from '@crm/shared'
import { PRESS_GUARD } from '@/lib/press-guard'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { ProjectTeam, type ProjectTeamProps } from '../components/ProjectTeam'
import { detail, member } from './project-fixture'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ params, children }: { params: { userId: string }; children: ReactNode }) => (
    <a href={`/profile/${params.userId}`}>{children}</a>
  ),
}))

// The real one waits until the picture is loaded, and nothing loads here.
vi.mock('@/components/ui/avatar', () => ({
  Avatar: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  AvatarImage: (props: { src: string; alt: string }) => <img {...props} />,
  AvatarFallback: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}))

beforeEach(() => loadCatalog('uk'))

const DROP = { dropId: 'drop-1', dropName: 'Denys' }
const JUNE = member('June')
const HANNA = member('Hanna', { role: 'HR' })

function setup(over: Partial<ProjectDetailDto> = {}, props: Partial<ProjectTeamProps> = {}) {
  const calls = {
    onAddMember: vi.fn(),
    onRemoveMember: vi.fn(),
    onAttachDrop: vi.fn(),
    onDetachDrop: vi.fn(),
  }
  const retry = vi.fn()
  const team = (next: typeof over, more: typeof props) => (
    <ProjectTeam
      project={detail(next)}
      viewerRole="ADMIN"
      canAddMembers
      canRemoveMembers
      canManageDrop
      people={{ ready: true, failed: false, busy: false, onRetry: retry }}
      availableToAddCount={2}
      dropCandidatesCount={1}
      listOpen={false}
      {...calls}
      {...more}
    />
  )
  const { rerender } = render(team(over, props), { wrapper: I18nTestProvider })
  return {
    ...calls,
    retry,
    again: (next: typeof over, more: typeof props = {}) => rerender(team(next, more)),
  }
}

describe('ProjectTeam: a row that comes under the finger', () => {
  beforeEach(() => {
    PRESS_GUARD.ms = 500
  })
  afterEach(() => {
    PRESS_GUARD.ms = 0
  })
  const remove = () => pressAt(screen.getAllByTestId('remove-member-btn')[0]!, performance.now())

  it('takes a press at once while nothing moves', () => {
    const { onRemoveMember } = setup({ members: [JUNE, HANNA] })
    remove()
    expect(onRemoveMember).toHaveBeenCalledTimes(1)
  })

  it('takes no press right after a list over it has closed', () => {
    const { again, onRemoveMember } = setup({ members: [JUNE] }, { listOpen: true })
    again({ members: [JUNE] })
    remove()
    expect(onRemoveMember).not.toHaveBeenCalled()
  })

  it.each([
    ['left', [JUNE, HANNA]],
    ['given the place to this one', [HANNA]],
  ])('takes no press right after another person has %s', (_, members) => {
    const { again, onRemoveMember } = setup({ members })
    again({ members: [JUNE] })
    remove()
    expect(onRemoveMember).not.toHaveBeenCalled()
  })
})

describe('ProjectTeam: the people', () => {
  it('names everyone with a role; a name leads to the profile', () => {
    setup({ ...DROP, members: [JUNE, HANNA] })
    const rows = screen.getAllByRole('listitem').map((r) => r.textContent)
    expect(rows).toEqual([
      'AKAnna KitСеньйор',
      'DDenysДропВідв’язати',
      'HHannaHRПрибрати',
      'JJuneДжуніорПрибрати',
    ])
    expect(screen.getByRole('link', { name: 'June' })).toHaveAttribute('href', '/profile/user-June')
    expect(screen.queryByTestId('effective-team-juniors-empty')).toBeNull()
  })

  it('shows the picture of a person who has one, and only theirs', () => {
    setup({ members: [member('June', { avatarUrl: 'https://x.io/june.png' }), HANNA] })
    // The name stands beside it: the picture itself is not read out.
    const picture = screen.getByRole('presentation')
    expect(picture).toHaveAttribute('src', 'https://x.io/june.png')
    expect(within(screen.getAllByRole('listitem')[2]!).getByRole('presentation')).toBe(picture)
  })

  it('a SENIOR reads names without links', () => {
    setup({ members: [HANNA] }, { viewerRole: 'SENIOR' })
    expect(screen.getByText('Hanna')).toBeInTheDocument()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('says who is missing', () => {
    setup({ seniorId: null, seniorName: null })
    expect(screen.getByTestId('effective-team-senior')).toHaveTextContent('Сеньйор не призначений')
    expect(screen.getByTestId('effective-team-juniors-empty')).toHaveTextContent(
      'Джуніор не призначений',
    )
  })

  it('explains an HR of the senior’s team, and only then', () => {
    const { effectiveTeam } = detail()
    const hr = {
      id: 'tm',
      userId: 'u-hr',
      displayName: 'Halyna',
      email: 'h@x.io',
      avatarUrl: null,
      avatarDocumentId: null,
      role: 'HR' as const,
    }
    setup({ effectiveTeam: { ...effectiveTeam!, hrs: [hr] } })
    expect(screen.getByText('HR показано з поточної команди сеньйора.')).toBeInTheDocument()
    expect(within(screen.getByTestId('effective-team-hrs')).queryByRole('button')).toBeNull()
  })

  it('those who left stand apart, with the date and without a button', () => {
    setup({ members: [JUNE, member('Gone', { leftAt: '2026-02-01T23:30:00.000Z' })] })
    const left = screen.getByTestId('project-left-members')
    expect(left).toHaveTextContent('Залишили проєкт')
    expect(left).toHaveTextContent(/Gone.*Джуніор, дата виходу: 01\.02\.2026/)
    expect(within(left).queryByRole('button')).toBeNull()
  })

  it('no block of those who left when nobody did', () => {
    setup({ members: [JUNE] })
    expect(screen.queryByTestId('project-left-members')).toBeNull()
  })
})

describe('ProjectTeam: what may be done', () => {
  it('takes the pressed member off, and nobody else', async () => {
    const calls = setup({ members: [JUNE, HANNA] })
    await userEvent.click(screen.getByRole('button', { name: 'Прибрати зі складу: Hanna' }))
    expect(calls.onRemoveMember).toHaveBeenCalledExactlyOnceWith(HANNA)
    expect(screen.getAllByTestId('remove-member-btn')).toHaveLength(2)
  })

  it('no remove button without the right', () => {
    setup({ members: [JUNE] }, { canRemoveMembers: false })
    expect(screen.queryByTestId('remove-member-btn')).toBeNull()
  })

  it('links and unlinks a drop', async () => {
    const linked = setup(DROP)
    expect(screen.queryByTestId('attach-drop-btn')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Відв’язати дропа від проєкту' }))
    expect(linked.onDetachDrop).toHaveBeenCalledOnce()
  })

  it('offers to link a drop only when there is none', async () => {
    const free = setup()
    expect(screen.queryByTestId('detach-drop-btn')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Прив’язати дропа' }))
    expect(free.onAttachDrop).toHaveBeenCalledOnce()
    await userEvent.click(screen.getByRole('button', { name: 'Додати до складу' }))
    expect(free.onAddMember).toHaveBeenCalledOnce()
  })

  it('nothing to change the drop without the right', () => {
    setup(DROP, { canManageDrop: false })
    expect(screen.queryByTestId('detach-drop-btn')).toBeNull()
  })

  it('no offers without the rights', () => {
    setup({}, { canManageDrop: false, canAddMembers: false })
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('an archived project takes nobody in and keeps its drop, but a member may still be taken off', () => {
    setup({ ...DROP, members: [JUNE], archivedAt: '2026-04-01T00:00:00.000Z' })
    expect(screen.getAllByRole('button').map((b) => b.dataset.testid)).toEqual([
      'remove-member-btn',
    ])
  })

  it('an archived project without a drop does not offer one', () => {
    setup({ archivedAt: '2026-04-01T00:00:00.000Z' })
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('ProjectTeam: nobody to offer', () => {
  it('the buttons stay, switched off, with the reason in words', () => {
    setup({}, { availableToAddCount: 0, dropCandidatesCount: 0 })
    const add = screen.getByTestId('add-member-btn')
    expect(add).toBeDisabled()
    expect(add).toHaveAccessibleDescription('Немає кого додати')
    const attach = screen.getByTestId('attach-drop-btn')
    expect(attach).toBeDisabled()
    expect(attach).toHaveAccessibleDescription('Немає доступних дропів')
  })

  it('with somebody to add nothing speaks of nobody', () => {
    setup({}, { availableToAddCount: 1, dropCandidatesCount: 1 })
    expect(screen.queryByText(/Немає (кого|доступних)/)).toBeNull()
    for (const id of ['add-member-btn', 'attach-drop-btn']) {
      expect(screen.getByTestId(id)).toBeEnabled()
      expect(screen.getByTestId(id)).not.toHaveAttribute('aria-describedby')
    }
  })

  it('until the people arrive nothing is claimed', () => {
    setup(
      {},
      {
        availableToAddCount: 0,
        dropCandidatesCount: 0,
        people: { ready: false, failed: false, busy: true, onRetry: vi.fn() },
      },
    )
    expect(screen.getByTestId('add-member-btn')).toBeDisabled()
    expect(screen.getByTestId('attach-drop-btn')).toBeDisabled()
    expect(screen.queryByText(/Немає/)).toBeNull()
    expect(screen.queryByTestId('project-people-error')).toBeNull()
  })

  it('a failed list of people says so and can be asked for again', async () => {
    const onRetry = vi.fn()
    setup({}, { people: { ready: false, failed: true, busy: false, onRetry } })
    const error = screen.getByRole('alert')
    expect(error).toHaveTextContent('Не вдалося завантажити людей, яких можна додати.')
    await userEvent.click(within(error).getByRole('button', { name: 'Повторити' }))
    expect(onRetry).toHaveBeenCalledOnce()
  })
})
