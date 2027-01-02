/** The unsettled writes above the Users list (spec `users.md` §2.9.1, §2.9.2). */
import { feedback } from '@/test/feedback'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UserProfileDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { get } = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({ api: { get } }))

import { clearSnackbars } from '@/lib/undo-toast'
import {
  dropWrite,
  findWrite,
  patchWrite,
  putWrite,
  useWrites,
  type Write,
} from '@/lib/user-writes'
import { UserWriteBanners } from '../UserWriteBanners'

const EMAIL = 'nova.user@example.com'
const put = (over: Partial<Write> = {}) =>
  putWrite({
    id: 'w',
    kind: 'edit',
    state: 'failed',
    userId: 'u-1',
    name: 'Ірина Лис',
    open: false,
    holdsValues: false,
    ...over,
  })
const users = [{ id: 'u-1', displayName: 'Ірина зі списку' }] as unknown as UserProfileDto[]

function show(rows: UserProfileDto[] | undefined = users, of?: string) {
  const onOpenUser = vi.fn()
  const onShowInList = vi.fn()
  const client = new QueryClient()
  render(
    <I18nTestProvider>
      <QueryClientProvider client={client}>
        <button data-testid="users-status-tabs">
          <span aria-checked="true" role="radio" tabIndex={0}>
            Активні
          </span>
        </button>
        <main data-testid="profile-page" tabIndex={-1} />
        <UserWriteBanners
          users={rows}
          onOpenUser={onOpenUser}
          onShowInList={onShowInList}
          {...(of ? { of } : {})}
        />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  return { onOpenUser, onShowInList, client }
}
const banner = (kind = 'edit', state = 'failed') =>
  screen.getByTestId(`user-write-${kind}-${state}`)
const act$ = () => screen.getByTestId('user-write-act')

beforeEach(async () => {
  vi.resetAllMocks()
  const all = renderHook(() => useWrites()).result.current
  act(() => {
    for (const { id } of all) dropWrite(id)
    clearSnackbars()
  })
  await loadCatalog('uk')
})

describe('what stands above the list', () => {
  it('nothing, while every write is settled or speaks in its own open container', () => {
    put({ open: true })
    show()
    expect(screen.queryByTestId('user-write-banners')).toBeNull()
  })

  it.each<[Partial<Write>, string]>([
    [{ kind: 'create', state: 'pending', email: EMAIL }, `Створюємо користувача: ${EMAIL}`],
    [{ kind: 'edit', state: 'pending' }, 'Зберігаємо зміни: Ірина Лис'],
    [{ kind: 'archive', state: 'pending' }, 'Архівуємо: Ірина Лис'],
    [{ kind: 'restore', state: 'pending' }, 'Відновлюємо: Ірина Лис'],
    [{ kind: 'contract', state: 'pending' }, 'Зберігаємо контракт: Ірина Лис'],
    [{ kind: 'create', state: 'unknown', email: EMAIL }, `Невідомо, чи створено ${EMAIL}`],
    [{ kind: 'edit', state: 'unknown' }, 'Невідомо, чи зміни збережено: Ірина Лис'],
    [{ kind: 'archive', state: 'unknown' }, 'Невідомо, чи користувача Ірина Лис архівовано'],
    [{ kind: 'restore', state: 'unknown' }, 'Невідомо, чи користувача Ірина Лис відновлено'],
    [{ kind: 'contract', state: 'unknown' }, 'Невідомо, чи контракт збережено: Ірина Лис'],
    [
      { kind: 'ready', state: 'unknown' },
      'Невідомо, чи контракт позначено готовим до підписання: Ірина Лис',
    ],
    [{ kind: 'create', state: 'failed' }, 'Не вдалося створити користувача: Ірина Лис'],
    [{ kind: 'edit', state: 'failed' }, 'Не вдалося зберегти зміни: Ірина Лис'],
    [{ kind: 'archive', state: 'failed' }, 'Не вдалося архівувати: Ірина Лис'],
    [{ kind: 'restore', state: 'failed' }, 'Не вдалося відновити: Ірина Лис'],
    [{ kind: 'contract', state: 'failed' }, 'Не вдалося зберегти контракт: Ірина Лис'],
    [
      { kind: 'ready', state: 'failed' },
      'Не вдалося позначити контракт готовим до підписання: Ірина Лис',
    ],
    [
      { kind: 'create', state: 'unchanged', email: EMAIL },
      `${EMAIL} у списку немає, схоже, користувача не створено.`,
    ],
    [{ kind: 'create', state: 'exists', email: EMAIL }, 'Схоже, цього користувача вже створено'],
    [
      { kind: 'edit', state: 'conflict' },
      'Профіль змінили, поки зберігалися ваші зміни: Ірина Лис',
    ],
    [
      { kind: 'edit', state: 'unchanged', onOpen: () => {} },
      'Не вдалося зберегти зміни: Ірина ЛисСхоже, зміни не збережено. «Відкрити» поверне введене.',
    ],
    [
      { kind: 'contract', state: 'unchanged' },
      'Не вдалося зберегти контракт: Ірина ЛисСхоже, зміни не збережено. «Відкрити» покаже дані з сервера.',
    ],
    [
      { kind: 'edit', state: 'failed', reloaded: true, name: '' },
      'Не вдалося зберегти зміни: Ірина зі спискуСторінку перезавантажено: зміни не збережено. «Відкрити» покаже дані з сервера.',
    ],
    [
      { kind: 'ready', state: 'unknown', reloaded: true, name: '' },
      'Невідомо, чи контракт позначено готовим до підписання: Ірина зі спискуСторінку перезавантажено. «Відкрити» покаже дані з сервера.',
    ],
    [
      { kind: 'create', state: 'unknown', reloaded: true, userId: null },
      'Сторінку перезавантажено: невідомо, чи створено користувача. Перевірте список.',
    ],
    [
      { kind: 'archive', state: 'unknown', reloaded: true, name: '', userId: 'gone' },
      'Невідомо, чи користувача архівовано',
    ],
    [
      { kind: 'archive', state: 'unknown', checkFailed: true },
      'Невідомо, чи користувача Ірина Лис архівованоПеревірка не вдалася. Спробуйте ще раз.',
    ],
    [
      { kind: 'restore', state: 'unknown', notListed: true },
      'Невідомо, чи користувача Ірина Лис відновленоЦієї людини вже немає у списку. Результат не підтверджено.',
    ],
    [
      { kind: 'edit', state: 'unknown', stillRunning: true },
      'Невідомо, чи зміни збережено: Ірина ЛисСервер ще може обробляти запит. Перевірте ще раз за хвилину.',
    ],
    // What an earlier check said is over once the outcome is known.
    [
      { kind: 'edit', state: 'conflict', stillRunning: true },
      'Профіль змінили, поки зберігалися ваші зміни: Ірина Лис',
    ],
  ])('%#: %j', (over, text) => {
    put(over)
    show()
    const box = banner(over.kind, over.state)
    // The buttons come after the text.
    expect(
      box.textContent?.replace(/(Перевірити|Відкрити|Показати в списку)?(Приховати)?$/, ''),
    ).toBe(text)
    const failed = over.state === 'failed' || over.state === 'unchanged'
    expect(box).toHaveAttribute('role', failed ? 'alert' : 'status')
  })

  it('an email breaks only before «@» and after a dot', () => {
    put({ kind: 'create', state: 'unknown', email: EMAIL })
    show()
    const pieces = banner('create', 'unknown').innerHTML
    expect(pieces).toContain('nova.<wbr>user<wbr>@example.<wbr>com')
    expect(pieces).not.toContain('<wbr>nova')
  })

  it('a pending one is waited for: no action, nothing to hide', () => {
    put({ state: 'pending', onOpen: vi.fn() })
    show()
    expect(within(banner('edit', 'pending')).queryByRole('button')).toBeNull()
  })

  // CP-M-1: «Невідомо, чи користувача користувач архівовано».
  it.each([
    ['edit', 'unknown', 'Невідомо, чи зміни збережено'],
    ['archive', 'unknown', 'Невідомо, чи користувача архівовано'],
    ['restore', 'unknown', 'Невідомо, чи користувача відновлено'],
    ['contract', 'unknown', 'Невідомо, чи контракт збережено'],
    ['ready', 'unknown', 'Невідомо, чи контракт позначено готовим до підписання'],
    ['edit', 'failed', 'Не вдалося зберегти зміни'],
    ['archive', 'failed', 'Не вдалося архівувати користувача'],
    ['restore', 'failed', 'Не вдалося відновити користувача'],
    ['contract', 'failed', 'Не вдалося зберегти контракт'],
    ['ready', 'failed', 'Не вдалося позначити контракт готовим до підписання'],
  ] as const)('%s %s without a name: a whole sentence', (kind, state, text) => {
    put({ name: '', kind, state })
    show(null as never)
    expect(within(banner(kind, state)).getByText(text)).toBeInTheDocument()
  })

  it.each<[string, Partial<Write>, boolean]>([
    ['its archive', { kind: 'archive' }, true],
    ['its restore', { kind: 'restore' }, true],
    ['its edit, which the profile says itself', { kind: 'edit' }, false],
    ['the archive of somebody else', { kind: 'archive', userId: 'u-2' }, false],
    ['its archive from before a reload', { kind: 'archive', reloaded: true }, false],
  ])('on the profile of a user: %s', (_name, write, shown) => {
    put(write)
    show(users, 'u-1')
    expect(screen.queryByTestId('user-write-banners') !== null).toBe(shown)
  })

  it('takes the focus from code only, never as a stop of its own', () => {
    put()
    show()
    const banners = screen.getByTestId('user-write-banners')
    expect(banners).toHaveAttribute('tabindex', '-1')
    expect(banners).toHaveClass('outline-none')
  })

  it('newest first, two at once; the next one names itself behind «Показати»', () => {
    for (const name of ['Перший', 'Другий', 'Третій', 'Четвертий']) put({ id: name, name })
    show()
    const names = () =>
      screen
        .getAllByTestId('user-write-edit-failed')
        .map((box) => box.textContent?.replace('ВідкритиПриховати', ''))
    expect(names()).toEqual([
      'Не вдалося зберегти зміни: Четвертий',
      'Не вдалося зберегти зміни: Третій',
    ])
    const more = screen.getByTestId('user-write-more')
    expect(more).toHaveTextContent('Ще 2: Не вдалося зберегти зміни: ДругийПоказати')
    expect(more).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(more)
    expect(names()).toHaveLength(4)
    expect(screen.queryByTestId('user-write-more')).toBeNull()
  })
})

describe('the one action', () => {
  it.each<[string, Partial<Write>]>([
    ['Відкрити', { state: 'failed' }],
    ['Відкрити', { state: 'unchanged' }],
    ['Порівняти', { state: 'conflict' }],
    ['Створити знову', { kind: 'create', state: 'unchanged', email: EMAIL }],
    ['Відкрити', { kind: 'create', state: 'failed' }],
  ])('«%s» brings the container back: %j', (label, over) => {
    const onOpen = vi.fn()
    put({ ...over, onOpen })
    const { onOpenUser } = show()
    expect(act$()).toHaveTextContent(label)
    fireEvent.click(act$())
    expect(onOpen).toHaveBeenCalledOnce()
    expect(onOpenUser).not.toHaveBeenCalled()
  })

  it.each(['failed', 'conflict', 'unknown'] as const)(
    'a container that is gone is opened anew for the same user: %s',
    (state) => {
      put({ state })
      const { onOpenUser } = show()
      expect(act$()).toHaveTextContent('Відкрити')
      fireEvent.click(act$())
      expect(onOpenUser).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: 'w', userId: 'u-1' }),
      )
    },
  )

  it('a create after a reload can only be hidden', () => {
    put({ kind: 'create', state: 'unknown', userId: null, reloaded: true })
    show()
    expect(screen.queryByTestId('user-write-act')).toBeNull()
    expect(screen.getByTestId('user-write-hide')).toBeInTheDocument()
  })

  it('«Повторити» sends again and goes before «Відкрити»', () => {
    const onRetry = vi.fn()
    put({ kind: 'restore', onRetry, onOpen: vi.fn() })
    show()
    expect(act$()).toHaveTextContent('Повторити')
    fireEvent.click(act$())
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('a found user is shown in the list, and the notice is done', () => {
    put({ kind: 'create', state: 'exists', userId: null, email: EMAIL })
    const { onShowInList } = show()
    expect(act$()).toHaveTextContent('Показати в списку')
    fireEvent.click(act$())
    expect(onShowInList).toHaveBeenCalledExactlyOnceWith(EMAIL)
    expect(findWrite('w')).toBeUndefined()
  })

  it('a found user without a known e-mail: the list opens with an empty search', () => {
    put({ kind: 'create', state: 'exists', userId: null })
    const { onShowInList } = show()
    fireEvent.click(act$())
    expect(onShowInList).toHaveBeenCalledExactlyOnceWith('')
  })
})

