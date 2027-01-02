/**
 * Phone and tablet Users list (Task 2.1 slice 2, spec `docs/design/screens/users/users.md`
 * §2.1 to §2.3 and §3): row anatomy per role, pills, filters and the states matrix.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import { UsersTouchList, type UsersTouchListProps } from '../components/UsersTouchList'
import { patchUsersSearch, type UsersSearch } from '../users-search'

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
    role: 'SENIOR',
    telegram: null,
    phone: null,
    techStack: null,
    technicalRoles: [],
    paymentMethod: null,
    walletUsdtErc20: null,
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
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  } as UserProfileDto
}

const ME = 'me-1'
const roleLabel = (role: UserProfileDto['role']) => i18n._(ROLE_LABEL_MESSAGES[role])

function setup(
  props: Partial<UsersTouchListProps> & { search?: UsersSearch; all?: UserProfileDto[] } = {},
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
    <UsersTouchList
      device="mobile"
      meId={ME}
      restored={props.restored ?? new Set()}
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

describe('UsersTouchList: phone row', () => {
  // WCAG 2.5.3: the spoken name is every word on the row, in its order.
  it('is one link to the profile, named by what stands on it', () => {
    setup()
    const link = screen.getByRole('link', {
      // The space is the test library's reading of `<wbr>`; a browser reads one word.
      name: `Олена Коваль ${roleLabel('SENIOR')} olena @example. com`,
    })
    expect(link).toHaveAttribute('href', '/profile/u-1')
    expect(link).toHaveAttribute('aria-haspopup', 'dialog')
    expect(within(link).getByText(roleLabel('SENIOR'))).toBeInTheDocument()
    expect(within(link).getByText('olena@example.com')).toBeInTheDocument()
  })

  it('marks the own row with «Ви» and says so in the name', () => {
    setup({ all: [makeUser({ id: ME, role: 'ADMIN' })] })
    const link = screen.getByRole('link', {
      name: `Олена Коваль ${roleLabel('ADMIN')} olena @example. com Ви`,
    })
    expect(within(link).getByText('Ви')).toBeInTheDocument()
  })

  it('shows the archive date in place of the email and a restore button', async () => {
    const archived = makeUser({ archivedAt: new Date('2026-03-05T10:00:00.000Z') })
    setup({ all: [archived], search: { status: 'archived' } })
    const row = screen.getByTestId('user-row-u-1')
    expect(row).toHaveAttribute('data-archived', 'true')
    expect(within(row).getByText(/^Архівовано \d/)).toBeInTheDocument()
    expect(within(row).queryByText('olena@example.com')).not.toBeInTheDocument()
    await userEvent.click(
      within(row).getByRole('button', { name: 'Відновити з архіву Олена Коваль' }),
    )
    expect(restore.mutate).toHaveBeenCalledTimes(1)
  })

  it('keeps the restore label while the restore is pending and refuses a second press', async () => {
    restore.isPending = true
    setup({ all: [makeUser({ archivedAt: new Date('2026-03-05T10:00:00.000Z') })] })
    const button = screen.getByRole('button', { name: 'Відновити з архіву Олена Коваль' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByText('Відновлення')).toHaveAttribute('role', 'status')
    await userEvent.click(button)
    expect(restore.mutate).not.toHaveBeenCalled()
  })

  it('opens the actions sheet on a long press and edits from it', async () => {
    const user = makeUser()
    const { onEdit, onArchive } = setup({ all: [user] })
    fireEvent.contextMenu(screen.getByRole('link', { name: /Олена Коваль/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Дії з користувачем Олена Коваль' })
    expect(within(sheet).getByRole('link', { name: 'Відкрити профіль' })).toHaveAttribute(
      'href',
      '/profile/u-1',
    )
    const archive = within(sheet).getByRole('button', { name: 'Архівувати користувача' })
    expect(within(archive).getByText('Архівувати користувача')).toHaveClass('text-destructive')
    await userEvent.click(archive)
    expect(onArchive).toHaveBeenCalledWith(user)
    fireEvent.contextMenu(screen.getByRole('link', { name: /Олена Коваль/ }))
    const again = await screen.findByRole('dialog', { name: 'Дії з користувачем Олена Коваль' })
    await userEvent.click(within(again).getByRole('button', { name: 'Редагувати' }))
    expect(onEdit).toHaveBeenCalledWith(user)
  })

  it('opens the same sheet after a held touch', () => {
    vi.useFakeTimers()
    try {
      setup()
      const link = screen.getByRole('link', { name: /Олена Коваль/ })
      fireEvent.pointerDown(link, { pointerType: 'touch' })
      act(() => {
        vi.advanceTimersByTime(499)
      })
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      act(() => {
        vi.advanceTimersByTime(1)
      })
      expect(
        screen.getByRole('dialog', { name: 'Дії з користувачем Олена Коваль' }),
      ).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not open the sheet when the touch ends early', () => {
    vi.useFakeTimers()
    try {
      setup()
      const link = screen.getByRole('link', { name: /Олена Коваль/ })
      fireEvent.pointerDown(link, { pointerType: 'touch' })
      fireEvent.pointerUp(link)
      act(() => {
        vi.advanceTimersByTime(600)
      })
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses to archive the own row and says why', async () => {
    const { onArchive } = setup({ all: [makeUser({ id: ME, role: 'ADMIN' })] })
    fireEvent.contextMenu(screen.getByRole('link', { name: /Олена Коваль/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Дії з користувачем Олена Коваль' })
    const archive = within(sheet).getByRole('button', { name: /Архівувати користувача/ })
    expect(archive).toHaveAttribute('aria-disabled', 'true')
    expect(within(sheet).getByText('Не можна архівувати себе')).toBeInTheDocument()
    expect(within(archive).getByText('Архівувати користувача')).not.toHaveClass('text-destructive')
    await userEvent.click(archive)
    expect(onArchive).not.toHaveBeenCalled()
  })

  it('offers no actions on another administrator', () => {
    setup({ all: [makeUser({ role: 'ADMIN' })] })
    const link = screen.getByRole('link', { name: /Олена Коваль/ })
    expect(link).not.toHaveAttribute('aria-haspopup')
    fireEvent.contextMenu(link)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('offers only the restore on an archived row', async () => {
    setup({ all: [makeUser({ archivedAt: new Date('2026-03-05T10:00:00.000Z') })] })
    fireEvent.contextMenu(screen.getByRole('link', { name: /Олена Коваль/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Дії з користувачем Олена Коваль' })
    expect(within(sheet).queryByRole('button', { name: 'Редагувати' })).not.toBeInTheDocument()
    expect(within(sheet).queryByRole('button', { name: /Архівувати/ })).not.toBeInTheDocument()
    await userEvent.click(within(sheet).getByRole('button', { name: 'Відновити з архіву' }))
    expect(restore.mutate).toHaveBeenCalledTimes(1)
  })

  it('names the hidden field a search matched', () => {
    setup({ all: [makeUser({ telegram: '@olenka_dev' })], search: { q: 'olenka' } })
    const link = screen.getByRole('link', {
      name: `Олена Коваль Telegram: @ olenka _dev ${roleLabel('SENIOR')} olena @example. com`,
    })
    expect(within(link).getByText('olenka').tagName).toBe('MARK')
  })

  it('shows the relative added time when sorted by added', () => {
    setup({ search: { sort: '-added' } })
    expect(screen.getByTestId('user-added-u-1')).not.toBeEmptyDOMElement()
  })

  it('says «щойно» for a user added under a day ago', () => {
    setup({ all: [makeUser({ createdAt: new Date() })], search: { sort: '-added' } })
    expect(screen.getByTestId('user-added-u-1')).toHaveTextContent(/^щойно$/)
  })

  it('shows no added time under another sort', () => {
    setup()
    expect(screen.queryByTestId('user-added-u-1')).not.toBeInTheDocument()
  })
})

describe('UsersTouchList: tablet row', () => {
  const rich = makeUser({
    role: 'JUNIOR',
    telegram: '@olenka_dev',
    techStack: ['React', 'Node.js', 'Postgres', 'Go'],
  })

  it('shows the handle, the email, the role pill and the chips with the rest folded', () => {
    setup({ device: 'tablet', all: [rich] })
    const row = screen.getByTestId('user-row-u-1')
    expect(within(row).getByRole('link', { name: /Олена Коваль/ })).toHaveAttribute(
      'href',
      '/profile/u-1',
    )
    expect(within(row).getByText('@olenka_dev')).toBeInTheDocument()
    expect(within(row).getByText('olena@example.com')).toBeInTheDocument()
    expect(within(row).getByTestId('user-role-pill')).toHaveTextContent(roleLabel('JUNIOR'))
    expect(within(row).getByText('React')).toBeInTheDocument()
    expect(within(row).getByText('Node.js')).toBeInTheDocument()
    expect(within(row).queryByText('Postgres')).not.toBeInTheDocument()
    expect(within(row).getByRole('button', { name: 'Ще 2: Postgres, Go' })).toHaveTextContent('+2')
  })

  it('shows no fold chip when every chip fits', () => {
    setup({ device: 'tablet', all: [makeUser({ role: 'JUNIOR', techStack: ['React', 'Go'] })] })
    expect(screen.queryByText(/^\+\d/)).not.toBeInTheDocument()
  })

  it('opens the row menu and archives from it', async () => {
    const { onArchive, onEdit } = setup({ device: 'tablet', all: [rich] })
    await userEvent.click(screen.getByRole('button', { name: 'Дії: Олена Коваль' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Архівувати' }))
    expect(onArchive).toHaveBeenCalledWith(rich)
    await userEvent.click(screen.getByRole('button', { name: 'Дії: Олена Коваль' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Редагувати' }))
    expect(onEdit).toHaveBeenCalledWith(rich)
  })

  it('disables the archive item on the own row', async () => {
    const { onArchive } = setup({ device: 'tablet', all: [makeUser({ id: ME, role: 'ADMIN' })] })
    await userEvent.click(screen.getByRole('button', { name: 'Дії: Олена Коваль' }))
    const item = await screen.findByRole('menuitem', { name: /Архівувати/ })
    expect(item).toHaveAttribute('aria-disabled', 'true')
    expect(item).toHaveTextContent('Не можна архівувати себе')
    expect(onArchive).not.toHaveBeenCalled()
  })

  it('a restored row keeps the place of its button over the link of the row', () => {
    const person = makeUser({ archivedAt: '2026-05-01T00:00:00.000Z' as unknown as Date })
    setup({ device: 'tablet', all: [person], restored: new Set([person.id]) })
    expect(screen.getByTestId('user-actions-slot')).toBeEmptyDOMElement()
    expect(screen.getByTestId('user-actions-slot')).toHaveClass('relative', 'z-10')
    cleanup()
    setup({ device: 'tablet', all: [person] })
    expect(screen.getByTestId('user-actions-slot')).not.toHaveClass('z-10')
  })

  it('keeps the slot empty on another administrator', () => {
    setup({ device: 'tablet', all: [makeUser({ role: 'ADMIN' })] })
    expect(screen.queryByRole('button', { name: /^Дії:/ })).not.toBeInTheDocument()
    expect(screen.getByTestId('user-actions-slot')).toBeEmptyDOMElement()
  })

  it('puts the restore button in the slot of an archived row', async () => {
    setup({
      device: 'tablet',
      all: [makeUser({ archivedAt: new Date('2026-03-05T10:00:00.000Z') })],
    })
    expect(screen.queryByRole('button', { name: /^Дії:/ })).not.toBeInTheDocument()
    expect(screen.getByText(/^Архівовано \d/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Відновити з архіву Олена Коваль' }))
    expect(restore.mutate).toHaveBeenCalledTimes(1)
  })
})

/** The role chip comes before the status pills in the filter row. */
const chipLeads = () =>
  Boolean(
    screen
      .getByTestId('users-role-chip')
      .compareDocumentPosition(screen.getByRole('radiogroup', { name: 'Статус' })) &
    Node.DOCUMENT_POSITION_FOLLOWING,
  )

