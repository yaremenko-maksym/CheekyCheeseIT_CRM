/**
 * Desktop Users table (Task 2.1 slice 3, spec `docs/design/screens/users/users.md` §2.1, §2.4
 * and §3): toolbar, columns, row anatomy and actions per role, sort headers, states matrix.
 */
import { fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { onlineManager } from '@tanstack/react-query'
import {
  TECHNICAL_ROLE_LABELS,
  formatDate,
  type TechnicalRole,
  type UserProfileDto,
} from '@crm/shared'
import { i18n } from '@/lib/i18n'
import { useRegisteredShortcuts } from '@/lib/shortcuts'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { UsersDeskTable, type UsersDeskTableProps } from '../components/UsersDeskTable'
import { usersRelativeDate, type UsersSearch } from '../users-search'

// The table's own measurements: its width (`null` before layout: every column shows) and the pointer.
// `field` is the width the search field is drawn at (`null`: not laid out, the nominal width holds).
const layout = { width: null as number | null, coarse: false, field: null as number | null }
vi.mock('../use-desk-layout', async () => {
  const { useLayoutEffect, useReducer } = await import('react')
  return {
    // The ref is empty on the first render, so one more render reads which element is measured.
    useElementWidth: (ref: { current: HTMLElement | null }) => {
      const [, again] = useReducer((n: number) => n + 1, 0)
      useLayoutEffect(again, [again])
      return ref.current?.dataset.testid === 'users-desk-search-field' ? layout.field : layout.width
    },
    useCoarsePointer: () => layout.coarse,
  }
})
/** The table widths of the 1024, 1280 and 1440 px viewports. */
const W1024 = 726
const W1280 = 982
const W1440 = 1142

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>()
  return {
    ...actual,
    Link: ({
      children,
      to,
      params,
      ...rest
    }: {
      children?: ReactNode
      to?: string
      params?: { userId?: string }
    }) => (
      <a href={(to ?? '#').replace('$userId', params?.userId ?? '')} {...rest}>
        {children}
      </a>
    ),
  }
})

const restore = { mutate: vi.fn(), isPending: false }
const restoreArgs: unknown[][] = []
vi.mock('@/hooks/use-user-profile', () => ({
  useGuardedUnarchive: (...args: unknown[]) => {
    restoreArgs.push(args)
    return restore
  },
}))

function makeUser(overrides: Partial<UserProfileDto> = {}): UserProfileDto {
  return {
    id: 'u-1',
    email: 'olena@example.com',
    displayName: 'Олена Коваль',
    avatarUrl: null,
    avatarDocumentId: null,
    role: 'JUNIOR',
    telegram: null,
    phone: null,
    techStack: null,
    technicalRoles: [],
    archivedAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  } as UserProfileDto
}

const ME = 'me-1'

function setup(
  props: Partial<UsersDeskTableProps> & { search?: UsersSearch; all?: UserProfileDto[] } = {},
) {
  const all = props.all ?? [makeUser()]
  const handlers = {
    onSearchChange: vi.fn(),
    onRetry: vi.fn(),
    onCreate: vi.fn(),
    onEdit: vi.fn(),
    onArchive: vi.fn(),
    onRestored: vi.fn(),
  }
  render(
    <UsersDeskTable
      meId={ME}
      restored={new Set()}
      search={props.search ?? {}}
      users={all}
      filtered={all}
      pending={false}
      showSkeleton={false}
      failed={false}
      selectedId={null}
      {...handlers}
      {...props}
    />,
    { wrapper: I18nTestProvider },
  )
  return handlers
}

type SetupProps = Partial<UsersDeskTableProps> & { search?: UsersSearch; all?: UserProfileDto[] }
/** `setup` with a `rerender` that keeps the handlers and takes new props (and the new `layout`). */
function setupWith(props: SetupProps = {}) {
  const handlers = {
    onSearchChange: vi.fn(),
    onRetry: vi.fn(),
    onCreate: vi.fn(),
    onEdit: vi.fn(),
    onArchive: vi.fn(),
    onRestored: vi.fn(),
  }
  const ui = (next: SetupProps) => {
    const all = next.all ?? [makeUser()]
    return (
      <UsersDeskTable
        meId={ME}
        restored={new Set()}
        search={next.search ?? {}}
        users={all}
        filtered={all}
        pending={false}
        showSkeleton={false}
        failed={false}
        selectedId={null}
        {...handlers}
        {...next}
      />
    )
  }
  const view = render(ui(props), { wrapper: I18nTestProvider })
  return { handlers, rerender: (next: SetupProps = props) => view.rerender(ui(next)) }
}

const row = (id = 'u-1') => within(screen.getByTestId(`user-row-${id}`))
const sortButton = (name: string) =>
  within(screen.getByRole('columnheader', { name })).getByRole('button', { name })
const headers = () => screen.getAllByRole('columnheader').map((th) => th.textContent)

beforeEach(async () => {
  await loadCatalog('uk')
  restore.mutate.mockClear()
  restoreArgs.length = 0
  restore.isPending = false
  layout.width = null
  layout.coarse = false
  layout.field = null
  onlineManager.setOnline(true)
})

afterEach(() => {
  onlineManager.setOnline(true)
  vi.restoreAllMocks()
})

const tracks = () =>
  screen.getAllByTestId('users-track').map((col) => [col.dataset.track, col.style.width])
/** Rendered chip widths by label, as the browser would measure them; the cell is `cell` px wide. */
function measureChips(widths: Record<string, number>, cell = 166) {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return widths[this.textContent ?? ''] ?? 0
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(cell)
}