describe('«Перевірити»', () => {
  const row = (archivedAt: string | null) => ({ data: [{ id: 'u-1', archivedAt }] })
  const snack = () => feedback()[0]?.message.id

  it('asks once and says so meanwhile', async () => {
    let answer!: (settle: () => void) => void
    const onCheck = vi.fn(() => new Promise<() => void>((resolve) => (answer = resolve)))
    put({ state: 'unknown', onCheck })
    show()
    expect(act$()).toHaveTextContent('Перевірити')
    expect(act$()).not.toHaveAttribute('aria-disabled')
    expect(act$()).not.toHaveAttribute('aria-busy')
    fireEvent.click(act$())
    fireEvent.click(act$())
    expect(onCheck).toHaveBeenCalledOnce()
    expect(act$()).toHaveTextContent('Перевірити')
    expect(act$()).toHaveAttribute('aria-disabled', 'true')
    expect(act$()).toHaveAttribute('aria-busy', 'true')
    await act(async () => answer(() => patchWrite('w', { state: 'unchanged' })))
    expect(banner('edit', 'unchanged')).toBeInTheDocument()
  })

  // After a reload there is no container: the list itself has the answer.
  it.each([
    ['archive', '2026-12-23T10:00:00Z', true],
    ['archive', null, false],
    ['restore', null, true],
    ['restore', '2026-12-23T10:00:00Z', false],
  ] as const)('%s, archived at %s: done %s', async (kind, archivedAt, done) => {
    get.mockResolvedValue(row(archivedAt))
    put({ kind, state: 'unknown' })
    const { client } = show()
    const refreshed = vi.spyOn(client, 'invalidateQueries')
    fireEvent.click(act$())
    await waitFor(() => expect(findWrite('w')?.state).toBe(done ? undefined : 'failed'))
    const said = kind === 'archive' ? 'Архівовано: {name}' : 'Користувача відновлено: {name}'
    const message = feedback()[0]?.message
    expect(message?.message).toBe(done ? said : undefined)
    expect(refreshed.mock.calls).toEqual(done ? [[{ queryKey: ['users-admin'] }]] : [])
    expect(Boolean(snack())).toBe(done)
  })

  it('a user who is not in the list any more: still unknown, and the banner says so', async () => {
    get.mockResolvedValue({ data: [] })
    put({ kind: 'archive', state: 'unknown' })
    show()
    fireEvent.click(act$())
    await waitFor(() => expect(findWrite('w')?.notListed).toBe(true))
    expect(findWrite('w')?.state).toBe('unknown')
    expect(feedback()).toEqual([])
  })

  it('a restored user whose name is not known is said without a name', async () => {
    get.mockResolvedValue(row(null))
    put({ kind: 'restore', state: 'unknown', name: '' })
    show([])
    fireEvent.click(act$())
    await waitFor(() => expect(feedback()[0]?.message.message).toBe('Користувача відновлено'))
  })

  it('an archived user whose name is not known is said without a name', async () => {
    get.mockResolvedValue(row('2026-12-23T10:00:00Z'))
    put({ kind: 'archive', state: 'unknown', name: '' })
    show([])
    fireEvent.click(act$())
    await waitFor(() => expect(findWrite('w')).toBeUndefined())
    expect(feedback()[0]?.message.message).toBe('Користувача архівовано')
  })
})

