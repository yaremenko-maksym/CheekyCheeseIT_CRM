/**
 * One project in the list, as the table row and as the touch row: what each viewer reads in it and
 * what a press does. Approval actions and the logo have their own tests and are stubbed.
 */
import { createPortal } from 'react-dom'
import { Inbox } from 'lucide-react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  Link: ({
    to,
    params,
    children,
    ...rest
  }: {
    to: string
    params: Record<string, string>
    children?: React.ReactNode
  }) => (
    <a href={to.replace(/\$(\w+)/, (_, key: string) => params[key]!)} {...rest}>
      {children}
    </a>
  ),
}))
vi.mock('@/components/projects/ProjectLogo', () => ({
  ProjectLogo: (props: {
    documentId: string | null
    externalUrl: string | null
    fallback: string
  }) => <i data-testid="logo">{[props.documentId, props.externalUrl, props.fallback].join('|')}</i>,
}))
vi.mock('@/components/projects/ProjectApprovalActions', () => ({
  ProjectApprovalActions: (props: { projectId: string; companyName: string }) => (
    <div data-testid="actions">
      <button type="button">{`${props.projectId}/${props.companyName}`}</button>
      {createPortal(<p>dialog of the row</p>, document.body)}
    </div>
  ),
}))

import { PendingButton } from '../components/PendingButton'
import { InfoRow, Section } from '../components/Section'
import { SectionNav } from '../components/SectionNav'
import { ProjectsDeskTable } from '../components/ProjectsDeskTable'
import { hasApprovalNote } from '../components/ProjectMarks'
import { ProjectsNotice, StateBlock } from '../components/ProjectsState'
import { ProjectsTouchList, ProjectsTouchSkeleton } from '../components/ProjectsTouchList'
import type { ProjectsViewer } from '../projects-list'
import { member, project } from './project-fixture'

const ADMIN: ProjectsViewer = { id: 'admin', role: 'ADMIN' }

function show(
  layout: 'desk' | 'touch',
  p: ProjectDto,
  viewer: ProjectsViewer = ADMIN,
  reasonPending = false,
) {
  render(
    layout === 'desk' ? (
      <ProjectsDeskTable
        projects={[p]}
        loading={false}
        viewer={viewer}
        reasonPending={reasonPending}
      />
    ) : (
      <ProjectsTouchList projects={[p]} viewer={viewer} reasonPending={reasonPending} />
    ),
    { wrapper: I18nTestProvider },
  )
  return screen.getByTestId(`project-row-${p.id}`)
}
const part = (p: ProjectDto, name: string) => screen.queryByTestId(`project-row-${p.id}-${name}`)

beforeEach(async () => {
  navigate.mockClear()
  await loadCatalog('uk')
})