describe('desktop table: columns and row anatomy', () => {
  it('names the columns in the drawn order, actions last', () => {
    setup()
    expect(headers()).toEqual([
      'Користувач',
      'Роль',
      'Email',
      'Додано',
      'Технології',
      'Telegram',
      'Дії',
    ])
    expect(screen.getByTestId('users-desk-table')).toHaveAttribute('data-columns', 'live')
  })

  it('draws a row: profile link, role, mail link, relative added date', () => {
    const user = makeUser()
    setup({ all: [user] })
    // The localized profile action is the link's name; the visible text is the person's name.
    const name = row().getByRole('link', { name: 'Відкрити профіль Олена Коваль' })
    expect(name).toHaveTextContent(/^Олена Коваль$/)
    // The picture says nothing that the name beside it does not say.
    expect(row().getByTestId('user-avatar')).toHaveAttribute('aria-hidden', 'true')
    expect(name).toHaveAttribute('href', '/profile/u-1')
    expect(name).not.toHaveAttribute('aria-describedby')
    expect(row().getByTestId('user-role')).toHaveTextContent(/^Джуніор$/)
    // The space is the test library's reading of `<wbr>`; a browser reads one word.
    const mail = row().getByRole('link', { name: 'olena @example. com' })
    expect(mail).toHaveAttribute('href', 'mailto:olena@example.com')
    expect(row().getByTestId('user-added')).toHaveTextContent(
      usersRelativeDate(user.createdAt, 'uk', 'щойно'),
    )
    expect(row().getByTestId('user-added')).toHaveAttribute(
      'title',
      formatDate(user.createdAt, 'uk'),
    )
    expect(screen.getByTestId('user-row-u-1')).not.toHaveAttribute('data-archived')
    expect(screen.getByTestId('user-row-u-1')).toHaveAttribute('aria-selected', 'false')
  })

  it('links a Telegram handle and says when there is none', () => {
    setup({
      all: [makeUser({ telegram: '@olena_k' }), makeUser({ id: 'u-2', displayName: 'Інший' })],
    })
    expect(row().getByRole('link', { name: '@olena_ k' })).toHaveAttribute(
      'href',
      'https://t.me/olena_k',
    )
    expect(row('u-2').getByTestId('user-telegram')).toHaveTextContent(/^Не вказано$/)
  })

  it('shows an invalid saved Telegram handle as text, never as a link', () => {
    setup({ all: [makeUser({ telegram: '@bad/name' })] })
    const cell = row().getByTestId('user-telegram')
    expect(cell).toHaveTextContent(/^@bad\/name$/)
    expect(within(cell).queryByRole('link')).not.toBeInTheDocument()
  })

  it('says «щойно» for a user added today', () => {
    setup({ all: [makeUser({ createdAt: new Date() })] })
    expect(row().getByTestId('user-added')).toHaveTextContent(/^щойно$/)
  })

  it('shows the stack of a non-senior and the technical roles of a senior', () => {
    // The shortest technical-role label, so the chip fits the track whole.
    const TECH_ROLE = (Object.keys(TECHNICAL_ROLE_LABELS) as TechnicalRole[]).sort(
      (a, b) => i18n._(TECHNICAL_ROLE_LABELS[a]).length - i18n._(TECHNICAL_ROLE_LABELS[b]).length,
    )[0]!
    setup({
      all: [
        makeUser({ techStack: ['Vue', 'TypeScript'], technicalRoles: [TECH_ROLE] }),
        makeUser({
          id: 'u-2',
          role: 'SENIOR',
          techStack: ['Rust'],
          technicalRoles: [TECH_ROLE],
        }),
        makeUser({ id: 'u-3' }),
      ],
    })
    expect(
      row()
        .getAllByTestId('user-chip')
        .map((c) => c.textContent),
    ).toEqual(['Vue', 'TypeScript'])
    // Nothing is folded, so there is no «+N» chip.
    expect(row().queryByRole('button', { name: /^Ще/ })).not.toBeInTheDocument()
    expect(
      row('u-2')
        .getAllByTestId('user-chip')
        .map((c) => c.textContent),
    ).toEqual([i18n._(TECHNICAL_ROLE_LABELS[TECH_ROLE])])
    expect(row('u-3').getByTestId('user-tech')).toHaveTextContent(/^Немає$/)
  })

  it('folds the chips that do not fit behind a named «+N» that opens their list', async () => {
    // «React» 51 px + 50 for «+N» fits the 166 px cell; «JavaScript» (104) + gap + 50 does not.
    measureChips({ React: 51, JavaScript: 104 })
    setup({ all: [makeUser({ techStack: ['React', 'JavaScript', 'Go'] })] })
    expect(
      row()
        .getAllByTestId('user-chip')
        .map((c) => c.textContent),
    ).toEqual(['React'])
    const more = row().getByRole('button', { name: 'Ще 2: JavaScript, Go' })
    expect(more).toHaveTextContent(/^\+2$/)
    await userEvent.click(more)
    const list = within(screen.getByRole('dialog', { name: 'Ще 2' }))
    expect(list.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['JavaScript', 'Go'])
    // The folded candidates stay measurable, out of sight and out of the accessibility tree.
    const [hidden, ...others] = row().getAllByTestId('user-chip-folded')
    expect(others.map((c) => c.textContent)).toEqual(['Go'])
    expect(hidden).toHaveTextContent(/^JavaScript$/)
    expect(hidden).toHaveAttribute('aria-hidden', 'true')
    expect(hidden).toHaveClass('invisible', 'absolute')
    expect(row().getByTestId('user-chip')).not.toHaveClass('invisible')
    expect(row().getByTestId('user-chip')).not.toHaveAttribute('aria-hidden')
  })

  it('wraps the first name when it is too wide for the cell, never cuts it and never shows «+N» alone', () => {
    // A wide-letter label: 130 px + 50 for «+N» is over the 166 px cell.
    measureChips({ WWWWWWWWMMMM: 130, Go: 30 })
    setup({ all: [makeUser({ techStack: ['WWWWWWWWMMMM', 'Go', 'Rust'] })] })
    const chip = row().getByTestId('user-chip')
    expect(chip).toHaveTextContent(/^WWWWWWWWMMMM$/)
    expect(chip).toHaveClass('h-auto', 'max-w-full', '[overflow-wrap:anywhere]')
    expect(row().getByTestId('user-chips')).toHaveClass('min-h-6', 'flex-wrap')
    expect(chip).not.toHaveClass('invisible')
    expect(chip).not.toHaveClass('whitespace-nowrap')
    const more = row().getByRole('button', { name: 'Ще 2: Go, Rust' })
    expect(more).toHaveTextContent(/^\+2$/)
    expect(more).toHaveClass('min-h-11', 'min-w-11', 'focus-visible:ring-2')
  })

  it('wraps the only technology without any «+N»', () => {
    measureChips({ WWWWWWWWWWWWMMMM: 190 })
    setup({ all: [makeUser({ techStack: ['WWWWWWWWWWWWMMMM'] })] })
    expect(row().getByTestId('user-chip')).toHaveClass('h-auto', 'max-w-full')
    expect(row().queryByRole('button', { name: /^Ще/ })).not.toBeInTheDocument()
  })

  it('keeps a chip that fits on one line', () => {
    measureChips({ Go: 30 })
    setup({ all: [makeUser({ techStack: ['Go'] })] })
    expect(row().getByTestId('user-chip')).toHaveClass('whitespace-nowrap')
    expect(row().getByTestId('user-chips')).toHaveClass('h-6')
    expect(row().getByTestId('user-chips')).not.toHaveClass('flex-wrap')
  })

  it('shows as many whole chips as the cell holds, not two at most', () => {
    // 4 × 30 + 3 × 6 = 138 px, and with «+N» for the fifth three of them fit: 102 + 50 > 146, so two.
    measureChips({ Go: 30, C: 30, R: 30, D: 30, Vue: 30 }, 146)
    const chips = (id: string) =>
      row(id)
        .getAllByTestId('user-chip')
        .map((c) => c.textContent)
    setup({
      all: [
        makeUser({ techStack: ['Go', 'C', 'R', 'D'] }),
        makeUser({ id: 'u-2', techStack: ['Go', 'C', 'R', 'D', 'Vue'] }),
      ],
    })
    expect(chips('u-1')).toEqual(['Go', 'C', 'R', 'D'])
    expect(chips('u-2')).toEqual(['Go', 'C'])
    expect(row('u-2').getByRole('button', { name: 'Ще 3: R, D, Vue' })).toBeInTheDocument()
  })

  it('measures again when the labels change, and stops watching the old chips', () => {
    const observers: Array<{ live: boolean }> = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private entry = { live: true }
        constructor() {
          observers.push(this.entry)
        }
        observe() {}
        disconnect() {
          this.entry.live = false
        }
      },
    )
    measureChips({ ab: 90, c: 20, a: 20, bc: 150 })
    const chips = () =>
      row()
        .queryAllByTestId('user-chip')
        .map((c) => c.textContent)
    const view = setupWith({ all: [makeUser({ techStack: ['ab', 'c'] })] })
    expect(chips()).toEqual(['ab', 'c'])
    const first = observers.length
    // Another list whose labels join to the same letters: «bc» no longer fits beside «a».
    view.rerender({ all: [makeUser({ techStack: ['a', 'bc'] })] })
    expect(chips()).toEqual(['a'])
    expect(row().getByRole('button', { name: 'Ще 1: bc' })).toBeInTheDocument()
    expect(observers.slice(0, first).every((o) => !o.live)).toBe(true)
    expect(observers.at(-1)!.live).toBe(true)
    vi.unstubAllGlobals()
  })

  it('fits by the measured cell, not by a fixed budget', () => {
    // The same two chips: whole in a 166 px cell, the second folded in a 120 px one.
    measureChips({ Vue: 38, TypeScript: 84 }, 120)
    setup({ all: [makeUser({ techStack: ['Vue', 'TypeScript'] })] })
    expect(
      row()
        .getAllByTestId('user-chip')
        .map((c) => c.textContent),
    ).toEqual(['Vue'])
    expect(row().getByRole('button', { name: 'Ще 1: TypeScript' })).toBeInTheDocument()
  })

  it('uses the track budget while the cell has no width yet', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.textContent === 'Vue' ? 82 : 84
    })
    // 82 + 6 + 84 = 172 px: over the 166 px the 190 px track leaves, so the second chip folds.
    setup({ all: [makeUser({ techStack: ['Vue', 'TypeScript'] })] })
    expect(row().getAllByTestId('user-chip')).toHaveLength(1)
  })

  it('marks the viewer’s own row', () => {
    setup({ all: [makeUser({ id: ME, role: 'ADMIN' })] })
    expect(row(ME).getByTestId('user-you-pill')).toHaveTextContent(/^Ви$/)
    expect(screen.getByTestId(`user-row-${ME}`)).toHaveAttribute('data-self', 'true')
  })

  it('has no «Ви» pill on another user’s row', () => {
    setup()
    expect(row().queryByTestId('user-you-pill')).not.toBeInTheDocument()
    expect(screen.getByTestId('user-row-u-1')).not.toHaveAttribute('data-self')
  })

  it('shows why a row matched when the match is in a field the row may hide', () => {
    setup({ all: [makeUser({ telegram: '@olena_k' })], search: { q: 'lena_' } })
    const reason = row().getByTestId('user-match')
    expect(reason).toHaveTextContent(/^Telegram: @olena_k$/)
    // The reason is read with the link: it describes it.
    expect(row().getByTestId('user-name')).toHaveAttribute('aria-describedby', reason.id)
    expect(reason.id).not.toBe('')
    expect(within(reason).getByText('lena_').tagName).toBe('MARK')
  })

  it('shows no match line without a query', () => {
    // Whatever the hidden fields hold: any non-empty stand-in for a missing query would match one.
    setup({ all: [makeUser({ telegram: '@olena_k', techStack: ['Stryker was here!'] })] })
    expect(row().queryByTestId('user-match')).not.toBeInTheDocument()
  })

  it('names a technology match', () => {
    setup({ all: [makeUser({ techStack: ['Kotlin'] })], search: { q: 'kot' } })
    expect(row().getByTestId('user-match')).toHaveTextContent(/^Технології: Kotlin$/)
  })

  it('marks the selected row and no other', () => {
    setup({ all: [makeUser(), makeUser({ id: 'u-2' })], selectedId: 'u-2' })
    expect(screen.getByTestId('user-row-u-2')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('user-row-u-1')).toHaveAttribute('aria-selected', 'false')
    expect(within(screen.getByTestId('user-row-u-2')).getAllByRole('cell')[0]).toHaveClass(
      'group-aria-selected:shadow-[inset_2px_0_0_var(--primary)]',
    )
  })
})