describe('UsersTouchList: filters', () => {
  it('orders the status pills active, archive, all and switches the status', async () => {
    const { onSearchChange } = setup()
    const group = screen.getByRole('radiogroup', { name: 'Статус' })
    const pills = within(group).getAllByRole('radio')
    expect(pills.map((p) => p.textContent)).toEqual(['Активні', 'Архів', 'Усі'])
    expect(pills[0]).toHaveAttribute('aria-checked', 'true')
    await userEvent.click(pills[1]!)
    expect(onSearchChange).toHaveBeenCalledWith({ status: 'archived' })
    await userEvent.click(pills[2]!)
    expect(onSearchChange).toHaveBeenCalledWith({ status: 'all' })
  })

  it('checks the pill of the status in the address', () => {
    setup({ search: { status: 'all' } })
    expect(screen.getByRole('radio', { name: 'Усі' })).toHaveAttribute('aria-checked', 'true')
  })

  it('writes the search with replace and offers a clear button once typed', async () => {
    const { onSearchChange } = setup()
    const input = screen.getByPlaceholderText('Ім’я, email, Telegram')
    expect(screen.queryByRole('button', { name: 'Очистити пошук' })).not.toBeInTheDocument()
    fireEvent.change(input, { target: { value: 'ol' } })
    expect(onSearchChange).toHaveBeenCalledWith({ q: 'ol' }, { replace: true })
  })

  it('clears a typed search', async () => {
    const { onSearchChange } = setup({ search: { q: 'ol' } })
    expect(screen.getByPlaceholderText('Ім’я, email, Telegram')).toHaveValue('ol')
    fireEvent.change(screen.getByPlaceholderText('Ім’я, email, Telegram'), {
      target: { value: '' },
    })
    expect(onSearchChange).toHaveBeenLastCalledWith({ q: undefined }, { replace: true })
    expect(screen.queryByRole('button', { name: 'Очистити пошук' })).toBeNull()
  })

  it('«Очистити пошук» empties the field at once and leaves the focus in it', async () => {
    const { onSearchChange } = setup({ search: { q: 'ol' } })
    await userEvent.click(screen.getByRole('button', { name: 'Очистити пошук' }))
    expect(onSearchChange.mock.calls).toEqual([[{ q: undefined }, { replace: true }]])
    expect(screen.getByRole('searchbox')).toHaveValue('')
    expect(screen.getByRole('searchbox')).toHaveFocus()
  })

  it('picks a role from the phone sheet', async () => {
    const { onSearchChange } = setup()
    const chip = screen.getByRole('button', { name: 'Роль' })
    expect(chip).toHaveAttribute('aria-haspopup', 'listbox')
    await userEvent.click(chip)
    const sheet = await screen.findByRole('dialog', { name: 'Роль' })
    const list = within(sheet).getByRole('listbox', { name: 'Фільтр за роллю' })
    expect(within(list).getByRole('option', { name: 'Усі ролі' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await userEvent.click(within(list).getByRole('option', { name: roleLabel('HR') }))
    expect(onSearchChange).toHaveBeenCalledWith({ role: 'HR' })
  })

  it('shows the chosen role on the chip, first in the row, with a clear control', async () => {
    const { onSearchChange } = setup({ search: { role: 'HR' } })
    const row = screen.getByTestId('users-filter-row')
    expect(chipLeads()).toBe(true)
    expect(within(row).getByRole('button', { name: roleLabel('HR') })).toBeInTheDocument()
    await userEvent.click(within(row).getByRole('button', { name: 'Скинути роль' }))
    expect(onSearchChange).toHaveBeenCalledWith({ role: undefined })
  })

  it('puts the status pills first when no role is chosen', () => {
    setup()
    expect(chipLeads()).toBe(false)
  })

  it('picks a role from the anchored menu on a tablet', async () => {
    const { onSearchChange } = setup({ device: 'tablet' })
    await userEvent.click(screen.getByRole('button', { name: 'Роль' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await userEvent.click(await screen.findByRole('menuitemradio', { name: roleLabel('HR') }))
    expect(onSearchChange).toHaveBeenCalledWith({ role: 'HR' })
  })

  it('names the sort on its button and changes it from the sheet', async () => {
    const { onSearchChange } = setup()
    const sort = screen.getByRole('button', { name: 'Сортування: Ім’я, А → Я' })
    expect(sort).toHaveAttribute('data-dir', 'asc')
    await userEvent.click(sort)
    const sheet = await screen.findByRole('dialog', { name: 'Сортування' })
    expect(within(sheet).getAllByRole('option')).toHaveLength(6)
    expect(within(sheet).getByRole('option', { name: 'За ім’ям А → Я' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await userEvent.click(within(sheet).getByRole('option', { name: 'Додано Спочатку нові' }))
    expect(onSearchChange).toHaveBeenCalledWith({ sort: '-added' })
  })

  it.each([
    ['-name', 'Сортування: Ім’я, Я → А', 'desc'],
    ['role', 'Сортування: Роль, А → Я', 'asc'],
    ['-role', 'Сортування: Роль, Я → А', 'desc'],
    ['added', 'Сортування: Додано, Спочатку старі', 'asc'],
    ['-added', 'Сортування: Додано, Спочатку нові', 'desc'],
  ] as const)('names the sort %s', (sort, name, dir) => {
    setup({ search: { sort } })
    expect(screen.getByRole('button', { name })).toHaveAttribute('data-dir', dir)
  })
})

describe('UsersTouchList: count', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => makeUser({ id: `u-${i}` }))

  it.each([
    [1, '1 користувач'],
    [3, '3 користувачі'],
    [5, '5 користувачів'],
  ])('counts %i users in sentence case', (n, text) => {
    setup({ all: many(n) })
    expect(screen.getByTestId('users-count').textContent).toBe(text)
    expect(screen.getByTestId('users-count')).toHaveAttribute('role', 'status')
  })

  it('counts the shown rows against the loaded ones under a filter', () => {
    const all = many(5)
    setup({ all, filtered: all.slice(0, 2), search: { q: 'x' } })
    expect(screen.getByTestId('users-count').textContent).toBe('2 з 5')
  })

  it('counts the archive', () => {
    setup({ all: many(3), search: { status: 'archived' } })
    expect(screen.getByTestId('users-count').textContent).toBe('3 в архіві')
  })
})

describe('UsersTouchList: states', () => {
  it('announces the load and draws skeleton rows without labels', () => {
    setup({ users: undefined, filtered: [], pending: true, showSkeleton: true })
    expect(screen.getByRole('status', { name: 'Завантаження користувачів' })).toBeInTheDocument()
    const skeleton = screen.getByTestId('users-skeleton')
    expect(skeleton).toHaveAttribute('aria-hidden', 'true')
    expect(skeleton).toHaveTextContent('')
    expect(within(skeleton).getAllByTestId('users-skeleton-row')).toHaveLength(8)
    expect(screen.queryByTestId('users-list')).not.toBeInTheDocument()
    expect(screen.queryByText('Користувачів поки немає')).not.toBeInTheDocument()
  })

  it('draws nothing in the list while a short load has not earned a skeleton', () => {
    setup({ users: undefined, filtered: [], pending: true, showSkeleton: false })
    expect(screen.queryByTestId('users-skeleton')).not.toBeInTheDocument()
    expect(screen.queryByText('Користувачів поки немає')).not.toBeInTheDocument()
  })

  it('offers a retry when the list failed to load', async () => {
    const { onRetry } = setup({ users: undefined, filtered: [], failed: true })
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Не вдалося завантажити користувачів')
    expect(alert).toHaveTextContent('Спробуйте ще раз трохи пізніше.')
    await userEvent.click(within(alert).getByRole('button', { name: 'Повторити' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('keeps the loaded rows when a refetch fails', () => {
    setup({ failed: true })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByTestId('users-list')).toBeInTheDocument()
  })

  it('explains an empty archive and leads back to the active users', async () => {
    const { onSearchChange } = setup({ all: [], search: { status: 'archived' } })
    expect(screen.getByText('В архіві нікого немає')).toBeInTheDocument()
    expect(
      screen.getByText('Тут з’являться архівовані користувачі. Будь-кого з них можна відновити.'),
    ).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Показати активних' }))
    expect(onSearchChange).toHaveBeenCalledWith({ status: 'active' })
  })

  it('says there are no users yet', () => {
    const { onCreate } = setup({ device: 'tablet', all: [] })
    expect(screen.getByRole('heading', { name: 'Користувачів ще немає' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Показати активних' })).not.toBeInTheDocument()
    // SP-L-2: two steps and a button of its own (`empty-first-run-375`).
    expect(screen.getAllByRole('listitem').map((step) => step.textContent)).toEqual([
      'Додайте користувача.',
      'Виберіть роль і заповніть профіль.',
    ])
    // The first one is «+» in the head.
    fireEvent.click(screen.getAllByRole('button', { name: 'Додати користувача' })[1]!)
    expect(onCreate).toHaveBeenCalledOnce()
  })

  // DS-M-4: these buttons go away with what they undo; the focus fell to the page body.
  it.each([
    ['Скинути фільтри', { search: { q: 'zzz' }, users: [] }],
    ['Показати активних', { search: { status: 'archived' as const }, users: [] }],
    ['Повторити', { users: undefined, failed: true }],
  ])('«%s» leaves the focus on the heading', (name, props) => {
    setup({ ...props, filtered: [] })
    fireEvent.click(screen.getByRole('button', { name }))
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus()
  })

  it('a cleared search and a dropped role keep the focus beside them', () => {
    setup({ search: { q: 'о', role: 'HR' } })
    fireEvent.click(screen.getByRole('button', { name: 'Очистити пошук' }))
    expect(screen.getByTestId('users-touch-search')).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Скинути роль' }))
    expect(screen.getByRole('button', { name: roleLabel('HR') })).toHaveFocus()
  })

  it.each([
    [
      { q: 'zz', role: 'HR' },
      (r: string) => `Немає користувачів, що відповідають пошуку «zz» і ролі «${r}».`,
    ],
    [{ q: 'zz' }, () => 'Немає користувачів, що відповідають пошуку «zz».'],
    [{ role: 'HR' }, (r: string) => `Немає користувачів із роллю «${r}».`],
  ] as const)('names what the empty result was filtered by: %o', async (search, text) => {
    const { onSearchChange } = setup({ filtered: [], search })
    expect(screen.getByText('Нічого не знайдено')).toBeInTheDocument()
    expect(screen.getByText(text(roleLabel('HR')))).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Скинути фільтри' }))
    expect(onSearchChange).toHaveBeenCalledWith({ q: undefined, role: undefined })
  })

  it('says the data is saved while offline', () => {
    onlineManager.setOnline(false)
    setup()
    expect(screen.getByText('Немає з’єднання. Показано збережені дані.')).toBeInTheDocument()
    expect(screen.getByTestId('users-list')).toBeInTheDocument()
  })

  it('shows no offline line while online', () => {
    setup()
    expect(screen.queryByText(/Немає з’єднання/)).not.toBeInTheDocument()
  })

  it('explains an offline start with nothing saved', async () => {
    onlineManager.setOnline(false)
    const { onRetry } = setup({ users: undefined, filtered: [], failed: true })
    expect(screen.getByRole('heading', { name: 'Немає з’єднання' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(
      screen.getByText(
        'Список ще не завантажувався. Щойно з’єднання повернеться, він завантажиться сам.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('UsersTouchList: create', () => {
  it.each(['mobile', 'tablet'] as const)('opens the create flow on a %s', async (device) => {
    const { onCreate } = setup({ device })
    await userEvent.click(screen.getByRole('button', { name: 'Додати користувача' }))
    expect(onCreate).toHaveBeenCalledTimes(1)
  })
})

describe('UsersTouchList: exact contracts', () => {
  const ARCHIVED_AT = new Date('2026-03-05T10:00:00.000Z')

  it('gives the phone a bare round add button', () => {
    setup()
    expect(screen.getByRole('button', { name: 'Додати користувача' }).textContent).toBe('')
  })

  it('labels the add button with text on a tablet', () => {
    setup({ device: 'tablet' })
    expect(screen.getByRole('button', { name: 'Додати користувача' }).textContent).toBe(
      'Додати користувача',
    )
  })

  it('quotes the trimmed search in the nothing-found text', () => {
    setup({ filtered: [], search: { q: '  zz  ' } })
    expect(screen.getByText('Немає користувачів, що відповідають пошуку «zz».')).toBeInTheDocument()
  })

  it('names the role in the nothing-found text of a role filter', () => {
    setup({ filtered: [], search: { role: 'HR' } })
    expect(
      screen.getByText(`Немає користувачів із роллю «${roleLabel('HR')}».`),
    ).toBeInTheDocument()
  })

  it.each([
    ['name', 'lucide-arrow-up'],
    ['-name', 'lucide-arrow-down'],
  ] as const)('draws the direction of the sort %s', (sort, icon) => {
    setup({ search: { sort } })
    const button = screen.getByRole('button', { name: /^Сортування:/ })
    expect(button.innerHTML).toContain(icon)
  })

  it('leaves the count empty when no row is shown', () => {
    setup({ all: [makeUser(), makeUser({ id: 'u-2' })], filtered: [] })
    expect(screen.getByTestId('users-count')).toBeEmptyDOMElement()
  })

  it('leaves the count empty until the list has loaded', () => {
    setup({ users: undefined, filtered: [makeUser()], pending: true, showSkeleton: true })
    expect(screen.getByTestId('users-count')).toBeEmptyDOMElement()
  })

  it('drops the role from the address when «Усі ролі» is picked', async () => {
    const { onSearchChange } = setup({ search: { role: 'HR' } })
    await userEvent.click(screen.getByRole('button', { name: roleLabel('HR') }))
    const sheet = await screen.findByRole('dialog', { name: 'Роль' })
    expect(within(sheet).getByRole('option', { name: 'Усі ролі' })).toHaveAttribute(
      'aria-selected',
      'false',
    )
    await userEvent.click(within(sheet).getByRole('option', { name: 'Усі ролі' }))
    expect(onSearchChange.mock.calls).toStrictEqual([[{ role: undefined }]])
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('clears the role with exactly the role key', async () => {
    const { onSearchChange } = setup({ search: { role: 'HR' } })
    await userEvent.click(screen.getByRole('button', { name: 'Скинути роль' }))
    expect(onSearchChange.mock.calls).toStrictEqual([[{ role: undefined }]])
  })

  it('resets the search and the role together from the nothing-found state', async () => {
    const { onSearchChange } = setup({ filtered: [], search: { q: 'zz', role: 'HR' } })
    await userEvent.click(screen.getByRole('button', { name: 'Скинути фільтри' }))
    expect(onSearchChange.mock.calls).toStrictEqual([[{ q: undefined, role: undefined }]])
  })

  it('clears the search with exactly the search key', async () => {
    const { onSearchChange } = setup({ search: { q: 'ol' } })
    await userEvent.click(screen.getByRole('button', { name: 'Очистити пошук' }))
    expect(onSearchChange.mock.calls).toStrictEqual([[{ q: undefined }, { replace: true }]])
  })

  it('names the search field and keeps it empty without a query', () => {
    setup()
    expect(screen.getByRole('searchbox', { name: 'Пошук користувачів' })).toHaveValue('')
  })

  it('marks the list busy only while it refetches', () => {
    setup({ pending: true })
    expect(screen.getByTestId('users-list')).toHaveAttribute('aria-busy', 'true')
  })

  it('does not mark an idle list busy', () => {
    setup()
    expect(screen.getByTestId('users-list')).not.toHaveAttribute('aria-busy')
  })

  it('shows the added time under the oldest-first sort too', () => {
    setup({ search: { sort: 'added' } })
    expect(screen.getByTestId('user-added-u-1')).not.toBeEmptyDOMElement()
  })

  it('lists every sort with its direction and goes back to the name sort', async () => {
    const { onSearchChange } = setup({ search: { sort: '-name' } })
    await userEvent.click(screen.getByRole('button', { name: /^Сортування:/ }))
    const list = await screen.findByRole('listbox', { name: 'Сортування' })
    const labels = within(list)
      .getAllByRole('option')
      .map((o) => o.getAttribute('aria-label'))
    expect([...labels].sort()).toEqual(
      [
        'За ім’ям А → Я',
        'За ім’ям Я → А',
        'За роллю А → Я',
        'За роллю Я → А',
        'Додано Спочатку нові',
        'Додано Спочатку старі',
      ].sort(),
    )
    await userEvent.click(within(list).getByRole('option', { name: 'За ім’ям А → Я' }))
    expect(onSearchChange).toHaveBeenCalledWith({ sort: 'name' })
  })

  it('shows the offline line as soon as the connection drops', () => {
    setup()
    act(() => onlineManager.setOnline(false))
    expect(screen.getByText('Немає з’єднання. Показано збережені дані.')).toBeInTheDocument()
  })

  it('marks only the matched part of a hidden field', () => {
    setup({ all: [makeUser({ telegram: '@olenka_dev' })], search: { q: 'LENKA' } })
    const mark = screen.getByText('lenka')
    expect(mark.tagName).toBe('MARK')
    expect(mark.parentElement?.textContent).toBe('Telegram: @olenka_dev')
  })

  it('marks a match at the very start of a hidden field', () => {
    setup({ all: [makeUser({ telegram: '@olenka_dev' })], search: { q: '@olenka' } })
    expect(screen.getByText('@olenka').tagName).toBe('MARK')
  })

  it('names a technology match', () => {
    setup({ all: [makeUser({ techStack: ['Rust', 'Go'] })], search: { q: 'rust' } })
    expect(
      screen.getByRole('link', {
        name: `Олена Коваль Технології: Rust , Go ${roleLabel('SENIOR')} olena @example. com`,
      }),
    ).toBeInTheDocument()
  })

  it('says the archive date in the name of an archived row', () => {
    setup({ all: [makeUser({ archivedAt: ARCHIVED_AT })] })
    const date = formatDate(ARCHIVED_AT, 'uk', 'short')
    expect(
      screen.getByRole('link', {
        name: `Олена Коваль ${roleLabel('SENIOR')} Архівовано ${date}`,
      }),
    ).toBeInTheDocument()
    expect(screen.getByText(`Архівовано ${date}`)).toBeInTheDocument()
  })

  it('leaves an idle restore button enabled and quiet', () => {
    setup({ all: [makeUser({ archivedAt: ARCHIVED_AT })] })
    const button = screen.getByRole('button', { name: 'Відновити з архіву Олена Коваль' })
    expect(button).not.toHaveAttribute('aria-disabled')
    expect(button).not.toHaveAttribute('aria-busy')
  })

  it('leaves the archive action enabled on another user', async () => {
    setup()
    fireEvent.contextMenu(screen.getByRole('link', { name: /Олена Коваль/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Дії з користувачем Олена Коваль' })
    expect(
      within(sheet).getByRole('button', { name: 'Архівувати користувача' }),
    ).not.toHaveAttribute('aria-disabled')
  })

  it.each(['SENIOR', 'DROP', 'JUNIOR'] as const)('restores a %s with the role', (role) => {
    setup({ all: [makeUser({ role })] })
    expect(restoreArgs).toStrictEqual([
      ['u-1', { name: 'Олена Коваль', role, onRestored: expect.any(Function) }],
    ])
  })

  it('flags only the own row as self', () => {
    setup({ all: [makeUser({ id: ME, role: 'ADMIN' }), makeUser({ id: 'u-2' })] })
    expect(screen.getByTestId(`user-row-${ME}`)).toHaveAttribute('data-self', 'true')
    expect(screen.getByTestId('user-row-u-2')).not.toHaveAttribute('data-self')
  })

  it('draws no chip for a user without a stack on a tablet', () => {
    setup({ device: 'tablet', all: [makeUser({ role: 'JUNIOR', techStack: null })] })
    expect(screen.queryByText('Stryker was here')).not.toBeInTheDocument()
    expect(screen.queryByText(/^\+\d/)).not.toBeInTheDocument()
  })

  it('ignores a held mouse button', () => {
    vi.useFakeTimers()
    try {
      setup()
      fireEvent.pointerDown(screen.getByRole('link', { name: /Олена Коваль/ }), {
        pointerType: 'mouse',
      })
      act(() => {
        vi.advanceTimersByTime(600)
      })
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  /** Clicks the row link; the count includes one call from the guard that stops navigation. */
  const clickPrevented = (link: HTMLElement) => {
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
    const prevented = vi.spyOn(click, 'preventDefault')
    fireEvent(link, click)
    return prevented.mock.calls.length
  }
  const guarded = () => {
    const link = screen.getByRole('link', { name: /Олена Коваль/ })
    link.parentElement?.addEventListener('click', (e) => e.preventDefault())
    return link
  }

  it('lets a plain tap and a short touch follow the link', () => {
    setup()
    const link = guarded()
    expect(clickPrevented(link)).toBe(1)
    fireEvent.pointerDown(link, { pointerType: 'touch' })
    fireEvent.pointerUp(link)
    expect(clickPrevented(link)).toBe(1)
  })

  it('swallows only the click that ends a held touch', () => {
    vi.useFakeTimers()
    try {
      setup()
      const link = guarded()
      fireEvent.pointerDown(link, { pointerType: 'touch' })
      act(() => {
        vi.advanceTimersByTime(500)
      })
      expect(clickPrevented(link)).toBe(2)
      expect(clickPrevented(link)).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('steps the status with the arrow keys and wraps at both ends', () => {
    const { onSearchChange } = setup()
    const group = screen.getByRole('radiogroup', { name: 'Статус' })
    fireEvent.keyDown(group, { key: 'ArrowRight' })
    fireEvent.keyDown(group, { key: 'ArrowLeft' })
    expect(onSearchChange.mock.calls).toStrictEqual([[{ status: 'archived' }], [{ status: 'all' }]])
    expect(screen.getByRole('radio', { name: 'Усі' })).toHaveFocus()
  })

  it('wraps forward from the last status and keeps one pill in the tab order', () => {
    const { onSearchChange } = setup({ search: { status: 'all' } })
    fireEvent.keyDown(screen.getByRole('radiogroup', { name: 'Статус' }), { key: 'ArrowRight' })
    expect(onSearchChange.mock.calls).toStrictEqual([[{ status: 'active' }]])
    expect(screen.getAllByRole('radio').map((r) => r.tabIndex)).toEqual([-1, -1, 0])
    expect(screen.getAllByRole('radio').map((r) => r.getAttribute('aria-checked'))).toEqual([
      'false',
      'false',
      'true',
    ])
  })

  it('shows the large title with the active total on a phone', () => {
    setup({ all: [makeUser(), makeUser({ id: 'u-2' }), makeUser({ id: 'u-3' })] })
    expect(screen.getByRole('heading', { level: 1, name: 'Користувачі' })).not.toHaveClass(
      'sr-only',
    )
    expect(screen.getByTestId('users-subtitle')).toHaveTextContent(/^3 активні$/)
  })

  it.each([
    [{ status: 'archived' }, '1 в архіві'],
    [{ status: 'all' }, '1 користувач'],
    [{ q: 'ол' }, '1 з 1 активний'],
  ] as const)('repeats the count line in the subtitle for %o', (search, text) => {
    setup({ search })
    expect(screen.getByTestId('users-subtitle').textContent).toBe(text)
  })

  it('leaves the subtitle empty when no row is shown or nothing has loaded', () => {
    setup({ filtered: [] })
    expect(screen.getByTestId('users-subtitle')).toBeEmptyDOMElement()
  })

  it('leaves the subtitle empty until the list has loaded', () => {
    setup({ users: undefined, filtered: [makeUser()], pending: true, showSkeleton: true })
    expect(screen.getByTestId('users-subtitle')).toBeEmptyDOMElement()
  })

  it('keeps the title for screen readers only on a tablet, where the bar shows it', () => {
    setup({ device: 'tablet' })
    expect(screen.getByRole('heading', { level: 1, name: 'Користувачі' })).toHaveClass('sr-only')
    expect(screen.queryByTestId('users-subtitle')).not.toBeInTheDocument()
  })

  it('marks the role chip as active only with a chosen role', () => {
    setup({ search: { role: 'HR' } })
    expect(screen.getByTestId('users-role-chip')).toHaveAttribute('data-active', 'true')
  })

  it('draws the role chip dashed and unmarked without a chosen role', () => {
    setup()
    expect(screen.getByTestId('users-role-chip')).not.toHaveAttribute('data-active')
    expect(screen.getByRole('button', { name: 'Роль' })).toHaveClass(
      'border-dashed',
      'group-data-[active=true]:border-transparent',
    )
    // The outline goes round the cross too.
    expect(screen.getByTestId('users-role-chip')).toHaveClass(
      'data-[active=true]:ring-primary/60',
      'data-[active=true]:bg-primary/10',
    )
  })

  it('tells the layout which device it draws', () => {
    setup({ device: 'tablet' })
    expect(screen.getByTestId('users-touch-list')).toHaveAttribute('data-device', 'tablet')
  })

  it('puts «Ви» in a pill of its own', () => {
    setup({ all: [makeUser({ id: ME, role: 'ADMIN' }), makeUser({ id: 'u-2' })] })
    expect(screen.getAllByTestId('user-you-pill')).toHaveLength(1)
    expect(
      within(screen.getByTestId(`user-row-${ME}`)).getByTestId('user-you-pill'),
    ).toHaveTextContent('Ви')
  })

  it('counts zero of the loaded users when a filter leaves no row', () => {
    const all = [makeUser(), makeUser({ id: 'u-2' }), makeUser({ id: 'u-3' })]
    setup({ all, filtered: [], search: { q: 'zz' } })
    expect(screen.getByTestId('users-count').textContent).toBe('0 з 3')
    expect(screen.getByTestId('users-subtitle').textContent).toBe('0 з 3 активні')
  })

  it('says the archive is empty in the subtitle and counts zero', () => {
    setup({ all: [], search: { status: 'archived' } })
    expect(screen.getByTestId('users-count').textContent).toBe('0 в архіві')
    expect(screen.getByTestId('users-subtitle').textContent).toBe('Архів порожній')
  })

  it('counts a filled archive in the subtitle', () => {
    setup({
      all: [makeUser({ archivedAt: new Date('2026-03-05T10:00:00.000Z') })],
      search: { status: 'archived' },
    })
    expect(screen.getByTestId('users-subtitle').textContent).toBe('1 в архіві')
  })

  it('leaves count and subtitle empty for an empty unfiltered list', () => {
    setup({ all: [] })
    expect(screen.getByTestId('users-count')).toBeEmptyDOMElement()
    expect(screen.getByTestId('users-subtitle')).toBeEmptyDOMElement()
  })

  it('leaves an empty all-users list uncounted too', () => {
    setup({ all: [], search: { status: 'all' } })
    expect(screen.getByTestId('users-subtitle')).toBeEmptyDOMElement()
  })

  it('offers the sort only once the list has loaded', () => {
    setup({ users: undefined, filtered: [], pending: true, showSkeleton: true })
    expect(screen.queryByRole('button', { name: /^Сортування:/ })).not.toBeInTheDocument()
  })

  it('ignores other keys on the status pills', () => {
    const { onSearchChange } = setup()
    fireEvent.keyDown(screen.getByRole('radiogroup', { name: 'Статус' }), { key: 'Enter' })
    expect(onSearchChange).not.toHaveBeenCalled()
  })
})

describe('UsersTouchList: review fixes', () => {
  const ARCHIVED_AT = new Date('2026-03-05T10:00:00.000Z')
  const FOCUS_RING = [
    'focus-visible:outline-none',
    'focus-visible:ring-2',
    'focus-visible:ring-ring',
  ]
  const link = () => screen.getByRole('link', { name: /Олена Коваль/ })
  const clickPrevented = (el: HTMLElement) => {
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
    const prevented = vi.spyOn(click, 'preventDefault')
    fireEvent(el, click)
    return prevented.mock.calls.length
  }
  const hold = (el: HTMLElement, ms = 500) => {
    fireEvent.pointerDown(el, { pointerType: 'touch', clientX: 10, clientY: 10 })
    act(() => {
      vi.advanceTimersByTime(ms)
    })
  }

  // SOL-U2-H-2
  it('refuses a second restore from the sheet while one is pending', async () => {
    restore.isPending = true
    setup({ all: [makeUser({ archivedAt: ARCHIVED_AT })] })
    fireEvent.contextMenu(link())
    const sheet = await screen.findByRole('dialog', { name: 'Дії з користувачем Олена Коваль' })
    const button = within(sheet).getByRole('button', { name: 'Відновити з архіву' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAttribute('aria-busy', 'true')
    await userEvent.click(button)
    expect(restore.mutate).not.toHaveBeenCalled()
    expect(
      screen.getByRole('dialog', { name: 'Дії з користувачем Олена Коваль' }),
    ).toBeInTheDocument()
  })

  it('leaves the sheet restore enabled and quiet while idle', async () => {
    setup({ all: [makeUser({ archivedAt: ARCHIVED_AT })] })
    fireEvent.contextMenu(link())
    const sheet = await screen.findByRole('dialog', { name: 'Дії з користувачем Олена Коваль' })
    const button = within(sheet).getByRole('button', { name: 'Відновити з архіву' })
    expect(button).not.toHaveAttribute('aria-disabled')
    expect(button).not.toHaveAttribute('aria-busy')
  })

  // SOL-U2-M-1
  it('caps a pasted search at the length the address accepts', async () => {
    const { onSearchChange } = setup()
    const input = screen.getByRole('searchbox', { name: 'Пошук користувачів' })
    expect(input).toHaveAttribute('maxlength', '200')
    await userEvent.click(input)
    await userEvent.paste('я'.repeat(250))
    const q = (onSearchChange.mock.calls.at(-1)?.[0] as { q: string }).q
    expect(q).toHaveLength(200)
    expect(patchUsersSearch({}, { q }).q).toBe(q)
  })

  // SOL-U2-M-2
  it('runs the phone picker as a listbox from the keyboard', async () => {
    const user = userEvent.setup()
    const { onSearchChange } = setup({ search: { role: 'HR' } })
    const opener = screen.getByRole('button', { name: roleLabel('HR') })
    expect(opener).toHaveAttribute('aria-expanded', 'false')
    await user.click(opener)
    expect(opener).toHaveAttribute('aria-expanded', 'true')
    const list = await screen.findByRole('listbox', { name: 'Фільтр за роллю' })
    const options = within(list).getAllByRole('option')
    const selected = within(list).getByRole('option', { name: roleLabel('HR') })
    await waitFor(() => expect(selected).toHaveFocus())
    expect(options.map((o) => o.tabIndex)).toEqual(options.map((o) => (o === selected ? 0 : -1)))
    await user.keyboard('{Home}')
    expect(options[0]).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(options[0]).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(options[1]).toHaveFocus()
    await user.keyboard('{End}')
    expect(options.at(-1)).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(options.at(-1)).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(options.at(-2)).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(onSearchChange.mock.calls).toHaveLength(1)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(opener).toHaveFocus())
  })

  it('closes the phone picker on Escape and returns focus to its opener', async () => {
    const user = userEvent.setup()
    const { onSearchChange } = setup()
    const opener = screen.getByRole('button', { name: /^Сортування:/ })
    await user.click(opener)
    await screen.findByRole('listbox', { name: 'Сортування' })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(opener).toHaveFocus())
    expect(opener).toHaveAttribute('aria-expanded', 'false')
    expect(onSearchChange).not.toHaveBeenCalled()
  })

  // SOL-U2-M-3
  it('does not reopen the sheet from the context menu of the same held touch', () => {
    vi.useFakeTimers()
    try {
      setup()
      const el = link()
      hold(el)
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
      expect(screen.getByRole('dialog')).toHaveAttribute('data-state', 'closed')
      fireEvent.contextMenu(el)
      expect(screen.getByRole('dialog')).toHaveAttribute('data-state', 'closed')
    } finally {
      vi.useRealTimers()
    }
  })

  it('swallows the release click when the context menu opened the sheet during a touch', () => {
    vi.useFakeTimers()
    try {
      setup()
      const el = link()
      el.parentElement?.addEventListener('click', (e) => e.preventDefault())
      hold(el, 100)
      fireEvent.contextMenu(el)
      expect(
        screen.getByRole('dialog', { name: 'Дії з користувачем Олена Коваль' }),
      ).toBeInTheDocument()
      expect(clickPrevented(el)).toBe(2)
      act(() => {
        vi.advanceTimersByTime(1000)
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('never swallows a keyboard activation', () => {
    vi.useFakeTimers()
    try {
      setup()
      const el = link()
      el.parentElement?.addEventListener('click', (e) => e.preventDefault())
      hold(el)
      const key = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })
      const prevented = vi.spyOn(key, 'preventDefault')
      fireEvent(el, key)
      expect(prevented).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    [11, 0, false],
    [0, 11, false],
    [10, 0, true],
    [6, 8, true],
  ])('treats a touch that moved %i by %i px as a hold: %s', (dx, dy, opens) => {
    vi.useFakeTimers()
    try {
      setup()
      const el = link()
      fireEvent.pointerDown(el, { pointerType: 'touch', clientX: 10, clientY: 10 })
      fireEvent.pointerMove(el, { pointerType: 'touch', clientX: 10 + dx, clientY: 10 + dy })
      act(() => {
        vi.advanceTimersByTime(500)
      })
      expect(screen.queryByRole('dialog') !== null).toBe(opens)
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops a hold when the touch is cancelled', () => {
    vi.useFakeTimers()
    try {
      setup()
      const el = link()
      fireEvent.pointerDown(el, { pointerType: 'touch', clientX: 10, clientY: 10 })
      fireEvent.pointerCancel(el)
      act(() => {
        vi.advanceTimersByTime(600)
      })
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  // SOL-U2-M-4
  it('reveals the folded technologies from the «+N» chip on a tablet', async () => {
    setup({
      device: 'tablet',
      all: [makeUser({ role: 'JUNIOR', techStack: ['React', 'Node.js', 'Postgres', 'Go'] })],
    })
    const chip = screen.getByRole('button', { name: 'Ще 2: Postgres, Go' })
    expect(chip).toHaveClass('min-h-11', 'min-w-11', ...FOCUS_RING)
    expect(screen.queryByText('Postgres')).not.toBeInTheDocument()
    await userEvent.click(chip)
    expect(await screen.findByText('Postgres')).toBeInTheDocument()
    expect(screen.getByText('Go')).toBeInTheDocument()
  })

  it.each([
    [['Kubernetes operators', 'Go'], ['Kubernetes operators'], 'Ще 1: Go'],
    [['Kubernetes operators'], ['Kubernetes operators'], null],
    [[], [], null],
    [['Sixteen chars ok'], ['Sixteen chars ok'], null],
    [['Go', 'Kubernetes operators'], ['Go'], 'Ще 1: Kubernetes operators'],
    [['TypeScript', 'Erlang'], ['TypeScript', 'Erlang'], null],
    [['TypeScript', 'Haskell'], ['TypeScript'], 'Ще 1: Haskell'],
    [['Go', 'C', 'R'], ['Go', 'C'], 'Ще 1: R'],
  ] as const)('shows whole chips of %j that fit the track: %j', (techStack, shown, more) => {
    setup({ device: 'tablet', all: [makeUser({ role: 'JUNIOR', techStack: [...techStack] })] })
    const row = within(screen.getByTestId('user-row-u-1'))
    const chips = row.queryAllByTestId('user-chip')
    expect(chips.map((chip) => chip.textContent)).toEqual([...shown])
    // A chip is never cut: a first name that does not fit wraps, the others go behind «+N».
    for (const chip of chips) expect(chip).not.toHaveClass('truncate')
    expect(row.queryByRole('button', { name: /^Ще / })?.getAttribute('aria-label') ?? null).toBe(
      more,
    )
    expect(row.queryByRole('button', { name: /^Ще / })?.textContent ?? null).toBe(
      more ? `+${techStack.length - shown.length}` : null,
    )
  })

  it('gives the tablet menus rows of a touch height', async () => {
    setup({ device: 'tablet' })
    await userEvent.click(screen.getByRole('button', { name: 'Дії: Олена Коваль' }))
    for (const item of await screen.findAllByRole('menuitem')) expect(item).toHaveClass('min-h-11')
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: 'Роль' }))
    for (const item of await screen.findAllByRole('menuitemradio'))
      expect(item).toHaveClass('min-h-11')
  })

  // SOL-U2-M-5
  it('shows a senior by technical roles and anyone else by the stack on a tablet', () => {
    const [first, second] = Object.keys(TECHNICAL_ROLE_LABELS) as TechnicalRole[]
    const label = (r: TechnicalRole) => i18n._(TECHNICAL_ROLE_LABELS[r])
    setup({
      device: 'tablet',
      all: [
        makeUser({
          id: 'sen',
          role: 'SENIOR',
          technicalRoles: [first!, second!],
          techStack: ['Cobol'],
        }),
        makeUser({ id: 'jun', role: 'JUNIOR', technicalRoles: [first!], techStack: ['Fortran'] }),
      ],
    })
    const senior = within(screen.getByTestId('user-row-sen'))
    // OD-7: a role label over the budget wraps, and «+1» follows it: never a number without a name.
    const chip = senior.getByTestId('user-chip')
    expect(chip).toHaveTextContent(label(first!))
    expect(chip).toHaveClass('h-auto', 'max-w-full', '[overflow-wrap:anywhere]')
    expect(chip).not.toHaveClass('whitespace-nowrap')
    const more = senior.getByRole('button', { name: `Ще 1: ${label(second!)}` })
    expect(more).toHaveTextContent('+1')
    expect(more).toHaveClass('justify-start')
    expect(senior.getByTestId('user-chips')).toHaveClass('min-h-5', 'flex-wrap', 'pb-1')
    expect(senior.queryByText('Cobol')).not.toBeInTheDocument()
    const junior = within(screen.getByTestId('user-row-jun'))
    expect(junior.getByText('Fortran')).toHaveClass('whitespace-nowrap')
    expect(junior.getByTestId('user-chips')).toHaveClass('h-5')
    expect(junior.getByTestId('user-chips')).not.toHaveClass('flex-wrap')
    expect(junior.queryByText(label(first!))).not.toBeInTheDocument()
  })

  // SOL-U2-M-6
  it('keeps the focus ring and the touch size on every row control', async () => {
    setup({ all: [makeUser({ archivedAt: ARCHIVED_AT })] })
    const icon = screen.getByRole('button', { name: 'Відновити з архіву Олена Коваль' })
    expect(icon).toHaveClass('h-11', 'w-11', ...FOCUS_RING)
    fireEvent.contextMenu(link())
    const sheet = await screen.findByRole('dialog', { name: 'Дії з користувачем Олена Коваль' })
    for (const action of [
      within(sheet).getByRole('link', { name: 'Відкрити профіль' }),
      within(sheet).getByRole('button', { name: 'Відновити з архіву' }),
    ])
      expect(action).toHaveClass('min-h-12', ...FOCUS_RING)
  })

  it('keeps the focus ring and the touch size on the filter and sort controls', () => {
    setup()
    expect(screen.getByRole('button', { name: 'Роль' })).toHaveClass('h-11', ...FOCUS_RING)
    expect(screen.getByRole('button', { name: /^Сортування:/ })).toHaveClass('h-11', ...FOCUS_RING)
  })

  // SOL-U3R2-M-2: a background refetch says busy and leaves the rows at full opacity.
  it('marks the list busy without dimming it', () => {
    setup({ pending: true })
    expect(screen.getByTestId('users-list')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByTestId('users-list').className).not.toMatch(/opacity/)
  })

  // ---- review round 2 ----
  const touch = (
    type: 'pointerDown' | 'pointerUp' | 'pointerMove' | 'pointerCancel' | 'pointerLeave',
    id: number,
    at = 10,
    // An open sheet hides the row from the accessibility tree, so a test may pass the link itself.
    el = link(),
  ) => fireEvent[type](el, { pointerType: 'touch', pointerId: id, clientX: at, clientY: at })
  const tick = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms)
    })
  const guardedLink = () => {
    const el = link()
    el.parentElement?.addEventListener('click', (e) => e.preventDefault())
    return el
  }

  // SOL-U2R2-H-1
  it('returns focus to the picker opener after a pick even when the opener never had focus', async () => {
    setup()
    const opener = screen.getByRole('button', { name: 'Роль' })
    fireEvent.click(opener)
    expect(opener).not.toHaveFocus()
    const list = await screen.findByRole('listbox', { name: 'Фільтр за роллю' })
    fireEvent.click(within(list).getByRole('option', { name: roleLabel('HR') }))
    await waitFor(() => expect(opener).toHaveFocus())
  })

  it('returns focus to the picker opener after Escape even when the opener never had focus', async () => {
    setup()
    const opener = screen.getByRole('button', { name: /^Сортування:/ })
    fireEvent.click(opener)
    const list = await screen.findByRole('listbox', { name: 'Сортування' })
    await waitFor(() => expect(within(list).getAllByRole('option')[0]).toHaveFocus())
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(opener).toHaveFocus())
  })

  it('moves the one tab stop of the picker with the arrow keys and keeps the selection', async () => {
    const user = userEvent.setup()
    setup({ search: { role: 'HR' } })
    await user.click(screen.getByRole('button', { name: roleLabel('HR') }))
    const list = await screen.findByRole('listbox', { name: 'Фільтр за роллю' })
    const options = within(list).getAllByRole('option')
    const selected = within(list).getByRole('option', { name: roleLabel('HR') })
    await waitFor(() => expect(selected).toHaveFocus())
    await user.keyboard('{Home}{ArrowDown}')
    expect(options.map((o) => o.tabIndex)).toEqual(options.map((_, i) => (i === 1 ? 0 : -1)))
    expect(options.map((o) => o.getAttribute('aria-selected') === 'true')).toEqual(
      options.map((o) => o === selected),
    )
  })

  it('starts the tab stop on the selected option again on the next open', async () => {
    const user = userEvent.setup()
    setup({ search: { role: 'HR' } })
    const opener = screen.getByRole('button', { name: roleLabel('HR') })
    await user.click(opener)
    await screen.findByRole('listbox', { name: 'Фільтр за роллю' })
    await user.keyboard('{Home}{Escape}')
    await waitFor(() => expect(opener).toHaveFocus())
    await user.click(opener)
    const list = await screen.findByRole('listbox', { name: 'Фільтр за роллю' })
    await waitFor(() =>
      expect(within(list).getByRole('option', { name: roleLabel('HR') })).toHaveFocus(),
    )
  })

  // SOL-U2R2-M-1
  it('does not treat a second finger as a hold, nor let its release end the first', () => {
    vi.useFakeTimers()
    try {
      setup()
      touch('pointerDown', 1)
      touch('pointerDown', 2)
      tick(600)
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the hold of the first finger when another pointer is released', () => {
    vi.useFakeTimers()
    try {
      setup()
      touch('pointerDown', 1)
      touch('pointerUp', 2)
      touch('pointerMove', 2, 90)
      touch('pointerCancel', 2)
      tick(500)
      expect(
        screen.getByRole('dialog', { name: 'Дії з користувачем Олена Коваль' }),
      ).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the hold when another pointer leaves the row', () => {
    vi.useFakeTimers()
    try {
      setup()
      touch('pointerDown', 1)
      touch('pointerLeave', 2)
      tick(500)
      expect(
        screen.getByRole('dialog', { name: 'Дії з користувачем Олена Коваль' }),
      ).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops the hold when its pointer leaves the row', () => {
    vi.useFakeTimers()
    try {
      setup()
      touch('pointerDown', 1)
      touch('pointerLeave', 1)
      tick(600)
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('starts a new hold after a held touch whose release never reached the row', () => {
    vi.useFakeTimers()
    try {
      setup()
      const el = link()
      touch('pointerDown', 1)
      tick(500)
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
      expect(screen.getByRole('dialog')).toHaveAttribute('data-state', 'closed')
      touch('pointerDown', 2, 10, el)
      tick(500)
      expect(screen.getByRole('dialog')).toHaveAttribute('data-state', 'open')
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not open from the context menu of a touch that already moved away', () => {
    vi.useFakeTimers()
    try {
      setup()
      touch('pointerDown', 1)
      touch('pointerMove', 1, 60)
      fireEvent.contextMenu(link())
      tick(600)
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('swallows the release click of a held touch whose sheet was dismissed while it was down', () => {
    vi.useFakeTimers()
    try {
      setup()
      const el = guardedLink()
      touch('pointerDown', 1)
      tick(500)
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
      expect(screen.getByRole('dialog')).toHaveAttribute('data-state', 'closed')
      touch('pointerUp', 1)
      expect(clickPrevented(el)).toBe(2)
      // The next tap is a new gesture and follows the link.
      touch('pointerDown', 1)
      touch('pointerUp', 1)
      expect(clickPrevented(el)).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets a keyboard activation through without spending the held touch release', () => {
    vi.useFakeTimers()
    try {
      setup()
      const el = guardedLink()
      touch('pointerDown', 1)
      tick(500)
      const key = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })
      const prevented = vi.spyOn(key, 'preventDefault')
      fireEvent(el, key)
      expect(prevented).toHaveBeenCalledTimes(1)
      touch('pointerUp', 1, 10, el)
      expect(clickPrevented(el)).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('forgets a release click that never came once a new pointer goes down', () => {
    vi.useFakeTimers()
    try {
      setup()
      const el = guardedLink()
      touch('pointerDown', 1)
      tick(500)
      touch('pointerUp', 1, 10, el)
      fireEvent.pointerDown(el, { pointerType: 'mouse', pointerId: 5 })
      expect(clickPrevented(el)).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  // SOL-U2R2-M-2
  it.each(['{Enter}', ' '])(
    'opens the named «+N» list with the key %j and returns focus on Escape',
    async (key) => {
      const user = userEvent.setup()
      setup({
        device: 'tablet',
        all: [makeUser({ role: 'JUNIOR', techStack: ['React', 'Node.js', 'Postgres', 'Go'] })],
      })
      const chip = screen.getByRole('button', { name: 'Ще 2: Postgres, Go' })
      chip.focus()
      await user.keyboard(key)
      const popup = await screen.findByRole('dialog', { name: 'Ще 2' })
      expect(
        within(popup)
          .getAllByRole('listitem')
          .map((li) => li.textContent),
      ).toEqual(['Postgres', 'Go'])
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(chip).toHaveFocus()
    },
  )

  it('puts no block element inside the «+N» button', () => {
    setup({
      device: 'tablet',
      all: [makeUser({ role: 'JUNIOR', techStack: ['React', 'Node.js', 'Postgres'] })],
    })
    const chip = screen.getByRole('button', { name: 'Ще 1: Postgres' })
    expect(chip.innerHTML).not.toContain('<div')
  })

  // SOL-U2R2-M-4
  it('keeps the press feedback on the row, sheet, filter and sort controls', async () => {
    setup({ all: [makeUser({ archivedAt: ARCHIVED_AT })] })
    expect(screen.getByRole('button', { name: 'Відновити з архіву Олена Коваль' })).toHaveClass(
      'active:bg-accent',
    )
    expect(screen.getByRole('button', { name: 'Роль' })).toHaveClass('active:bg-accent')
    expect(screen.getByRole('button', { name: /^Сортування:/ })).toHaveClass('active:bg-accent')
    fireEvent.contextMenu(link())
    const sheet = await screen.findByRole('dialog', { name: 'Дії з користувачем Олена Коваль' })
    expect(within(sheet).getByRole('link', { name: 'Відкрити профіль' })).toHaveClass(
      'active:bg-accent',
    )
  })

  // DS-M-2: muted text at 60 % fell under the AA contrast; only the picture and the name are dimmed.
  it.each(['mobile', 'tablet'] as const)('an archived row on %s dims no text', (device) => {
    setup({ device, all: [makeUser({ archivedAt: ARCHIVED_AT, telegram: '@olena' })] })
    const row = screen.getByTestId('user-row-u-1')
    expect(row).toHaveAttribute('data-archived', 'true')
    expect(row).toHaveClass('group')
    expect(row.outerHTML.match(/:opacity-60/g)).toHaveLength(1)
    expect(within(row).getByText('Олена Коваль')).toHaveClass(
      'group-data-[archived=true]:text-muted-foreground',
    )
  })

  it('a held row selects no text and opens no menu of the system; its ring is inside', () => {
    setup()
    expect(link()).toHaveClass('select-none', '[-webkit-touch-callout:none]')
    expect(link()).toHaveClass('focus-visible:ring-2', 'focus-visible:ring-inset')
  })

  it('an archived person has a dimmed picture', () => {
    setup({ all: [makeUser({ archivedAt: ARCHIVED_AT })] })
    expect(screen.getByTestId('user-avatar')).toHaveClass('group-data-[archived=true]:opacity-60')
  })

  it('the reason why oneself cannot be archived is not dimmed', async () => {
    const all = [makeUser({ id: ME, role: 'ADMIN' })]
    cleanup()
    setup({ device: 'tablet', all })
    await userEvent.click(screen.getByRole('button', { name: 'Дії: Олена Коваль' }))
    const item = await screen.findByRole('menuitem', { name: /^Архівувати/ })
    expect(item).toHaveClass('data-[disabled]:opacity-100')
    expect(within(item).getByText('Архівувати')).toHaveClass('text-muted-foreground')
  })

  // DS-H-1 (OD-7): a name and an email wrap, at every width.
  it.each(['mobile', 'tablet'] as const)('cuts neither the name nor the email on %s', (device) => {
    setup({ device })
    for (const text of ['Олена Коваль', 'olena@example.com']) {
      const shown = screen.getByText(text)
      expect(shown).toHaveClass('[overflow-wrap:anywhere]')
      expect(shown.className).not.toMatch(/truncate|line-clamp/)
    }
  })

  it('a tablet row without contacts keeps no empty line for them under 768 px', () => {
    setup({
      device: 'tablet',
      all: [
        makeUser({ id: 'none' }),
        makeUser({ id: 'handle', telegram: '@olena' }),
        makeUser({ id: 'chips', role: 'JUNIOR', techStack: ['React'] }),
      ],
    })
    const contacts = screen.getAllByTestId('user-contacts').map((one) => one.dataset['empty'])
    expect(contacts).toEqual(['true', undefined, undefined])
  })

  // SP-L-4
  it('the menu of a tablet row opens the profile', async () => {
    setup({ device: 'tablet' })
    await userEvent.click(screen.getByRole('button', { name: 'Дії: Олена Коваль' }))
    expect(await screen.findByRole('menuitem', { name: 'Відкрити профіль' })).toHaveAttribute(
      'href',
      '/profile/u-1',
    )
  })

  it('a tablet row names what matched when no chip or handle on it shows that', () => {
    const all = [
      makeUser({ role: 'JUNIOR', telegram: '@olena_k', techStack: ['React', 'Go', 'Kubernetes'] }),
    ]
    const match = (q: string) => {
      const view = render(
        <UsersTouchList
          device="tablet"
          meId={ME}
          restored={new Set()}
          search={{ q }}
          onSearchChange={vi.fn()}
          users={all}
          filtered={all}
          pending={false}
          showSkeleton={false}
          failed={false}
          selectedId={null}
          onRetry={vi.fn()}
          onCreate={vi.fn()}
          onEdit={vi.fn()}
          onArchive={vi.fn()}
          onRestored={vi.fn()}
        />,
        { wrapper: I18nTestProvider },
      )
      const text = screen.queryByTestId('user-match')?.textContent
      view.unmount()
      return text
    }
    expect(match('kube')).toBe('Технології: React, Go, Kubernetes')
    expect(match(' KUBE ')).toBe('Технології: React, Go, Kubernetes')
    expect(match('react')).toBeUndefined()
    expect(match(' react ')).toBeUndefined()
    expect(match('olena_k')).toBeUndefined()
    expect(match('')).toBeUndefined()
  })

  // SP-M-1
  it.each(['mobile', 'tablet'] as const)('marks the one chosen row on %s', (device) => {
    setup({
      device,
      all: [makeUser(), makeUser({ id: 'u-2', displayName: 'Ігор' })],
      selectedId: 'u-2',
    })
    expect(screen.getByTestId('user-row-u-2')).toHaveAttribute('data-selected', 'true')
    expect(screen.getByTestId('user-row-u-1')).not.toHaveAttribute('data-selected')
    const current = screen.getAllByRole('link').filter((a) => a.hasAttribute('aria-current'))
    expect(current).toHaveLength(1)
    expect(current[0]).toHaveTextContent('Ігор')
  })

  // DS-L-2
  it('the tablet skeleton has the tracks of a loaded row, the phone one does not', () => {
    const row = (device: 'mobile' | 'tablet') => {
      cleanup()
      setup({ device, users: undefined, filtered: [], showSkeleton: true })
      return screen.getAllByTestId('users-skeleton-row').at(-1)!
    }
    const tracks = [
      'grid',
      'min-h-[74px]',
      'grid-cols-[36px_minmax(0,1fr)_104px_44px]',
      'md:grid-cols-[36px_minmax(0,1fr)_196px_104px_44px]',
    ]
    const line = '[&+div]:before:h-px'
    expect(row('mobile')).toHaveClass('flex', 'min-h-[84px]', line)
    expect(row('mobile')).not.toHaveClass('grid')
    expect(row('mobile').innerHTML).not.toContain('col-start-3')
    expect(row('tablet')).toHaveClass(...tracks, line)
    expect(row('tablet').innerHTML).toContain('col-start-2 row-start-2')
    expect(row('tablet').innerHTML).toContain('col-start-3 row-start-1')
    cleanup()
    setup({ device: 'tablet' })
    expect(screen.getAllByTestId(/^user-row-/)[0]).toHaveClass(
      ...tracks,
      'data-[selected=true]:bg-accent',
    )
  })
})

describe('UsersTouchList: small things of a row and of the list', () => {
  it('beside the pane a row is the one of a phone: a button, its menu, no added date, no swipe', () => {
    setup({
      device: 'tablet',
      onPick: vi.fn(),
      search: { sort: 'added' },
      selectedId: 'u-1',
      all: [makeUser(), makeUser({ id: 'u-2', displayName: 'Ігор', role: 'ADMIN' })],
    })
    expect(screen.getByTestId('users-touch-list')).toHaveAttribute('data-rows', 'phone')
    const picked = within(screen.getByTestId('user-row-u-1'))
    const other = within(screen.getByTestId('user-row-u-2'))
    expect(picked.getByRole('button', { name: /^Олена/ })).toHaveAttribute('aria-current', 'true')
    expect(other.getByRole('button', { name: /^Ігор/ })).not.toHaveAttribute('aria-current')
    expect(picked.getByRole('button', { name: /^Дії/ })).toBeInTheDocument()
    expect(other.queryByRole('button', { name: /^Дії/ })).toBeNull()
    expect(screen.queryByTestId('user-added-u-1')).toBeNull()
    expect(screen.queryByTestId('user-swipe-actions')).toBeNull()
  })

  it('a phone row has a sheet instead of a menu', () => {
    setup()
    expect(screen.queryByRole('button', { name: /^Дії/ })).toBeNull()
    expect(screen.getByTestId('users-filter-row')).toHaveClass('overflow-x-auto')
    // `use-return-focus` looks for it.
    expect(screen.getByTestId('user-row-u-1')).toHaveAttribute('data-list-row', 'true')
  })

  it.each([
    ['mobile', 'phone'],
    ['tablet', null],
  ] as const)('%s: rows of a phone %s, only code can focus the heading', (device, rows) => {
    setup({ device })
    expect(screen.getByTestId('users-touch-list').getAttribute('data-rows')).toBe(rows)
    expect(screen.getByRole('heading', { level: 1 })).toHaveAttribute('tabindex', '-1')
  })

  it.each([
    [{ q: '  zzz ' }, 'Немає користувачів, що відповідають пошуку «zzz».'],
    [{ role: 'HR' }, /^Немає користувачів із роллю «/],
  ] as const)('nothing found for %o: says what was asked', (search, text) => {
    setup({ search, filtered: [] })
    expect(screen.getByText(text)).toBeInTheDocument()
  })

  it('nobody at all: no count', () => {
    setup({ all: [] })
    expect(screen.getByTestId('users-count')).toBeEmptyDOMElement()
  })

  it.each([
    [['TypeScript, NestJS and PostgreSQL'], true],
    [['Go'], false],
    [null, false],
  ])('a tablet row with the stack %j: a second line %s', (techStack, wraps) => {
    setup({ device: 'tablet', all: [makeUser({ role: 'JUNIOR', techStack })] })
    expect(/min-h-5 flex-wrap/.test(screen.getByTestId('user-row-u-1').innerHTML)).toBe(wraps)
  })

  it.each([
    ['the own row', { id: ME, role: 'ADMIN' }, true],
    ['another one', {}, false],
  ] as const)('the sheet of %s: «Архівувати» is dimmed %s', async (_, user, dimmed) => {
    setup({ all: [makeUser(user)] })
    fireEvent.contextMenu(screen.getByRole('link'))
    const label = await screen.findByText('Архівувати користувача')
    expect(label.classList.contains('text-muted-foreground')).toBe(dimmed)
  })
})

// SP-M-2 (PR #1857): the swipe of users.md §2.2.
describe('UsersTouchList: swipe on a phone row', () => {
  const content = () => screen.getByTestId('user-swipe-content')
  const layer = () => screen.getByTestId('user-swipe-actions')
  const at = (x: number, y = 0, pointerId = 1, pointerType = 'touch') => ({
    pointerId,
    pointerType,
    clientX: x,
    clientY: y,
  })
  const swipe = (from: number, to: number, y = 0) => {
    fireEvent.pointerDown(content(), at(from))
    fireEvent.pointerMove(content(), at(to, y))
    fireEvent.pointerUp(content(), at(to, y))
  }
  const isOpen = () => /data-swipe="open"/.test(screen.getByTestId('user-row-u-1').innerHTML)

  it('up and down stay with the browser, and the row slides only when let go', () => {
    setup()
    expect(content()).toHaveClass('touch-pan-y', 'transition-transform')
    expect(content()).toHaveClass('motion-reduce:transition-none')
    fireEvent.pointerDown(content(), at(200))
    fireEvent.pointerMove(content(), at(150))
    expect(content()).not.toHaveClass('transition-transform')
  })

  it('each action is as wide as its share of the opening and answers a press', () => {
    setup()
    expect(within(layer()).getByText('Змінити')).toHaveClass('w-[88px]', 'active:brightness-125')
    expect(within(layer()).getByText('Архівувати')).toHaveClass(
      'w-[88px]',
      'text-white',
      'active:brightness-110',
    )
  })

  it('to the left past a third opens «Змінити» and «Архівувати»', () => {
    const handlers = setup()
    expect(layer()).toHaveClass('invisible')
    swipe(200, 200 - 59)
    expect(isOpen()).toBe(true)
    expect(layer()).not.toHaveClass('invisible')
    expect(content()).toHaveStyle({ transform: 'translateX(-176px)' })
    fireEvent.click(within(layer()).getByText('Змінити'), { detail: 1 })
    expect(handlers.onEdit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'u-1' }))
    expect(isOpen()).toBe(false)
    swipe(200, 100)
    fireEvent.click(within(layer()).getByText('Архівувати'), { detail: 1 })
    expect(handlers.onArchive).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: 'u-1' }),
    )
  })

  it.each([
    ['a third or less', 200 - 58, 0],
    ['to the right', 300, 0],
    ['down, a scroll', 120, 90],
  ])('%s: nothing opens', (_, x, y) => {
    setup()
    swipe(200, x, y)
    expect(isOpen()).toBe(false)
    expect(content().style.transform).toBe('')
  })

  it('follows the finger, never past the actions and never past the start', () => {
    setup()
    fireEvent.pointerDown(content(), at(300))
    fireEvent.pointerMove(content(), at(290))
    expect(content().style.transform).toBe('')
    fireEvent.pointerMove(content(), at(260))
    expect(content()).toHaveStyle({ transform: 'translateX(-40px)' })
    fireEvent.pointerMove(content(), at(20))
    expect(content()).toHaveStyle({ transform: 'translateX(-176px)' })
    // Another finger has no say.
    fireEvent.pointerMove(content(), at(299, 0, 2))
    fireEvent.pointerUp(content(), at(299, 0, 2))
    expect(content()).toHaveStyle({ transform: 'translateX(-176px)' })
    fireEvent.pointerMove(content(), at(400))
    expect(content().style.transform).toBe('')
  })

  it('a cancelled one goes back to where it began', () => {
    setup()
    fireEvent.pointerDown(content(), at(200))
    fireEvent.pointerMove(content(), at(50))
    fireEvent.pointerCancel(content(), at(50))
    expect(isOpen()).toBe(false)
    swipe(200, 50)
    fireEvent.pointerDown(content(), at(50))
    fireEvent.pointerMove(content(), at(200))
    fireEvent.pointerCancel(content(), at(200))
    expect(isOpen()).toBe(true)
  })

  // CI of 390770722: the browser took a quick swipe for a fling and ate the next tap.
  it('a sideways move is taken from the browser, any other one is left to it', () => {
    setup()
    expect(fireEvent.touchMove(content())).toBe(true)
    fireEvent.pointerDown(content(), at(200))
    fireEvent.pointerMove(content(), at(195))
    expect(fireEvent.touchMove(content())).toBe(true)
    fireEvent.pointerMove(content(), at(150))
    expect(fireEvent.touchMove(content())).toBe(false)
    fireEvent.pointerUp(content(), at(150))
    expect(fireEvent.touchMove(content())).toBe(true)
    fireEvent.pointerDown(content(), at(200))
    fireEvent.pointerMove(content(), at(190, 90))
    expect(fireEvent.touchMove(content())).toBe(true)
  })

  it('exactly a third, or as much down as aside, opens nothing', () => {
    setup()
    swipe(176 / 3, 0)
    expect(isOpen()).toBe(false)
    swipe(200, 100, 100)
    expect(isOpen()).toBe(false)
  })

  it('anywhere on the page, back to the start and then down it stays a swipe', () => {
    setup()
    fireEvent.pointerDown(content(), at(200, 500))
    fireEvent.pointerMove(content(), at(150, 500))
    fireEvent.pointerMove(content(), at(195, 500))
    expect(content()).toHaveStyle({ transform: 'translateX(-5px)' })
    fireEvent.pointerMove(content(), at(160, 600))
    expect(content()).toHaveStyle({ transform: 'translateX(-40px)' })
  })

  it('a touch that scrolls is let go: the rest of it moves nothing and fails nowhere', () => {
    setup()
    const failed = vi.fn()
    window.addEventListener('error', failed)
    fireEvent.pointerDown(content(), at(200))
    fireEvent.pointerMove(content(), at(200, 60))
    fireEvent.pointerMove(content(), at(50, 60))
    fireEvent.pointerUp(content(), at(50, 60))
    window.removeEventListener('error', failed)
    expect(failed).not.toHaveBeenCalled()
    expect(isOpen()).toBe(false)
  })

  it('a second finger does not take the row over', () => {
    setup()
    fireEvent.pointerDown(content(), at(200))
    fireEvent.pointerDown(content(), at(100, 0, 2))
    fireEvent.pointerMove(content(), at(150))
    expect(content()).toHaveStyle({ transform: 'translateX(-50px)' })
  })

  it('takes only the click of its own swipe', () => {
    setup()
    const link = screen.getByRole('link')
    expect(fireEvent.click(link, { detail: 1 })).toBe(true)
    swipe(200, 50)
    fireEvent.click(link, { detail: 1 })
    expect(isOpen()).toBe(true)
    fireEvent.click(link, { detail: 1 })
    expect(isOpen()).toBe(false)
  })

  it('listens to the page only while it is open, and before anyone can stop the touch', () => {
    const add = vi.spyOn(document, 'addEventListener')
    const remove = vi.spyOn(document, 'removeEventListener')
    const calls = (spy: { mock: { calls: unknown[][] } }) =>
      spy.mock.calls.filter(([type]) => type === 'pointerdown').map(([, , capture]) => capture)
    setup()
    expect(calls(add)).toEqual([])
    swipe(200, 50)
    expect(calls(add)).toEqual([true])
    expect(calls(remove)).toEqual([])
    fireEvent.pointerDown(document.body, at(0))
    expect(calls(add)).toEqual([true])
    expect(calls(remove)).toEqual([true])
    add.mockRestore()
    remove.mockRestore()
  })

  it('back to the right closes it; a short pull back leaves it open', () => {
    setup()
    swipe(200, 50)
    swipe(50, 50 + 58)
    expect(isOpen()).toBe(true)
    swipe(50, 50 + 59)
    expect(isOpen()).toBe(false)
  })

  it('the click of the swipe and a tap on the open row do not lead to the profile', () => {
    setup()
    const link = screen.getByRole('link')
    swipe(200, 50)
    expect(fireEvent.click(link, { detail: 1 })).toBe(false)
    expect(isOpen()).toBe(true)
    fireEvent.pointerDown(content(), at(50))
    fireEvent.pointerUp(content(), at(50))
    expect(fireEvent.click(link, { detail: 1 })).toBe(false)
    expect(isOpen()).toBe(false)
    fireEvent.pointerDown(content(), at(50))
    fireEvent.pointerUp(content(), at(50))
    expect(fireEvent.click(link, { detail: 1 })).toBe(true)
    // The keyboard opens the profile, whatever the finger has left open.
    swipe(200, 50)
    expect(fireEvent.click(link, { detail: 0 })).toBe(true)
  })

  it('a touch anywhere else closes it, one on the row does not', () => {
    setup()
    swipe(200, 50)
    fireEvent.pointerDown(layer(), at(300))
    expect(isOpen()).toBe(true)
    fireEvent.pointerDown(document.body, at(0))
    expect(isOpen()).toBe(false)
  })

  it('a mouse does not swipe', () => {
    setup()
    fireEvent.pointerDown(content(), at(200, 0, 1, 'mouse'))
    fireEvent.pointerMove(content(), at(50, 0, 1, 'mouse'))
    fireEvent.pointerUp(content(), at(50, 0, 1, 'mouse'))
    expect(isOpen()).toBe(false)
  })

  it('a keyboard and a screen reader never meet the actions', () => {
    setup()
    expect(layer()).toHaveAttribute('aria-hidden', 'true')
    for (const button of within(layer()).getAllByRole('button', { hidden: true }))
      expect(button).toHaveAttribute('tabindex', '-1')
    expect(screen.queryByRole('button', { name: 'Архівувати' })).toBeNull()
  })

  it('the own row says why there is no archive', () => {
    setup({ all: [makeUser({ id: ME, role: 'ADMIN' })] })
    expect(within(layer()).getByText('Змінити')).toBeInTheDocument()
    expect(within(layer()).getByText('Не можна архівувати себе')).toBeInTheDocument()
    expect(within(layer()).getAllByRole('button', { hidden: true })).toHaveLength(1)
  })

  it('another ADMIN has nothing to swipe to', () => {
    setup({ all: [makeUser({ role: 'ADMIN' })] })
    expect(screen.queryByTestId('user-swipe-actions')).toBeNull()
    swipe(200, 50)
    expect(isOpen()).toBe(false)
  })

  it('an archived one only comes back', () => {
    setup({
      all: [makeUser({ archivedAt: new Date('2026-03-05T10:00:00.000Z') })],
      search: { status: 'archived' },
    })
    const buttons = within(layer()).getAllByRole('button', { hidden: true })
    expect(buttons.map((button) => button.textContent)).toEqual(['Відновити'])
    fireEvent.click(buttons[0]!)
    expect(restore.mutate).toHaveBeenCalledOnce()
  })
})
