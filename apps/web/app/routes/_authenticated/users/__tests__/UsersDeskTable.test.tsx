/**
 * Desktop Users table (Task 2.1 slice 3, spec `docs/design/screens/users/users.md` §2.1, §2.4
 * and §3): toolbar, columns, row anatomy and actions per role, sort headers, states matrix.
 */
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { onlineManager } from '@tanstack/react-query'
import {
  TECHNICAL_ROLE_LABELS,
  formatDate,
  formatRelativeTime,
  type TechnicalRole,
  type UserProfileDto,
} from '@crm/shared'
import { i18n } from '@/lib/i18n'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import {
  UsersDeskTable,
  chipsWithinBudget,
  type UsersDeskTableProps,
} from '../components/UsersDeskTable'
import type { UsersSearch } from '../users-search'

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
  useUnarchiveUser: (...args: unknown[]) => {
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
    onEdit: vi.fn(),
    onArchive: vi.fn(),
  }
  render(
    <UsersDeskTable
      meId={ME}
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

const row = (id = 'u-1') => within(screen.getByTestId(`user-row-${id}`))
const sortButton = (name: string) =>
  within(screen.getByRole('columnheader', { name })).getByRole('button', { name })
const headers = () => screen.getAllByRole('columnheader').map((th) => th.textContent)

beforeEach(async () => {
  await loadCatalog('uk')
  restore.mutate.mockClear()
  restoreArgs.length = 0
  restore.isPending = false
  onlineManager.setOnline(true)
})

afterEach(() => {
  onlineManager.setOnline(true)
})

describe('chipsWithinBudget', () => {
  it('shows nothing for an empty list', () => {
    expect(chipsWithinBudget([], 2, 146)).toBe(0)
  })
  it('shows a lone chip that fits without reserving room for «+N»', () => {
    // 18 characters: 18 * 6.6 + 18 = 137 px, under 146; with a 50 px «+N» it would not fit.
    expect(chipsWithinBudget(['a'.repeat(18)], 2, 146)).toBe(1)
  })
  it('adds no gap before the first chip', () => {
    // 18 characters are 137 px: exactly the budget, with nothing to spare for a gap.
    expect(chipsWithinBudget(['a'.repeat(18)], 2, 137)).toBe(1)
  })
  it('folds a chip that fits only without the «+N» it needs', () => {
    expect(chipsWithinBudget(['a'.repeat(18), 'b'], 2, 146)).toBe(0)
  })
  it('shows two short chips whole', () => {
    // «Vue» 38 px + gap 6 + «TypeScript» 84 px = 128 px.
    expect(chipsWithinBudget(['Vue', 'TypeScript'], 2, 146)).toBe(2)
  })
  it('never shows more than the cap and reserves «+N» for the rest', () => {
    expect(chipsWithinBudget(['a', 'b', 'c'], 2, 146)).toBe(2)
    // «React» 51 px + 50 for «+N» fits; a second «JavaScript» (84) + gap + 50 does not.
    expect(chipsWithinBudget(['React', 'JavaScript', 'Go'], 2, 146)).toBe(1)
  })
  it('counts the gap between chips', () => {
    // 9 + 9 characters: 78 + 78 = 156 px without the gap, already over; 8 + 8: 71 + 6 + 71 = 148.
    expect(chipsWithinBudget(['a'.repeat(8), 'b'.repeat(8)], 2, 146)).toBe(1)
    // 8 + 7 characters: 71 + 6 + 65 = 142 px.
    expect(chipsWithinBudget(['a'.repeat(8), 'b'.repeat(7)], 2, 146)).toBe(2)
    // Exactly on the budget: 71 + 6 + 65 = 142.
    expect(chipsWithinBudget(['a'.repeat(8), 'b'.repeat(7)], 2, 142)).toBe(2)
    expect(chipsWithinBudget(['a'.repeat(8), 'b'.repeat(7)], 2, 141)).toBe(1)
  })
})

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
    const name = row().getByRole('link', { name: 'Олена Коваль' })
    expect(name).toHaveAttribute('href', '/profile/u-1')
    expect(row().getByTestId('user-role')).toHaveTextContent(/^Джуніор$/)
    const mail = row().getByRole('link', { name: 'olena@example.com' })
    expect(mail).toHaveAttribute('href', 'mailto:olena@example.com')
    expect(mail).toHaveAttribute('title', 'olena@example.com')
    expect(row().getByTestId('user-added')).toHaveTextContent(
      formatRelativeTime(user.createdAt, 'uk'),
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
    expect(row().getByRole('link', { name: '@olena_k' })).toHaveAttribute(
      'href',
      'https://t.me/olena_k',
    )
    expect(row('u-2').getByTestId('user-telegram')).toHaveTextContent(/^Не вказано$/)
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
    expect(h.onEdit).toHaveBeenLastCalledWith(user)

    const more = row().getByRole('button', { name: 'Дії: Олена Коваль' })
    expect(more).toHaveAttribute('data-testid', 'user-row-menu-u-1')
    await userEvent.click(more)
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
    await userEvent.click(menu.getByRole('menuitem', { name: 'Редагувати' }))
    expect(h.onEdit).toHaveBeenCalledTimes(2)

    await userEvent.click(row().getByRole('button', { name: 'Дії: Олена Коваль' }))
    const archive = screen.getByRole('menuitem', { name: 'Архівувати' })
    expect(archive).toHaveAttribute('data-testid', 'user-row-archive-u-1')
    await userEvent.click(archive)
    expect(h.onArchive).toHaveBeenCalledTimes(1)
    expect(h.onArchive).toHaveBeenLastCalledWith(user)
    expect(restore.mutate).not.toHaveBeenCalled()
  })

  it('refuses to archive the viewer, with the reason in the menu', async () => {
    const h = setup({ all: [makeUser({ id: ME, role: 'ADMIN', displayName: 'Я Сам' })] })
    expect(row(ME).getByRole('button', { name: 'Редагувати Я Сам' })).toBeInTheDocument()
    await userEvent.click(row(ME).getByRole('button', { name: 'Дії: Я Сам' }))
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
    expect(row().getByTestId('user-avatar')).toHaveClass('group-data-[archived=true]:opacity-60')
    expect(row().getByTestId('user-role')).toHaveClass('group-data-[archived=true]:opacity-60')
    expect(row().getByTestId('user-archived')).toHaveTextContent(formatDate(archivedAt, 'uk'))
    expect(row().getAllByRole('button')).toHaveLength(1)
    expect(row().getByRole('button')).toHaveAttribute('data-testid', 'user-row-unarchive-u-1')
    await userEvent.click(row().getByRole('button', { name: 'Відновити з архіву Олена Коваль' }))
    expect(restore.mutate).toHaveBeenCalledTimes(1)
    expect(restoreArgs.at(-1)).toEqual(['u-1', { isSenior: true }])
    expect(h.onEdit).not.toHaveBeenCalled()
    expect(h.onArchive).not.toHaveBeenCalled()
    expect(row().queryByText('Відновлення')).not.toBeInTheDocument()
  })

  it('tells the restore hook when the user is not a senior', () => {
    setup({ all: [makeUser({ archivedAt: new Date('2026-03-05T10:00:00.000Z') })] })
    expect(restoreArgs.at(-1)).toEqual(['u-1', { isSenior: false }])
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
      'pointer-coarse:opacity-100',
      'has-[[data-state=open]]:opacity-100',
    )
    const pencil = row().getByRole('button', { name: 'Редагувати Олена Коваль' })
    expect(pencil).not.toHaveAttribute('tabindex')
    // 32 px under a fine pointer, 44 px under a coarse one.
    expect(pencil).toHaveClass('h-8', 'w-8', 'pointer-coarse:h-11', 'pointer-coarse:w-11')
    expect(row().getByRole('link', { name: 'Олена Коваль' })).toHaveClass('hover:underline')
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

  it('adds it under «Усі» when the results hold an archived row, with an empty cell for a live one', () => {
    setup({ all: [makeUser(), archived], search: { status: 'all' } })
    expect(headers()).toContain('Архівовано')
    expect(row().getByTestId('user-archived')).toBeEmptyDOMElement()
  })

  it('leaves it out under «Усі» without archived rows, and on the active tab', () => {
    setup({ all: [makeUser()], search: { status: 'all' } })
    expect(headers()).not.toContain('Архівовано')
    expect(row().queryByTestId('user-archived')).not.toBeInTheDocument()
    expect(screen.getByTestId('users-desk-table')).toHaveAttribute('data-columns', 'live')
  })

  it('repeats the email under the name for the widths where the email column is dropped', () => {
    setup({ all: [archived], search: { status: 'archived' } })
    const stacked = row('a-1').getByTestId('user-email-stacked')
    expect(stacked).toHaveAttribute('href', 'mailto:olena@example.com')
    expect(stacked).toHaveAttribute('title', 'olena@example.com')
  })

  it('has no stacked email while the email column never drops', () => {
    setup()
    expect(row().queryByTestId('user-email-stacked')).not.toBeInTheDocument()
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
    const h = setup({ search: { sort: '-name' } })
    const trigger = screen.getByRole('button', { name: 'Сортування: Ім’я, Я → А' })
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
      'Додано Спочатку нові',
      'Додано Спочатку старі',
    ])
    expect(items[1]).toHaveAttribute('aria-checked', 'true')
    await userEvent.click(items[4]!)
    expect(h.onSearchChange).toHaveBeenLastCalledWith({ sort: '-added' })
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
    await userEvent.click(screen.getByRole('button', { name: 'Очистити пошук' }))
    // Strict: the patch names `q`, so the address drops it.
    expect(h.onSearchChange.mock.calls.at(-1)).toStrictEqual([{ q: undefined }, { replace: true }])
    expect(screen.getByRole('button', { name: 'Очистити пошук' })).toHaveClass(
      'pointer-coarse:h-11',
      'pointer-coarse:w-11',
    )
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
    await userEvent.click(reset)
    expect(h.onSearchChange.mock.calls.at(-1)).toStrictEqual([{ role: undefined }])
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

  it('hides the sort menu where «Додано» is a column, by the column set', () => {
    setup()
    expect(screen.getByTestId('users-sort-slot')).toHaveClass('@min-[814px]:hidden')
  })

  it('moves that width when the archive column takes room', () => {
    setup({ all: [], search: { status: 'archived' } })
    expect(screen.getByTestId('users-sort-slot')).toHaveClass('@min-[938px]:hidden')
    expect(screen.getByTestId('users-sort-slot')).not.toHaveClass('@min-[814px]:hidden')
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
    expect(screen.queryByTestId('users-sort-slot')).toBeEmptyDOMElement()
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

  it('dims the rows while a refetch is pending', () => {
    setup({ pending: true })
    expect(screen.getByTestId('users-desk-table')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByTestId('users-list')).toHaveClass('group-aria-busy/table:opacity-60')
    expect(screen.getByTestId('user-row-u-1')).toBeInTheDocument()
  })

  it('reports a failed load and retries with a 32 px secondary button', async () => {
    const h = setup({ users: undefined, filtered: [], failed: true })
    const alert = within(screen.getByRole('alert'))
    expect(
      alert.getByRole('heading', { name: 'Не вдалося завантажити користувачів' }),
    ).toBeVisible()
    expect(alert.getByText('Сервер не відповів. Спробуйте ще раз.')).toBeVisible()
    const retry = alert.getByRole('button', { name: 'Спробувати ще раз' })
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
    setup({ all: [] })
    expect(screen.getByRole('heading', { name: 'Користувачів поки немає' })).toBeVisible()
    expect(screen.getByTestId('users-count')).toHaveTextContent(/^$/)
  })
})