describe('«Приховати»', () => {
  it('without typed values hides at once; the focus stays with the banners, then the status', async () => {
    put({ id: 'a' })
    put({ id: 'b' })
    show()
    fireEvent.click(screen.getAllByTestId('user-write-hide')[0]!)
    expect(findWrite('b')).toBeUndefined()
    await waitFor(() => expect(screen.getByTestId('user-write-banners')).toHaveFocus())
    expect(screen.getByRole('region', { name: 'Незавершені зміни' })).toHaveFocus()
    fireEvent.click(screen.getByTestId('user-write-hide'))
    expect(screen.queryByTestId('user-write-banners')).toBeNull()
    await waitFor(() => expect(screen.getByRole('radio')).toHaveFocus())
  })

  it('on a profile the focus goes to the page', async () => {
    put({ kind: 'archive' })
    show(users, 'u-1')
    fireEvent.click(screen.getByTestId('user-write-hide'))
    await waitFor(() => expect(screen.getByTestId('profile-page')).toHaveFocus())
  })

  // V-4: run by hand, so a throw in the frame fails this test and not the whole run.
  it('with neither banners nor a status filter left the focus goes nowhere, quietly', () => {
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(0)
    put()
    show()
    screen.getByTestId('users-status-tabs').removeAttribute('data-testid')
    fireEvent.click(screen.getByTestId('user-write-hide'))
    const [run] = frame.mock.calls.at(-1)!
    frame.mockRestore()
    expect(() => run(0)).not.toThrow()
    expect(document.body).toHaveFocus()
  })

  it('with typed values asks first', async () => {
    put({ holdsValues: true })
    show()
    fireEvent.click(screen.getByTestId('user-write-hide'))
    const card = await screen.findByTestId('user-write-hide-confirm')
    expect(card).toHaveTextContent('Приховати й забути введене?')
    fireEvent.click(screen.getByTestId('user-write-hide-confirm-safe'))
    await waitFor(() => expect(screen.queryByTestId('user-write-hide-confirm')).toBeNull())
    expect(findWrite('w')).toBeDefined()
    fireEvent.click(screen.getByTestId('user-write-hide'))
    fireEvent.click(await screen.findByTestId('user-write-hide-confirm-act'))
    expect(findWrite('w')).toBeUndefined()
    // The frame that moves the focus runs while the page is still there.
    await waitFor(() => expect(screen.getByRole('radio')).toHaveFocus())
  })
})