describe('desktop table: row actions', () => {
  it('edits from the pencil and from the menu, archives from the menu', async () => {
    const user = makeUser()
    const h = setup({ all: [user] })
    const pencil = row().getByRole('button', { name: 'Редагувати Олена Коваль' })
    // The legacy row's test ids stay on the equivalent controls (E2E specs).
    expect(pencil).toHaveAttribute('data-testid', 'user-row-edit-u-1')
    await userEvent.click(pencil)
    expect(h.onEdit).toHaveBeenCalledTimes(1)
    expect(h.onEdit).toHaveBeenLastCalledWith(user, 'user-row-edit-u-1')

    const more = row().getByRole('button', { name: 'Дії: Олена Коваль' })
    expect(more).toHaveAttribute('data-testid', 'user-row-menu-u-1')
    await userEvent.click(more)
    expect(screen.getByRole('menu')).toHaveAttribute('aria-label', 'Дії з користувачем')
    expect(screen.getByRole('menu')).not.toHaveAttribute('data-self')
    const menu = within(screen.getByRole('menu'))
    expect(menu.getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Відкрити профіль',
      'Редагувати',
      'Архівувати',
    ])
    expect(menu.getByRole('menuitem', { name: 'Відкрити профіль' })).toHaveAttribute(
      'href',
      '/profile/u-1',
    )
    // 36 px items under a fine pointer, 44 px under a coarse one.
    for (const item of menu.getAllByRole('menuitem'))
      expect(item).toHaveClass('min-h-9', 'pointer-coarse:min-h-11')
    await userEvent.click(menu.getByRole('menuitem', { name: 'Редагувати' }))
    expect(h.onEdit).toHaveBeenCalledTimes(2)
    // The menu names its trigger as the opener: the item itself is gone once the menu closes.
    expect(h.onEdit).toHaveBeenLastCalledWith(user, 'user-row-menu-u-1')

    // Opened again and only closed, the menu opens no form.
    await userEvent.click(row().getByRole('button', { name: 'Дії: Олена Коваль' }))
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(h.onEdit).toHaveBeenCalledTimes(2)

    await userEvent.click(row().getByRole('button', { name: 'Дії: Олена Коваль' }))
    const archive = screen.getByRole('menuitem', { name: 'Архівувати' })
    expect(archive).toHaveAttribute('data-testid', 'user-row-archive-u-1')
    await userEvent.click(archive)
    expect(h.onArchive).toHaveBeenCalledTimes(1)
    expect(h.onArchive).toHaveBeenLastCalledWith(user, 'user-row-menu-u-1')
    expect(restore.mutate).not.toHaveBeenCalled()
  })

  it('refuses to archive the viewer, with the reason in the menu', async () => {
    const h = setup({ all: [makeUser({ id: ME, role: 'ADMIN', displayName: 'Я Сам' })] })
    expect(row(ME).getByRole('button', { name: 'Редагувати Я Сам' })).toBeInTheDocument()
    await userEvent.click(row(ME).getByRole('button', { name: 'Дії: Я Сам' }))
    // The wider self menu: the reason sits beside the label.
    expect(screen.getByRole('menu')).toHaveAttribute('data-self', 'true')
    const item = screen.getByRole('menuitem', { name: /Архівувати/ })
    expect(item).toHaveAttribute('aria-disabled', 'true')
    expect(item).toHaveTextContent(/^АрхівуватиНе можна архівувати себе$/)
    // Only the label is dimmed; the reason line keeps its contrast.
    expect(within(item).getByText('Архівувати')).toHaveClass('opacity-50')
    expect(within(item).getByText('Не можна архівувати себе')).not.toHaveClass('opacity-50')
    await userEvent.click(item, { pointerEventsCheck: 0 })
    expect(h.onArchive).not.toHaveBeenCalled()
  })

  it('gives no reason line on a row that can be archived', async () => {
    setup()
    await userEvent.click(row().getByRole('button', { name: 'Дії: Олена Коваль' }))
    const item = screen.getByRole('menuitem', { name: 'Архівувати' })
    expect(item).not.toHaveAttribute('aria-disabled')
    expect(item).toHaveTextContent(/^Архівувати$/)
    expect(within(item).getByText('Архівувати')).not.toHaveClass('opacity-50')
  })

  it('offers nothing on another admin’s row and keeps the slot', () => {
    setup({ all: [makeUser({ role: 'ADMIN' })] })
    expect(row().getByTestId('user-actions-slot')).toBeEmptyDOMElement()
    expect(row().queryByRole('button')).not.toBeInTheDocument()
  })

  it('offers only restore on an archived row, dimmed, with the archive date', async () => {
    const archivedAt = new Date('2026-03-05T10:00:00.000Z')
    const user = makeUser({ archivedAt, role: 'SENIOR' })
    const h = setup({ all: [user], search: { status: 'archived' } })
    expect(screen.getByTestId('user-row-u-1')).toHaveAttribute('data-archived', 'true')
    // Dimmed through the row's archived flag: the avatar, the name block and the role.
    expect(row().getByTestId('user-avatar')).toHaveClass(
      'group-data-[archived=true]:[&>span]:bg-surface',
      'group-data-[archived=true]:[&>span]:text-muted-foreground',
    )
    expect(row().getByTestId('user-name')).toHaveClass(
      'group-data-[archived=true]:text-muted-foreground',
    )
    expect(row().getByTestId('user-role')).toHaveClass(
      'group-data-[archived=true]:text-muted-foreground',
    )
    expect(row().getByTestId('user-archived')).toHaveTextContent(formatDate(archivedAt, 'uk'))
    expect(row().getAllByRole('button')).toHaveLength(1)
    expect(row().getByRole('button')).toHaveAttribute('data-testid', 'user-row-unarchive-u-1')
    await userEvent.click(row().getByRole('button', { name: 'Відновити з архіву Олена Коваль' }))
    expect(restore.mutate).toHaveBeenCalledTimes(1)
    expect(restoreArgs.at(-1)).toEqual([
      'u-1',
      { name: 'Олена Коваль', role: 'SENIOR', onRestored: expect.any(Function) },
    ])
    expect(h.onEdit).not.toHaveBeenCalled()
    expect(h.onArchive).not.toHaveBeenCalled()
    expect(row().queryByText('Відновлення')).not.toBeInTheDocument()
  })

  it.each(['DROP', 'HR'] as const)('tells the restore hook that the user is a %s', (role) => {
    setup({ all: [makeUser({ role, archivedAt: new Date('2026-03-05T10:00:00.000Z') })] })
    expect(restoreArgs.at(-1)).toEqual([
      'u-1',
      { name: 'Олена Коваль', role, onRestored: expect.any(Function) },
    ])
  })

  it('keeps the restore label while pending and sends nothing twice', async () => {
    restore.isPending = true
    setup({ all: [makeUser({ archivedAt: new Date('2026-03-05T10:00:00.000Z') })] })
    const button = row().getByRole('button', { name: 'Відновити з архіву Олена Коваль' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(row().getByText('Відновлення')).toHaveAttribute('role', 'status')
    await userEvent.click(button)
    expect(restore.mutate).not.toHaveBeenCalled()
  })

  it('keeps the action controls in the tab order while they are hidden from the pointer', () => {
    setup()
    const slot = row().getByTestId('user-actions-slot')
    expect(slot).toHaveClass(
      'opacity-0',
      'group-hover:opacity-100',
      'group-focus-within:opacity-100',
      'group-aria-selected:opacity-100',
      'pointer-coarse:opacity-100',
      'has-[[data-state=open]]:opacity-100',
    )
    const pencil = row().getByRole('button', { name: 'Редагувати Олена Коваль' })
    expect(pencil).not.toHaveAttribute('tabindex')
    // 32 px under a fine pointer, 44 px under a coarse one.
    expect(pencil).toHaveClass('h-8', 'w-8', 'pointer-coarse:h-11', 'pointer-coarse:w-11')
    expect(row().getByTestId('user-name')).toHaveClass('hover:underline', 'focus-visible:ring-2')
    expect(sortButton('Користувач')).toHaveClass('pointer-coarse:h-11', 'focus-visible:ring-2')
  })
})

describe('desktop table: archive column', () => {
  const archived = makeUser({ id: 'a-1', archivedAt: new Date('2026-03-05T10:00:00.000Z') })

  it('adds «Архівовано» before «Додано» on the archive tab', () => {
    setup({ all: [archived], search: { status: 'archived' } })
    expect(headers()).toEqual([
      'Користувач',
      'Роль',
      'Email',
      'Архівовано',
      'Додано',
      'Технології',
      'Telegram',
      'Дії',
    ])
    expect(screen.getByTestId('users-desk-table')).toHaveAttribute('data-columns', 'archive')
  })

  it('keeps the column on an empty archive tab', () => {
    setup({ all: [], search: { status: 'archived' } })
    expect(headers()).toContain('Архівовано')
  })

  it('adds it under «Усі», with an empty cell for a live row', () => {
    setup({ all: [makeUser(), archived], search: { status: 'all' } })
    expect(headers()).toContain('Архівовано')
    expect(row().getByTestId('user-archived')).toBeEmptyDOMElement()
  })

  // SOL-U3-M-5: the column belongs to the status, not to the rows that came back.
  it('keeps it under «Усі» when every returned user is active, loaded or still loading', () => {
    const { rerender } = setupWith({ all: [makeUser()], search: { status: 'all' } })
    expect(headers()).toContain('Архівовано')
    expect(row().getByTestId('user-archived')).toBeEmptyDOMElement()
    expect(screen.getByTestId('users-desk-table')).toHaveAttribute('data-columns', 'archive')
    rerender({ users: undefined, filtered: [], search: { status: 'all' }, showSkeleton: true })
    expect(headers()).toContain('Архівовано')
  })

  it('never has it on the active tab, whatever rows are held', () => {
    setup({ all: [makeUser(), archived] })
    expect(headers()).not.toContain('Архівовано')
    expect(row().queryByTestId('user-archived')).not.toBeInTheDocument()
    expect(screen.getByTestId('users-desk-table')).toHaveAttribute('data-columns', 'live')
  })

  it('dims the technology chips of an archived row with the rest of it', () => {
    setup({
      all: [
        makeUser({
          id: 'a-1',
          archivedAt: new Date('2026-03-05T10:00:00.000Z'),
          techStack: ['Go'],
        }),
      ],
      search: { status: 'archived' },
    })
    expect(row('a-1').getByTestId('user-chip')).toHaveClass(
      'group-data-[archived=true]:text-muted-foreground',
    )
  })

  it('moves the email under the name where the archive column leaves it under 240 px', () => {
    layout.width = W1024
    setup({ all: [archived], search: { status: 'archived' } })
    expect(headers()).toEqual(['Користувач', 'Роль', 'Архівовано', 'Дії'])
    expect(screen.getByTestId('users-desk-table')).toHaveAttribute('data-density', 'stacked')
    // Its own mail link under the name link, never part of the profile link.
    const stacked = row('a-1').getByTestId('user-email-stacked')
    expect(stacked).toHaveAttribute('href', 'mailto:olena@example.com')
    expect(stacked).toHaveClass('[overflow-wrap:anywhere]')
    expect(row('a-1').getByTestId('user-name')).not.toContainElement(stacked)
    expect(row('a-1').getByTestId('user-name-cell')).toHaveAttribute('data-stacked', 'true')
    expect(row('a-1').queryByTestId('user-email')).not.toBeInTheDocument()
    // The name track is the flexible one.
    expect(tracks()).toEqual([
      ['user', ''],
      ['role', '116px'],
      ['archived', '124px'],
      ['actions', '84px'],
    ])
  })

  it('keeps the email column on the archive tab where it still has 240 px', () => {
    layout.width = W1280
    setup({ all: [archived], search: { status: 'archived' } })
    expect(headers()).toEqual(['Користувач', 'Роль', 'Email', 'Архівовано', 'Додано', 'Дії'])
    expect(screen.getByTestId('users-desk-table')).toHaveAttribute('data-density', 'normal')
    expect(row('a-1').queryByTestId('user-email-stacked')).not.toBeInTheDocument()
  })

  it('has no stacked email while the email column never drops', () => {
    setup()
    expect(row().queryByTestId('user-email-stacked')).not.toBeInTheDocument()
    expect(row().getByTestId('user-name-cell')).not.toHaveAttribute('data-stacked')
  })
})

describe('desktop table: sort', () => {
  const sortOf = (name: string) =>
    screen.getByRole('columnheader', { name }).getAttribute('aria-sort')

  it('marks the sorted column and its direction', () => {
    setup()
    expect(sortOf('Користувач')).toBe('ascending')
    expect(sortOf('Роль')).toBe('none')
    expect(sortOf('Додано')).toBe('none')
    expect(screen.getByRole('columnheader', { name: 'Email' })).not.toHaveAttribute('aria-sort')
  })

  it('marks a descending sort', () => {
    setup({ search: { sort: '-added' } })
    expect(sortOf('Додано')).toBe('descending')
    expect(sortOf('Користувач')).toBe('none')
  })

  it('flips the direction of the sorted column', async () => {
    const h = setup()
    await userEvent.click(sortButton('Користувач'))
    expect(h.onSearchChange).toHaveBeenLastCalledWith({ sort: '-name' })
  })

  it('flips a descending sort back', async () => {
    const h = setup({ search: { sort: '-role' } })
    await userEvent.click(sortButton('Роль'))
    expect(h.onSearchChange).toHaveBeenLastCalledWith({ sort: 'role' })
  })

  it('starts another column on its first order: A to Z, newest first', async () => {
    const h = setup()
    await userEvent.click(sortButton('Роль'))
    expect(h.onSearchChange).toHaveBeenLastCalledWith({ sort: 'role' })
    await userEvent.click(sortButton('Додано'))
    expect(h.onSearchChange).toHaveBeenLastCalledWith({ sort: '-added' })
  })

  it('offers the six orders in the sort menu, named with the current one', async () => {
    layout.width = W1024
    const h = setup({ search: { sort: '-name' } })
    // Spoken, not the «Я → А» glyphs (spec §2.4: «Сортування: ім’я, за зростанням»).
    const trigger = screen.getByRole('button', { name: 'Сортування: ім’я, за спаданням' })
    expect(trigger).toHaveTextContent(/^Сортування$/)
    expect(trigger).toHaveClass('pointer-coarse:h-11', 'focus-visible:ring-2')
    await userEvent.click(trigger)
    expect(screen.getByRole('menu')).toHaveAttribute('aria-label', 'Сортування')
    const items = screen.getAllByRole('menuitemradio')
    expect(items.map((i) => i.getAttribute('aria-label'))).toEqual([
      'За ім’ям А → Я',
      'За ім’ям Я → А',
      'За роллю А → Я',
      'За роллю Я → А',
      'Спочатку нові Додано',
      'Спочатку старі Додано',
    ])
    expect(items.map((i) => i.getAttribute('aria-checked'))).toEqual([
      'false',
      'true',
      'false',
      'false',
      'false',
      'false',
    ])
    // The chosen option alone is bold and carries the trailing check.
    expect(within(items[1]!).getByTestId('option-check')).toBeInTheDocument()
    expect(within(items[1]!).getByText('За ім’ям')).toHaveClass('font-semibold')
    expect(within(items[0]!).queryByTestId('option-check')).not.toBeInTheDocument()
    expect(within(items[0]!).getByText('За ім’ям')).not.toHaveClass('font-semibold')
    for (const item of items) expect(item).toHaveClass('min-h-10', 'pointer-coarse:min-h-11')
    await userEvent.click(items[4]!)
    expect(h.onSearchChange).toHaveBeenLastCalledWith({ sort: '-added' })
  })

  it.each([
    ['name', 'Сортування: ім’я, за зростанням'],
    ['role', 'Сортування: роль, за зростанням'],
    ['-role', 'Сортування: роль, за спаданням'],
    ['-added', 'Сортування: додано, спочатку нові'],
    ['added', 'Сортування: додано, спочатку старі'],
  ] as const)('names the %s order on the sort button', (sort, name) => {
    layout.width = W1024
    setup({ search: { sort } })
    expect(screen.getByRole('button', { name })).toBeInTheDocument()
  })
})

describe('desktop table: toolbar', () => {
  it('writes the search text with replace and caps it at 200 characters', () => {
    const h = setup()
    const box = screen.getByRole('searchbox', { name: 'Пошук користувачів' })
    expect(box).toHaveAttribute('data-testid', 'users-desk-search')
    expect(box).toHaveAttribute('maxLength', '200')
    expect(box).toHaveAttribute('placeholder', 'Ім’я, email, Telegram')
    expect(box).toHaveValue('')
    fireEvent.change(box, { target: { value: 'ол' } })
    expect(h.onSearchChange).toHaveBeenLastCalledWith({ q: 'ол' }, { replace: true })
  })

  it('drops the parameter when the box is emptied by hand', () => {
    const h = setup({ search: { q: 'ол' } })
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } })
    expect(h.onSearchChange).toHaveBeenLastCalledWith({ q: undefined }, { replace: true })
  })

  it('offers to clear a search only when there is one', async () => {
    const h = setup({ search: { q: 'ол' } })
    expect(screen.getByRole('searchbox')).toHaveValue('ол')
    const clear = screen.getByRole('button', { name: 'Очистити пошук' })
    expect(clear).toHaveClass('pointer-coarse:h-11', 'pointer-coarse:w-11')
    await userEvent.click(clear)
    // Strict: the patch names `q`, so the address drops it.
    expect(h.onSearchChange.mock.calls.at(-1)).toStrictEqual([{ q: undefined }, { replace: true }])
    expect(screen.getByRole('searchbox')).toHaveValue('')
    expect(screen.queryByRole('button', { name: 'Очистити пошук' })).toBeNull()
  })

  it('has no clear button for an empty search', () => {
    setup()
    expect(screen.queryByRole('button', { name: 'Очистити пошук' })).not.toBeInTheDocument()
  })

  it('focuses the search with «/»', () => {
    setup()
    fireEvent.keyDown(document.body, { key: '/' })
    expect(screen.getByRole('searchbox')).toHaveFocus()
  })

  it('switches the status from the three radios, one of them in the tab order', async () => {
    const h = setup({ search: { status: 'archived' }, all: [] })
    expect(screen.getByRole('radiogroup', { name: 'Статус' })).toHaveAttribute(
      'data-testid',
      'users-status-tabs',
    )
    const group = within(screen.getByRole('radiogroup', { name: 'Статус' }))
    const radios = group.getAllByRole('radio')
    expect(radios.map((r) => r.textContent)).toEqual(['Активні', 'Архів', 'Усі'])
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false'])
    expect(radios.map((r) => r.tabIndex)).toEqual([-1, 0, -1])
    expect(radios.map((r) => r.dataset.testid)).toEqual([
      undefined,
      'users-toggle-archived',
      undefined,
    ])
    await userEvent.click(radios[2]!)
    expect(h.onSearchChange).toHaveBeenLastCalledWith({ status: 'all' })
  })

  it('steps the status with the arrow keys, wrapping, and moves focus', () => {
    const h = setup()
    const radios = screen.getAllByRole('radio')
    radios[0]!.focus()
    fireEvent.keyDown(radios[0]!, { key: 'ArrowLeft' })
    expect(h.onSearchChange).toHaveBeenLastCalledWith({ status: 'all' })
    expect(radios[2]).toHaveFocus()
    fireEvent.keyDown(radios[0]!, { key: 'ArrowRight' })
    expect(h.onSearchChange).toHaveBeenLastCalledWith({ status: 'archived' })
    expect(radios[1]).toHaveFocus()
    h.onSearchChange.mockClear()
    fireEvent.keyDown(radios[0]!, { key: 'ArrowDown' })
    expect(h.onSearchChange).not.toHaveBeenCalled()
  })

  it('picks a role from the chip menu', async () => {
    const h = setup()
    const chip = within(screen.getByTestId('users-role-chip'))
    expect(screen.getByTestId('users-role-chip')).not.toHaveAttribute('data-active')
    expect(chip.getAllByRole('button')).toHaveLength(1)
    expect(chip.getByRole('button', { name: 'Роль' })).toHaveClass('focus-visible:ring-2')
    await userEvent.click(chip.getByRole('button', { name: 'Роль' }))
    expect(screen.getByRole('menu')).toHaveAttribute('aria-label', 'Фільтр за роллю')
    expect(screen.getByRole('menuitemradio', { name: 'Усі ролі' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Сеньйор' }))
    expect(h.onSearchChange).toHaveBeenLastCalledWith({ role: 'SENIOR' })
  })

  it('names the chosen role on the chip and resets it', async () => {
    const h = setup({ search: { role: 'SENIOR' } })
    const chip = within(screen.getByTestId('users-role-chip'))
    expect(screen.getByTestId('users-role-chip')).toHaveAttribute('data-active', 'true')
    expect(chip.getByRole('button', { name: 'Роль: Сеньйор' })).toBeInTheDocument()
    const reset = chip.getByRole('button', { name: 'Скинути роль' })
    expect(reset).toHaveClass('pointer-coarse:h-11', 'pointer-coarse:w-11', 'focus-visible:ring-2')
    reset.focus()
    await userEvent.keyboard('{Enter}')
    expect(h.onSearchChange.mock.calls.at(-1)).toStrictEqual([{ role: undefined }])
    // The reset button goes away with the filter: the focus is already on the role picker.
    expect(chip.getByRole('button', { name: 'Роль: Сеньйор' })).toHaveFocus()
  })

  it('clears the role from the «Усі ролі» option', async () => {
    const h = setup({ search: { role: 'SENIOR' } })
    await userEvent.click(screen.getByRole('button', { name: 'Роль: Сеньйор' }))
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Усі ролі' }))
    expect(h.onSearchChange).toHaveBeenLastCalledWith({ role: undefined })
  })

  it('counts the users, the filtered share and the archive', () => {
    setup({ all: [makeUser(), makeUser({ id: 'u-2' })] })
    expect(screen.getByTestId('users-count')).toHaveTextContent(/^2 користувачі$/)
    expect(screen.getByTestId('users-count')).toHaveAttribute('role', 'status')
  })

  it('counts a filtered list against the total', () => {
    setup({ all: [makeUser(), makeUser({ id: 'u-2' })], filtered: [], search: { q: 'нема' } })
    expect(screen.getByTestId('users-count')).toHaveTextContent(/^0 з 2$/)
  })

  it('has no sort menu where «Додано» is a column: its header sorts', () => {
    layout.width = W1280
    setup()
    expect(headers()).toContain('Додано')
    expect(screen.queryByTestId('users-sort-slot')).not.toBeInTheDocument()
  })

  it('offers the sort menu where «Додано» is not a column', () => {
    layout.width = W1024
    setup()
    expect(headers()).not.toContain('Додано')
    expect(
      within(screen.getByTestId('users-sort-slot')).getByRole('button', { name: /^Сортування:/ }),
    ).toBeInTheDocument()
  })

  it('narrows the search with the content column and shortens its placeholder under 300 px', () => {
    layout.width = W1280
    const { rerender } = setupWith()
    const box = () => screen.getByRole('searchbox')
    const field = () => screen.getByTestId('users-desk-search-field')
    expect(field().style.maxWidth).toBe('300px')
    expect(box()).toHaveAttribute('placeholder', 'Ім’я, email, Telegram')
    layout.width = W1024
    rerender()
    expect(field().style.maxWidth).toBe('240px')
    expect(box()).toHaveAttribute('placeholder', 'Ім’я, email')
    layout.width = 676
    rerender()
    expect(field().style.maxWidth).toBe('180px')
    expect(box()).toHaveAttribute('placeholder', 'Ім’я, email')
  })

  // SOL-U3-M-8: the field gives way to the other controls, so its drawn width decides.
  it('takes the placeholder from the width the field is drawn at, not the nominal one', () => {
    layout.width = W1280
    layout.field = 299
    const { rerender } = setupWith()
    const box = () => screen.getByRole('searchbox')
    expect(screen.getByTestId('users-desk-search-field').style.maxWidth).toBe('300px')
    expect(box()).toHaveAttribute('placeholder', 'Ім’я, email')
    layout.field = 300
    rerender()
    expect(box()).toHaveAttribute('placeholder', 'Ім’я, email, Telegram')
  })

  it('keeps room for the count while it is empty, so the toolbar does not move when it fills', () => {
    setup({ users: undefined, filtered: [], showSkeleton: true })
    expect(screen.getByTestId('users-count')).toBeEmptyDOMElement()
    expect(screen.getByTestId('users-count')).toHaveClass('h-5', '@[900px]:min-w-[120px]')
  })

  // DS-M-1: beside a chosen role at 1024 px the field had about 31 px for text.
  it('the search field never gives way under 200 px; the count leaves the row first', () => {
    setup({ search: { role: 'ADMIN' } })
    expect(screen.getByTestId('users-desk-search-field')).toHaveClass('min-w-[200px]')
    expect(screen.getByTestId('users-count')).toHaveClass('basis-full', '@[900px]:basis-auto')
  })

  // SP-L-1
  it('draws ten chips at most, however long the stack is', () => {
    const techStack = Array.from({ length: 14 }, (_, at) => `Tech ${at}`)
    setup({ all: [makeUser({ techStack })] })
    expect(row('u-1').getAllByTestId(/^user-chip(-folded)?$/)).toHaveLength(10)
  })

  it('«C» is in the list of keys under its own name', () => {
    setup()
    const { result } = renderHook(() => useRegisteredShortcuts())
    const mine = result.current.find((one) => one.key === 'c')
    expect(mine).toMatchObject({ group: 'general' })
    expect(i18n._(mine!.label)).toBe('Додати користувача')
  })

  it('«C» opens the create form, but not while something is typed', async () => {
    const { onCreate } = setup()
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'c' })
    expect(onCreate).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { key: 'c' })
    expect(onCreate).toHaveBeenCalledOnce()
  })

  // DS-M-4: these buttons go away with what they undo; the focus fell to the page body.
  it.each([
    ['Очистити пошук', { search: { q: 'о' } }],
    ['Скинути фільтри', { search: { q: 'zzz' }, all: [] }],
    ['Показати активних', { search: { status: 'archived' as const }, all: [] }],
    ['Повторити', { users: undefined, filtered: [], failed: true }],
  ])('«%s» leaves the focus in the search field', (name, props) => {
    setup(props)
    fireEvent.click(screen.getByRole('button', { name }))
    expect(screen.getByRole('searchbox')).toHaveFocus()
  })

  it('uses the short placeholder under a coarse pointer at any width', () => {
    layout.width = W1440
    layout.coarse = true
    setup()
    expect(screen.getByRole('searchbox')).toHaveAttribute('placeholder', 'Ім’я, email')
    expect(screen.getByTestId('users-desk-search-field').style.maxWidth).toBe('300px')
  })
})

