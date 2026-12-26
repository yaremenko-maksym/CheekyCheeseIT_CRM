/**
 * Mikado leaf 11 — characterization of the hero banner extracted from `$projectId.tsx` into
 * `ProjectHero.tsx`. Expected values are hand-written literals (labels, formatted numbers,
 * testids), not derived from the component. Every RBAC-gated element is asserted on BOTH
 * branches of its gate.
 */
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { PRESS_GUARD } from '@/lib/press-guard'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectDetailDto, Role } from '@crm/shared'
import type { UnarchiveCascadeEntity } from '@/hooks/use-archive'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { ProjectHero, type ProjectHeroProps } from '../ProjectHero'

const { device } = vi.hoisted(() => ({ device: { value: 'desktop' } }))
vi.mock('@/hooks/use-device-class', () => ({ useDeviceClass: () => device.value }))
vi.mock('@/components/ui/avatar', () => ({
  Avatar: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  AvatarImage: ({ src }: { src: string }) => <img data-testid="logo-img" src={src} alt="" />,
  AvatarFallback: ({ children }: { children: React.ReactNode }) => (
    <span data-testid="logo-fallback">{children}</span>
  ),
}))
// The unarchive button owns a mutation (covered by ProjectUnarchive.test.tsx); here only the
// hero's wiring of it (gate + `onCascadeRequired` pass-through) is under test.
const ENTITIES = [{ id: 'e1' }] as unknown as UnarchiveCascadeEntity[]
vi.mock('../ProjectUnarchive', () => ({
  ProjectUnarchiveHeaderButton: ({
    projectId,
    onCascadeRequired,
  }: {
    projectId: string
    onCascadeRequired: (e: UnarchiveCascadeEntity[]) => void
  }) => (
    <button
      data-testid="project-unarchive-button"
      data-project-id={projectId}
      onClick={() => onCascadeRequired(ENTITIES)}
    />
  ),
}))

beforeEach(async () => {
  await loadCatalog('uk')
  device.value = 'desktop'
})

function makeProject(over: Partial<Record<string, unknown>> = {}): ProjectDetailDto {
  return {
    id: 'proj-1',
    name: 'Platform Rewrite',
    companyName: 'Acme Corp',
    domain: 'FinTech',
    status: 'ACTIVE',
    archivedAt: null,
    startDate: '2024-03-15',
    rate: 1500,
    currency: 'USDT',
    logoDocumentId: null,
    logoExternalUrl: null,
    dropId: null,
    seniorId: null,
    seniorName: null,
    dropName: null,
    rejectionReason: null,
    ...over,
  } as unknown as ProjectDetailDto
}

const RATES = { usdUah: '40', usdtUah: '40', eurUah: '44', date: '2024-03-15' }

function setup(
  props: Partial<ProjectHeroProps> = {},
  projectOver: Partial<Record<string, unknown>> = {},
) {
  const handlers = {
    onEdit: vi.fn<() => void>(),
    onArchive: vi.fn<() => void>(),
    onCascadeRequired: vi.fn<(e: UnarchiveCascadeEntity[]) => void>(),
  }
  render(
    <ProjectHero
      project={makeProject(projectOver)}
      viewerId={undefined}
      viewerRole={undefined}
      rates={undefined}
      canArchive={false}
      canOpenEdit={false}
      {...handlers}
      {...props}
    />,
    { wrapper: I18nTestProvider },
  )
  return handlers
}

describe('ProjectHero — title block', () => {
  it('shows the company as h1 and the project under it', () => {
    setup()
    const heading = screen.getByRole('heading', { level: 1 })
    expect(heading).toHaveTextContent('Acme Corp')
    // The page can put the focus here; Tab does not stop at it.
    expect(heading).toHaveAttribute('tabindex', '-1')
    expect(screen.getByText('Platform Rewrite')).toBeInTheDocument()
  })

  it('renders the external logo image when set', () => {
    setup({}, { logoExternalUrl: 'https://img.example/acme.png' })
    expect(screen.getByTestId('logo-img')).toHaveAttribute('src', 'https://img.example/acme.png')
  })

  it('renders only the initials fallback when no logo is set', () => {
    setup()
    expect(screen.queryByTestId('logo-img')).toBeNull()
    expect(screen.getByTestId('logo-fallback')).toHaveTextContent('AC')
  })
})

describe('ProjectHero — status badge', () => {
  it('ACTIVE project reads «Активний»', () => {
    setup()
    expect(screen.getByTestId('project-status-badge')).toHaveTextContent('Активний')
    expect(screen.queryByTestId('project-archived-badge')).toBeNull()
  })

  it('archived project reads «В архіві»', () => {
    setup({}, { archivedAt: '2024-05-01T00:00:00.000Z' })
    expect(screen.getByTestId('project-archived-badge')).toHaveTextContent('В архіві')
  })
})