describe.each(['desk', 'touch'] as const)('%s row', (layout) => {
  it('names the company, the project, the senior and the rate', () => {
    const p = project('Alpha', { logoDocumentId: 'doc', logoExternalUrl: 'https://x.io/l.png' })
    const row = show(layout, p)
    const link = within(row).getByRole('link', { name: 'Alpha' })
    expect(link).toHaveAttribute('href', '/projects/Alpha')
    expect(row).toHaveTextContent('Alpha app')
    expect(row).toHaveTextContent('Anna Kit')
    expect(part(p, 'rate')?.textContent).toBe('1\u00a0000\u00a0USD')
    expect(within(row).getByTestId('logo')).toHaveTextContent('doc|https://x.io/l.png|A')
    expect(row).toHaveAttribute('data-project-status', 'ACTIVE')
    expect(row).not.toHaveAttribute('data-archived')
    // An active project says nothing about its status.
    expect(row).not.toHaveTextContent(/Активний|Чернетка/)
    expect(part(p, 'approval')).toBeNull()
  })

  it('an archived project says so to the styles and the tests of the row', () => {
    const p = project('Alpha', { archivedAt: '2026-04-01' })
    expect(show(layout, p)).toHaveAttribute('data-archived', 'true')
  })

  it('leaves masked fields empty, and does not pass the persona off as the senior', () => {
    const p = project('Alpha', {
      seniorId: null,
      seniorName: 'Persona Kit',
      seniorPresentedRole: 'Lead',
      rate: null,
      currency: null,
    })
    const row = show(layout, p, { id: 'j', role: 'JUNIOR' })
    expect(row).not.toHaveTextContent(/Persona Kit|Сеньйор/)
    expect(part(p, 'rate')?.textContent).toBe('')
    expect(within(row).getAllByRole('link')).toHaveLength(1)
    expect(part(p, 'senior')).toBeNull()
    expect(row).not.toHaveTextContent(/null|undefined|NaN/)
  })

  it('counts the juniors who are still there', () => {
    const p = project('Alpha', {
      members: [member('Oleh'), member('Iryna'), member('Left', { leftAt: '2026-02-01' })],
    })
    show(layout, p)
    expect(part(p, 'juniors')).toHaveTextContent('2')
    expect(part(p, 'juniors')).not.toHaveTextContent('Left')
  })

  it.each([
    ['pending', { status: 'DRAFT' }],
    ['rejected', { status: 'REJECTED' }],
    ['archived', { status: 'DRAFT', archivedAt: '2026-04-01' }],
  ] as const)('marks a project that is %s', (mark, over) => {
    const p = project('Alpha', over)
    const row = show(layout, p)
    expect(part(p, `status-${mark}`)).not.toBeNull()
    expect(within(row).getAllByTestId(/-status-(pending|rejected|archived)$/)).toHaveLength(1)
    expect(row.hasAttribute('data-archived')).toBe(mark === 'archived')
  })

  it('shows the senior their own share, and nobody else', () => {
    const p = project('Alpha', { effectiveSeniorSharePercent: 33 })
    show(layout, p, { id: 'senior-anna', role: 'SENIOR' })
    expect(part(p, 'senior-share')).toHaveTextContent('Частка 33%')
  })

  it.each([
    ['uk', 'Частка невідома'],
    ['en', 'Share unknown'],
  ] as const)('a share the server could not work out is named so (%s)', async (locale, text) => {
    await loadCatalog(locale)
    const p = project('Alpha', { effectiveSeniorSharePercent: null })
    show(layout, p, { id: 'senior-anna', role: 'SENIOR' })
    expect(part(p, 'senior-share')?.textContent).toBe(text)
  })

  it('shows an ADMIN that a drop stands behind it, and no share', () => {
    const p = project('Alpha', { dropId: 'd', effectiveSeniorSharePercent: 33 })
    show(layout, p)
    expect(part(p, 'drop')).toHaveTextContent('З дропом')
    expect(part(p, 'senior-share')).toBeNull()
  })

  it('says nothing about a drop to a MANAGER', () => {
    const p = project('Alpha', { dropId: 'd' })
    show(layout, p, { id: 'm', role: 'MANAGER' })
    expect(part(p, 'drop')).toBeNull()
  })
})