describe('desktop table: column set by width and pointer', () => {
  it('fine pointer at 1024: name, role, email and the actions', () => {
    layout.width = W1024
    setup()
    expect(headers()).toEqual(['Користувач', 'Роль', 'Email', 'Дії'])
    expect(tracks()).toEqual([
      ['user', '190px'],
      ['role', '116px'],
      ['email', ''],
      ['actions', '84px'],
    ])
    expect(screen.getByTestId('users-desk-table')).toHaveAttribute('data-density', 'normal')
    expect(row().getByTestId('user-email')).toHaveAttribute('href', 'mailto:olena@example.com')
    expect(row().getByTestId('user-email')).toHaveClass('[overflow-wrap:anywhere]')
    expect(row().queryByTestId('user-added')).not.toBeInTheDocument()
    expect(row().queryByTestId('user-tech')).not.toBeInTheDocument()
    expect(row().queryByTestId('user-telegram')).not.toBeInTheDocument()
  })

  it('fine pointer at 1280: «Додано» and «Технології» join', () => {
    layout.width = W1280
    setup()
    expect(headers()).toEqual(['Користувач', 'Роль', 'Email', 'Додано', 'Технології', 'Дії'])
    expect(tracks()).toEqual([
      ['user', '190px'],
      ['role', '116px'],
      ['email', ''],
      ['added', '128px'],
      ['tech', '224px'],
      ['actions', '84px'],
    ])
    expect(row().queryByTestId('user-telegram')).not.toBeInTheDocument()
  })

  it('keeps the width of «Технології» while loading, loaded and empty', () => {
    layout.width = W1440
    const techTrack = () => tracks().find(([key]) => key === 'tech')
    const view = setupWith({ users: undefined, filtered: [], pending: true, showSkeleton: true })
    expect(techTrack()).toEqual(['tech', '256px'])
    for (const all of [[makeUser()], [makeUser({ techStack: ['Go'] })], []]) {
      view.rerender({ all })
      expect(techTrack()).toEqual(['tech', '256px'])
    }
  })

  it('fine pointer at 1440: Telegram joins last', () => {
    layout.width = W1440
    setup()
    expect(headers()).toEqual([
      'Користувач',
      'Роль',
      'Email',
      'Додано',
      'Технології',
      'Telegram',
      'Дії',
    ])
    expect(tracks().at(-2)).toEqual(['telegram', '128px'])
  })

  it('coarse pointer at 1024: the email under the name, «Додано» shown, touch tracks', () => {
    layout.width = W1024
    layout.coarse = true
    setup()
    expect(headers()).toEqual(['Користувач', 'Роль', 'Додано', 'Дії'])
    expect(tracks()).toEqual([
      ['user', ''],
      ['role', '150px'],
      ['added', '128px'],
      ['actions', '124px'],
    ])
    expect(screen.getByTestId('users-desk-table')).toHaveAttribute('data-density', 'touch-stacked')
    expect(row().getByTestId('user-email-stacked')).toHaveAttribute(
      'href',
      'mailto:olena@example.com',
    )
    // «Додано» is a column, so there is no sort menu.
    expect(screen.queryByTestId('users-sort-slot')).not.toBeInTheDocument()
    // Each link of the stacked cell is its own 44 px target.
    for (const id of ['user-name', 'user-email-stacked'])
      expect(row().getByTestId(id)).toHaveClass('group-data-[density=touch-stacked]/table:min-h-11')
  })

  it('coarse pointer at 1024 on the archive tab keeps «Архівовано» before «Додано»', () => {
    layout.width = W1024
    layout.coarse = true
    setup({ all: [], search: { status: 'archived' } })
    expect(headers()).toEqual(['Користувач', 'Роль', 'Архівовано', 'Додано', 'Дії'])
  })

  it('coarse pointer from 1280: the email column again, 124 px for the two 44 px actions', () => {
    layout.width = W1280
    layout.coarse = true
    setup()
    expect(headers()).toEqual(['Користувач', 'Роль', 'Email', 'Додано', 'Дії'])
    expect(tracks()).toEqual([
      ['user', '190px'],
      ['role', '116px'],
      ['email', ''],
      ['added', '128px'],
      ['actions', '124px'],
    ])
    expect(screen.getByTestId('users-desk-table')).toHaveAttribute('data-density', 'touch')
    expect(row().queryByTestId('user-email-stacked')).not.toBeInTheDocument()
  })

  it('draws the skeleton in the tracks and density the rows will have', () => {
    layout.width = W1024
    layout.coarse = true
    setup({ users: undefined, filtered: [], pending: true, showSkeleton: true })
    expect(headers()).toEqual(['Користувач', 'Роль', 'Додано', 'Дії'])
    expect(screen.getByTestId('users-desk-table')).toHaveAttribute('data-density', 'touch-stacked')
    const cells = within(screen.getAllByTestId('users-skeleton-row')[0]!).getAllByRole('cell', {
      hidden: true,
    })
    expect(cells).toHaveLength(4)
    // Avatar, name and the stacked email line; then role and added; nothing in the actions cell.
    const blocks = within(cells[0]!).getAllByTestId('users-skeleton-block')
    expect(blocks).toHaveLength(3)
    // Each line stands in a box of the loaded line's height, a 44 px target in this density.
    const lines = within(cells[0]!).getAllByTestId('users-skeleton-line')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toHaveClass(
      'flex',
      'items-center',
      'h-5',
      'group-data-[density=touch-stacked]/table:min-h-11',
    )
    expect(lines[1]).toHaveClass(
      'flex',
      'items-center',
      'col-start-2',
      'h-[18px]',
      'group-data-[density=touch-stacked]/table:min-h-11',
    )
    expect(within(cells[1]!).getAllByTestId('users-skeleton-block')).toHaveLength(1)
    expect(within(cells[2]!).getAllByTestId('users-skeleton-block')).toHaveLength(1)
    expect(cells[3]).toBeEmptyDOMElement()
  })

  it('draws two blocks in the skeleton name cell when the email is a column', () => {
    layout.width = W1024
    setup({ users: undefined, filtered: [], pending: true, showSkeleton: true })
    const cells = within(screen.getAllByTestId('users-skeleton-row')[0]!).getAllByRole('cell', {
      hidden: true,
    })
    expect(cells).toHaveLength(4)
    expect(within(cells[0]!).getAllByTestId('users-skeleton-block')).toHaveLength(2)
  })

  it('never takes the column set from rows of another status while a status loads', () => {
    layout.width = W1024
    // The rows still held are the previous status's, with an archived one among them.
    const stale = [makeUser({ archivedAt: new Date('2026-03-05T10:00:00.000Z') })]
    setup({ users: undefined, filtered: stale, pending: true, showSkeleton: true })
    expect(screen.getByTestId('users-desk-table')).toHaveAttribute('data-columns', 'live')
    expect(headers()).toEqual(['Користувач', 'Роль', 'Email', 'Дії'])
  })

  it('reserves the archive column while «Усі» loads and while it fails', () => {
    layout.width = W1024
    const { rerender } = setupWith({
      users: undefined,
      filtered: [],
      pending: true,
      showSkeleton: true,
      search: { status: 'all' },
    })
    expect(headers()).toEqual(['Користувач', 'Роль', 'Архівовано', 'Дії'])
    rerender({ users: undefined, filtered: [], failed: true, search: { status: 'all' } })
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(headers()).toEqual(['Користувач', 'Роль', 'Архівовано', 'Дії'])
  })

  it('keeps the sort button while the list loads and when it fails', () => {
    layout.width = W1024
    const { rerender } = setupWith({
      users: undefined,
      filtered: [],
      pending: true,
      showSkeleton: true,
    })
    expect(screen.getByRole('button', { name: /^Сортування:/ })).toBeInTheDocument()
    rerender({ users: undefined, filtered: [], failed: true })
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Сортування:/ })).toBeInTheDocument()
  })
})