describe('ProjectHero — approval note gets the viewer id', () => {
  const draft = {
    status: 'DRAFT',
    seniorId: 'sen-1',
    seniorName: 'Oleksiy',
    seniorApprovalPending: false,
    dropId: 'drop-1',
    dropName: 'Nadiya',
    dropApprovalPending: true,
  }

  it('the senior who already acted sees the «waiting for drop» caption', () => {
    setup({ viewerId: 'sen-1' }, draft)
    expect(screen.getByTestId('project-header-approval-caption')).toHaveTextContent(
      'Ви підтвердили. Чекаємо дропа',
    )
  })

  it('another viewer sees the generic pending caption instead', () => {
    setup({ viewerId: 'someone-else' }, draft)
    expect(screen.getByTestId('project-header-approval-caption')).not.toHaveTextContent(
      'Ви підтвердили. Чекаємо дропа',
    )
  })
})

describe('ProjectHero — drop badge (RBAC on viewerRole)', () => {
  it.each<Role>(['ADMIN', 'HR'])('%s sees the badge on a drop-project', (role) => {
    setup({ viewerRole: role }, { dropId: 'drop-1' })
    expect(screen.getByTestId('project-drop-badge')).toHaveTextContent('З дропом')
  })

  it.each<Role | undefined>(['SENIOR', 'JUNIOR', undefined])('%s never sees the badge', (role) => {
    setup({ viewerRole: role }, { dropId: 'drop-1' })
    expect(screen.queryByTestId('project-drop-badge')).toBeNull()
  })

  it('ADMIN does not see the badge on a project without a drop', () => {
    setup({ viewerRole: 'ADMIN' }, { dropId: null })
    expect(screen.queryByTestId('project-drop-badge')).toBeNull()
  })
})

describe('ProjectHero — header action buttons', () => {
  it('edit: visible only with canOpenEdit on a live project; click fires onEdit once', async () => {
    const { onEdit } = setup({ canOpenEdit: true })
    await userEvent.click(screen.getByTestId('project-edit-button'))
    expect(screen.getByTestId('project-edit-button')).toHaveTextContent('Редагувати')
    expect(onEdit).toHaveBeenCalledTimes(1)
  })

  it('edit: hidden without canOpenEdit', () => {
    setup({ canOpenEdit: false })
    expect(screen.queryByTestId('project-edit-button')).toBeNull()
  })

  it('edit: hidden on an archived project even with canOpenEdit', () => {
    setup({ canOpenEdit: true }, { archivedAt: '2024-05-01T00:00:00.000Z' })
    expect(screen.queryByTestId('project-edit-button')).toBeNull()
  })

  it('archive: visible with canArchive on a live project; click fires onArchive once', async () => {
    const { onArchive } = setup({ canArchive: true })
    await userEvent.click(screen.getByTestId('project-archive-button'))
    expect(screen.getByTestId('project-archive-button')).toHaveTextContent('Архівувати')
    expect(onArchive).toHaveBeenCalledTimes(1)
  })

  it('archive: hidden without canArchive', () => {
    setup({ canArchive: false })
    expect(screen.queryByTestId('project-archive-button')).toBeNull()
  })

  it('archive: hidden with canArchive on an archived project', () => {
    setup({ canArchive: true }, { archivedAt: '2024-05-01T00:00:00.000Z' })
    expect(screen.queryByTestId('project-archive-button')).toBeNull()
  })

  it('unarchive: visible with canArchive on an archived project, wired with project id/name and the cascade callback', async () => {
    const { onCascadeRequired } = setup(
      { canArchive: true },
      { archivedAt: '2024-05-01T00:00:00.000Z' },
    )
    const btn = screen.getByTestId('project-unarchive-button')
    expect(btn).toHaveAttribute('data-project-id', 'proj-1')
    await userEvent.click(btn)
    expect(onCascadeRequired).toHaveBeenCalledTimes(1)
    expect(onCascadeRequired).toHaveBeenCalledWith(ENTITIES)
  })

  it('unarchive: stands on a line of its own below the desktop, the other actions beside the name', () => {
    setup({ canArchive: true }, { archivedAt: '2026-05-10T00:00:00.000Z' })
    expect(screen.getByTestId('project-hero-actions')).toHaveClass('max-lg:row-start-3')
    cleanup()
    setup({ canArchive: true })
    expect(screen.getByTestId('project-hero-actions')).not.toHaveClass('max-lg:row-start-3')
  })

  it('the buttons that take the place of the pressed one take no press at once', () => {
    PRESS_GUARD.ms = 500
    const now = vi.spyOn(performance, 'now').mockReturnValue(9000)
    const onArchive = vi.fn()
    const page = (archivedAt: string | null) => (
      <ProjectHero
        project={makeProject({ archivedAt })}
        viewerId={undefined}
        viewerRole={undefined}
        rates={undefined}
        canArchive
        canOpenEdit
        onEdit={vi.fn()}
        onArchive={onArchive}
        onCascadeRequired={vi.fn()}
      />
    )
    const pressAt = (ms: number) => {
      const button = screen.getByTestId('project-archive-button')
      const click = createEvent.click(button)
      Object.defineProperty(click, 'timeStamp', { value: ms })
      fireEvent(button, click)
    }
    // A page that has just come with the button takes a press at once.
    const first = render(page(null), { wrapper: I18nTestProvider })
    pressAt(1)
    expect(onArchive).toHaveBeenCalledTimes(1)
    first.unmount()

    const { rerender } = render(page('2026-05-10T00:00:00.000Z'), { wrapper: I18nTestProvider })
    rerender(page(null))
    pressAt(9499)
    expect(onArchive).toHaveBeenCalledTimes(1)
    pressAt(9500)
    expect(onArchive).toHaveBeenCalledTimes(2)

    // Archived again: the way back comes to the same place.
    now.mockReturnValue(20000)
    rerender(page('2026-05-10T00:00:00.000Z'))
    const restore = screen.getByTestId('project-unarchive-button')
    const click = createEvent.click(restore)
    Object.defineProperty(click, 'timeStamp', { value: 20100 })
    expect(fireEvent(restore, click)).toBe(false)
    now.mockRestore()
    PRESS_GUARD.ms = 0
  })

  it('unarchive: hidden without canArchive on an archived project', () => {
    setup({ canArchive: false }, { archivedAt: '2024-05-01T00:00:00.000Z' })
    expect(screen.queryByTestId('project-unarchive-button')).toBeNull()
  })

  it('unarchive: hidden with canArchive on a live project', () => {
    setup({ canArchive: true })
    expect(screen.queryByTestId('project-unarchive-button')).toBeNull()
  })
})