describe('approval in a row', () => {
  const draft = project('Alpha', { status: 'DRAFT', dropId: 'drop-1', dropName: 'Dmytro' })
  const SENIOR: ProjectsViewer = { id: 'senior-anna', role: 'SENIOR' }

  it('the one who owes the answer gets the names and both buttons', () => {
    show('desk', draft, { id: 'senior-anna', role: 'SENIOR' })
    expect(part(draft, 'status-caption')).toHaveTextContent('Підтверджують: Dmytro, Anna Kit')
    expect(screen.getByTestId('actions')).toHaveTextContent('Alpha/Alpha')
  })

  it.each([
    [
      'desk',
      'the row stays',
      () => [{ ...draft, seniorApprovalPending: false }],
      'project-link-Alpha',
    ],
    [
      'touch',
      'the row stays',
      () => [{ ...draft, seniorApprovalPending: false }],
      'project-link-Alpha',
    ],
    ['desk', 'the row left the list', () => [project('Beta')], 'projects-heading'],
    ['touch', 'the row left the list', () => [project('Beta')], 'projects-heading'],
  ] as const)(
    '%s, answered and %s: the focus goes on from there',
    async (layout, _what, after, id) => {
      const page = (projects: ProjectDto[]) => (
        <>
          <h1 id="projects-heading" tabIndex={-1}>
            Проєкти
          </h1>
          {layout === 'desk' ? (
            <ProjectsDeskTable
              projects={projects}
              loading={false}
              viewer={SENIOR}
              reasonPending={false}
            />
          ) : (
            <ProjectsTouchList projects={projects} viewer={SENIOR} reasonPending={false} />
          )}
        </>
      )
      const target = () =>
        id === 'projects-heading'
          ? screen.getByRole('heading', { name: 'Проєкти' })
          : screen.getByRole('link', { name: /Alpha/ })
      const { rerender } = render(page([draft]), { wrapper: I18nTestProvider })
      within(screen.getByTestId('actions')).getByRole('button').focus()
      rerender(page([...after()]))
      await waitFor(() => expect(target()).toHaveFocus())
    },
  )

  it('anyone else gets the names alone', () => {
    show('desk', draft)
    expect(part(draft, 'status-caption')).not.toBeNull()
    expect(screen.queryByTestId('actions')).toBeNull()
  })

  it('a senior who has answered reads whom the project waits for', () => {
    const p = { ...draft, seniorApprovalPending: false }
    show('desk', p, { id: 'senior-anna', role: 'SENIOR' })
    expect(part(p, 'status-caption')).toHaveTextContent('Ви підтвердили. Чекаємо дропа')
    expect(screen.queryByTestId('actions')).toBeNull()
  })

  it('an active project keeps no room for an approval', () => {
    expect(hasApprovalNote(project('Alpha'))).toBe(false)
    expect(hasApprovalNote(draft)).toBe(true)
  })

  it('an archived draft waits for nobody', () => {
    show('desk', { ...draft, archivedAt: '2026-04-01' }, { id: 'senior-anna', role: 'SENIOR' })
    expect(part(draft, 'approval')).toBeNull()
  })

  it('a rejected project gives its whole reason', () => {
    const p = project('Alpha', { status: 'REJECTED', rejectionReason: 'no budget' })
    show('desk', p, ADMIN, true)
    expect(part(p, 'status-caption')).toHaveTextContent('«no budget»')
    expect(part(p, 'status-reason-loading')).toBeNull()
  })

  it.each([
    ['an ADMIN while the list is being read', 'ADMIN', true, true],
    ['an ADMIN when nothing is on its way', 'ADMIN', false, false],
    ['a SENIOR, who never receives a reason', 'SENIOR', true, false],
  ] as const)('a missing reason: %s', (_who, role, pending, waits) => {
    const p = project('Alpha', { status: 'REJECTED' })
    show('desk', p, { id: 'x', role }, pending)
    expect(part(p, 'status-reason-loading')?.textContent).toBe(
      waits ? 'Причина завантажується' : undefined,
    )
    expect(part(p, 'approval') !== null).toBe(waits)
  })

  it('no reason is awaited for a draft that has nobody left to confirm', () => {
    const p = project('Alpha', { status: 'DRAFT', seniorApprovalPending: false })
    show('desk', p, ADMIN, true)
    expect(part(p, 'approval')).toBeNull()
  })
})

describe('the desktop table', () => {
  it('opens the project from any place in the row', () => {
    const p = project('Alpha')
    show('desk', p)
    fireEvent.click(screen.getByText('Alpha app'))
    expect(navigate).toHaveBeenCalledExactlyOnceWith({
      to: '/projects/$projectId',
      params: { projectId: 'Alpha' },
    })
  })

  it('leaves links, buttons and the dialog of the row to themselves', () => {
    const p = project('Alpha', { status: 'DRAFT' })
    show('desk', p, { id: 'senior-anna', role: 'SENIOR' })
    fireEvent.click(screen.getByRole('link', { name: 'Alpha' }))
    fireEvent.click(within(screen.getByTestId('actions')).getByRole('button'))
    fireEvent.click(screen.getByText('dialog of the row'))
    expect(navigate).not.toHaveBeenCalled()
  })

  it('links the senior to the profile, names the juniors and dates the start', () => {
    const p = project('Alpha', { members: [member('Oleh'), member('Iryna')] })
    const row = show('desk', p)
    expect(part(p, 'senior-link')).toHaveAttribute('href', '/profile/senior-anna')
    expect(part(p, 'juniors')).toHaveAttribute('title', 'Oleh, Iryna')
    expect(part(p, 'juniors')).toHaveTextContent('2: Oleh, Iryna')
    expect(row).toHaveTextContent('01.01.2026')
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Проєкт',
      'Сеньйор',
      'Джуніори',
      'Ставка',
      'Старт',
      'Статус',
    ])
    expect(screen.getByRole('table', { name: 'Проєкти' })).toBe(screen.getByTestId('projects-list'))
  })

  it('without juniors shows 0 and no tooltip', () => {
    const p = project('Alpha')
    show('desk', p)
    expect(part(p, 'juniors')?.textContent).toBe('0')
    expect(part(p, 'juniors')).not.toHaveAttribute('title')
  })
})