describe('desktop table: states', () => {
  it('draws skeleton rows under the real header, with no row labels', () => {
    setup({ users: undefined, filtered: [], pending: true, showSkeleton: true })
    expect(headers()).toHaveLength(7)
    expect(screen.getAllByTestId('users-skeleton-row')).toHaveLength(10)
    expect(screen.getByRole('status', { name: 'Завантаження користувачів' })).toBeInTheDocument()
    expect(screen.getByTestId('users-desk-table')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByTestId('users-skeleton')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByTestId('users-skeleton')).toHaveTextContent(/^$/)
    expect(screen.getByTestId('users-count')).toHaveTextContent(/^$/)
  })

  it('draws nothing in the table body before the skeleton delay', () => {
    setup({ users: undefined, filtered: [], pending: true, showSkeleton: false })
    expect(screen.queryByTestId('users-skeleton')).not.toBeInTheDocument()
    expect(screen.queryByRole('status', { name: 'Завантаження користувачів' })).toBeNull()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(headers()).toHaveLength(7)
  })

  it('is not busy once the rows are in', () => {
    setup()
    expect(screen.getByTestId('users-desk-table')).not.toHaveAttribute('aria-busy')
    expect(screen.queryByTestId('users-skeleton')).not.toBeInTheDocument()
    expect(screen.queryByRole('status', { name: 'Завантаження користувачів' })).toBeNull()
  })

  it('announces loading only while there is neither a list nor a state block', () => {
    setup({ showSkeleton: true })
    expect(screen.queryByRole('status', { name: 'Завантаження користувачів' })).toBeNull()
  })

  it('does not announce loading over a failed load', () => {
    setup({ users: undefined, filtered: [], failed: true, showSkeleton: true })
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: 'Завантаження користувачів' })).toBeNull()
  })

  // SOL-U3R2-M-2: a background refetch says busy and leaves the rows at full opacity.
  it('marks the table busy while a refetch is pending, without dimming the rows', () => {
    setup({ pending: true })
    expect(screen.getByTestId('users-desk-table')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByTestId('users-list').className).not.toMatch(/opacity/)
    expect(screen.getByTestId('user-row-u-1')).toBeInTheDocument()
  })

  it('reports a failed load and retries with a 32 px secondary button', async () => {
    const h = setup({ users: undefined, filtered: [], failed: true })
    const alert = within(screen.getByRole('alert'))
    expect(
      alert.getByRole('heading', { name: 'Не вдалося завантажити користувачів' }),
    ).toBeVisible()
    expect(alert.getByText('Спробуйте ще раз трохи пізніше.')).toBeVisible()
    const retry = alert.getByRole('button', { name: 'Повторити' })
    expect(retry).toHaveClass('h-8', 'pointer-coarse:h-11')
    await userEvent.click(retry)
    expect(h.onRetry).toHaveBeenCalledTimes(1)
    expect(headers()).toHaveLength(7)
  })

  it('says the list never loaded when offline with nothing saved', () => {
    onlineManager.setOnline(false)
    setup({ users: undefined, filtered: [], failed: true })
    expect(screen.getByRole('heading', { name: 'Немає з’єднання' })).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByTestId('users-offline-line')).not.toBeInTheDocument()
  })

  it('says saved rows are shown when offline with a list', () => {
    onlineManager.setOnline(false)
    setup()
    expect(screen.getByTestId('users-offline-line')).toHaveTextContent(
      /^Немає з’єднання\. Показано збережені дані\.$/,
    )
    expect(screen.getByTestId('user-row-u-1')).toBeInTheDocument()
  })

  it('has no offline line while online', () => {
    setup()
    expect(screen.queryByTestId('users-offline-line')).not.toBeInTheDocument()
  })

  it('names the search and the role that found nothing and resets both', async () => {
    const h = setup({
      all: [makeUser()],
      filtered: [],
      search: { q: 'Залізняк', role: 'SENIOR' },
    })
    expect(screen.getByRole('heading', { name: 'Нічого не знайдено' })).toBeVisible()
    expect(
      screen.getByText('Немає користувачів, що відповідають пошуку «Залізняк» і ролі «Сеньйор».'),
    ).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Скинути фільтри' }))
    expect(h.onSearchChange).toHaveBeenLastCalledWith({ q: undefined, role: undefined })
    expect(screen.queryByTestId('users-list')).not.toBeInTheDocument()
  })

  it('offers the active users from an empty archive', async () => {
    const h = setup({ all: [], search: { status: 'archived' } })
    expect(screen.getByRole('heading', { name: 'В архіві нікого немає' })).toBeVisible()
    expect(screen.getByTestId('users-count')).toHaveTextContent(/^0 в архіві$/)
    await userEvent.click(screen.getByRole('button', { name: 'Показати активних' }))
    expect(h.onSearchChange).toHaveBeenLastCalledWith({ status: 'active' })
  })

  it('says there are no users yet on an empty unfiltered list', () => {
    const { onCreate } = setup({ all: [] })
    expect(screen.getByRole('heading', { name: 'Користувачів ще немає' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Додати користувача' }))
    expect(onCreate).toHaveBeenCalledOnce()
    expect(screen.getByTestId('users-count')).toHaveTextContent(/^$/)
  })
})