describe('ProjectHero — below 1024 px', () => {
  beforeEach(() => {
    device.value = 'mobile'
  })

  it('the same actions live in one menu', async () => {
    const { onEdit, onArchive } = setup({ canOpenEdit: true, canArchive: true })
    expect(screen.queryByTestId('project-edit-button')).toBeNull()
    const menu = screen.getByRole('button', { name: 'Дії з проєктом' })
    await userEvent.click(menu)
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Редагувати',
      'Архівувати',
    ])
    await userEvent.click(screen.getByTestId('project-edit-button'))
    expect(onEdit).toHaveBeenCalledTimes(1)
    await userEvent.click(menu)
    await userEvent.click(screen.getByTestId('project-archive-button'))
    expect(onArchive).toHaveBeenCalledTimes(1)
  })

  it('the form opens with the focus on the button of the menu, where it comes back to', async () => {
    const focused: boolean[] = []
    const { onEdit } = setup({ canOpenEdit: true })
    const menu = screen.getByTestId('project-actions')
    onEdit.mockImplementation(() => focused.push(menu.matches(':focus')))
    await userEvent.click(menu)
    await userEvent.click(screen.getByTestId('project-edit-button'))
    expect(focused).toEqual([true])
    await userEvent.click(menu)
    await userEvent.keyboard('{Escape}')
    expect(onEdit).toHaveBeenCalledTimes(1)
    expect(menu).toHaveFocus()
  })

  it.each([
    ['edit only', { canOpenEdit: true }, ['Редагувати']],
    ['archive only', { canArchive: true }, ['Архівувати']],
  ])('%s', async (_case, rights, items) => {
    setup(rights)
    await userEvent.click(screen.getByTestId('project-actions'))
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(items)
  })

  it('no menu when there is nothing in it', () => {
    setup()
    expect(screen.queryByTestId('project-actions')).toBeNull()
  })
})

describe('ProjectHero — rate', () => {
  const rate = () => screen.getByTestId('project-rate').textContent!.replace(/\s/g, ' ')

  it('is a number with its currency', () => {
    setup({ rates: RATES })
    expect(rate()).toBe('1 500 USDT')
  })

  it.each([{ rate: null }, { currency: null }])('is absent when masked: %j', (over) => {
    setup({}, over)
    expect(screen.queryByTestId('project-rate')).toBeNull()
  })

  it.each([
    // 100 EUR * (44 / 40) and 4000 UAH / 40
    ['EUR', 100, '100 EUR ≈ $110,00'],
    ['UAH', 4000, '4 000 UAH ≈ $100,00'],
    ['USD', 100, '100 USD'],
  ])('%s: the worth in dollars beside another currency', (currency, amount, text) => {
    setup({ rates: RATES }, { currency, rate: amount })
    expect(rate()).toBe(text)
  })

  it('no worth in dollars until the rates are loaded', () => {
    setup({ rates: undefined }, { currency: 'EUR', rate: 100 })
    expect(rate()).toBe('100 EUR')
  })
})