describe('the rows while they load', () => {
  it('five in the list, hidden from a screen reader', () => {
    render(<ProjectsTouchSkeleton />)
    const list = screen.getByTestId('projects-skeleton')
    expect(list).toHaveAttribute('aria-hidden', 'true')
    // eslint-disable-next-line testing-library/no-node-access -- grey bars have no role and no text
    expect(list.children).toHaveLength(5)
  })

  it.each([
    [true, 5],
    [false, 1],
  ])('five in the table, hidden from a screen reader: %s', (loading, count) => {
    render(
      <ProjectsDeskTable
        projects={[project('Alpha')]}
        loading={loading}
        viewer={ADMIN}
        reasonPending={false}
      />,
      { wrapper: I18nTestProvider },
    )
    const [, body] = screen.getAllByRole('rowgroup', { hidden: true })
    expect(within(body!).getAllByRole('row', { hidden: true })).toHaveLength(count)
    expect(body!.getAttribute('aria-hidden')).toBe(loading ? 'true' : null)
  })
})

describe('what stands above or in place of the rows', () => {
  it.each([
    [true, 'list', 'Не вдалося оновити список. Показано проєкти, завантажені раніше.'],
    [true, 'project', 'Не вдалося оновити проєкт. Показано дані, завантажені раніше.'],
    [true, 'mine', 'Не вдалося оновити проєкт. Показано дані, завантажені раніше.'],
    [true, 'decisions', 'Не вдалося оновити список. Показано рішення, завантажені раніше.'],
    [
      false,
      'decisions',
      'Немає з’єднання. Показано останній список. Рішення зараз не збережуться.',
    ],
    [false, undefined, 'Показано останні завантажені проєкти.'],
    [false, 'list', 'Показано останні завантажені проєкти.'],
    [false, 'project', 'Показано останні завантажені дані.'],
  ] as const)('old data, online %s, of %s', (online, of, text) => {
    render(
      <ProjectsNotice
        {...(of ? { of } : {})}
        online={online}
        failed
        busy={false}
        onRetry={vi.fn()}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByRole(online ? 'alert' : 'status')).toHaveTextContent(text)
  })

  it.each([true, false])('the retry of old data says that it is on its way: %s', (busy) => {
    render(<ProjectsNotice online failed busy={busy} onRetry={vi.fn()} />, {
      wrapper: I18nTestProvider,
    })
    expect(screen.getByRole('button', { name: 'Повторити' }).getAttribute('aria-busy')).toBe(
      busy ? 'true' : null,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Не вдалося оновити список')
  })

  it.each([
    [true, 'text-destructive'],
    [false, 'text-muted-foreground'],
  ])('the sign of a failure is red, failed %s', (failed, colour) => {
    const Sign = (({ className }: { className?: string }) => (
      <i data-testid="sign" className={className} />
    )) as unknown as typeof Inbox
    render(<StateBlock icon={Sign} title="Empty" testId="block" failed={failed} />)
    expect(screen.getByTestId('sign')).toHaveClass(`size-6 ${colour}`, { exact: true })
  })

  it('an empty place is no alarm', () => {
    render(<StateBlock icon={Inbox} title="Empty" testId="block" />)
    expect(screen.getByTestId('block')).not.toHaveAttribute('role')
  })
})

describe('the pills of a row', () => {
  it.each([
    ['DRAFT', 'pending', 'text-amber-300'],
    ['REJECTED', 'rejected', 'text-red-300'],
  ] as const)('%s has its own colour', (status, name, colour) => {
    show('desk', project('Alpha', { status }))
    expect(screen.getByTestId(`project-row-Alpha-status-${name}`)).toHaveClass(colour)
  })

  it('a plain fact has the plain one', () => {
    show('desk', project('Alpha', { archivedAt: '2026-02-01T00:00:00.000Z' }))
    expect(screen.getByTestId('project-row-Alpha-status-archived')).toHaveClass('text-foreground')
    show('touch', project('Beta', { seniorId: 'senior' }), { id: 'senior', role: 'SENIOR' })
    expect(screen.getByTestId('project-row-Beta-senior-share')).toHaveClass('text-foreground')
  })

  it('the phone names the one in charge of each project', () => {
    show('touch', project('Alpha'))
    expect(screen.getByTestId('project-row-Alpha-senior')).toHaveTextContent('Anna Kit')
  })
})

it('sections of equal width share the strip, others keep their own', () => {
  const nav = (fill: boolean) => (
    <SectionNav
      label={fill ? 'equal' : 'own'}
      testId={fill ? 'equal' : 'own'}
      items={[{ value: 'a', label: 'One' }]}
      value="a"
      onChange={vi.fn()}
      fill={fill}
    />
  )
  render(
    <>
      {nav(true)}
      {nav(false)}
    </>,
  )
  expect(screen.getByTestId('equal')).toHaveClass('flex')
  expect(screen.getByTestId('equal')).not.toHaveClass('inline-flex')
  expect(screen.getByTestId('own')).toHaveClass('inline-flex', 'max-w-full')
  render(
    <SectionNav
      label="names"
      testId="names"
      items={[{ value: 'a', label: 'A long name' }]}
      value="a"
      onChange={vi.fn()}
      wrap
    />,
  )
  expect(screen.getByRole('button', { name: 'A long name' })).toHaveClass('whitespace-normal')
  for (const one of screen.getAllByRole('button', { name: 'One' }))
    expect(one).not.toHaveClass('whitespace-normal')
  // Only the strip of long names wraps.
  expect(screen.getByTestId('own')).not.toHaveClass('flex-wrap')
  const [equal, own] = screen.getAllByRole('button', { name: 'One' })
  // 44 px under a finger, 32 px for a mouse.
  expect(equal).toHaveClass('min-h-11', 'flex-1')
  expect(equal).not.toHaveClass('lg:pointer-fine:min-h-8')
  expect(own).toHaveClass('min-h-11', 'lg:pointer-fine:min-h-8')
  expect(own).not.toHaveClass('flex-1')
})

it('a value that holds a wide button stands under its label on a phone', () => {
  render(
    <dl>
      <InfoRow label="Plain">1</InfoRow>
      <InfoRow label="Wide" stacked>
        2
      </InfoRow>
      <InfoRow label="Name" wide>
        3
      </InfoRow>
    </dl>,
  )
  const [plain, wide, name] = screen.getAllByTestId('project-info-row')
  expect(plain).toHaveClass('grid-cols-[112px_minmax(0,1fr)]')
  expect(wide).toHaveClass('sm:grid-cols-[136px_minmax(0,1fr)]')
  expect(wide).not.toHaveClass('grid-cols-[112px_minmax(0,1fr)]')
  // Two columns from 375 px, and one below.
  expect(name).toHaveClass('min-[375px]:grid-cols-[136px_minmax(0,1fr)]')
  expect(name).not.toHaveClass('grid-cols-[112px_minmax(0,1fr)]')
})

it('the heading of a section takes the focus only from the page, never from Tab', () => {
  render(
    <>
      <Section title="Named" titleId="named">
        1
      </Section>
      <Section title="Plain">2</Section>
    </>,
  )
  expect(screen.getByRole('heading', { name: 'Named' })).toHaveAttribute('tabindex', '-1')
  expect(screen.getByRole('heading', { name: 'Plain' })).not.toHaveAttribute('tabindex')
})

it('a submit button without a press of its own leaves the work to its form', () => {
  const thrown = vi.fn()
  const sent = vi.fn((event: React.FormEvent) => event.preventDefault())
  window.addEventListener('error', thrown)
  render(
    <form onSubmit={sent}>
      <PendingButton type="submit">Send</PendingButton>
    </form>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  window.removeEventListener('error', thrown)
  expect(sent).toHaveBeenCalledOnce()
  expect(thrown).not.toHaveBeenCalled()
})
