/** «Архівувати» of a profile asks the question of the Users list, with all it says about the outcome. */
import { feedback } from '@/test/feedback'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { UserProfileDto } from '@crm/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const viewer = vi.hoisted(() => ({ role: 'ADMIN' as string | null }))
const press = vi.hoisted(() => ({ ms: -Infinity }))
vi.mock('@/lib/double-press', () => ({
  get DOUBLE_PRESS_MS() {
    return press.ms
  },
}))
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(), delete: vi.fn(), post: vi.fn() } }))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: viewer.role && { id: 'me', ...viewer } }),
}))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useBlocker: () => ({ status: 'idle' }),
}))

import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { clearSnackbars } from '@/lib/undo-toast'
import { dropWrite, findWrite } from '@/lib/user-writes'
import { UserWriteBanners } from '@/components/users/UserWriteBanners'
import { AdminActionsMenu } from '../AdminActionsMenu'

const HR = {
  id: 'u-1',
  role: 'HR',
  displayName: 'Ірина Мельник',
  email: 'iryna@example.com',
  archivedAt: null,
} as unknown as UserProfileDto
const PLAIN = { type: 'user', role: 'HR', teamsCount: 0, pendingTransactions: [] }
const refused = (status: number, message: string) => ({
  isAxiosError: true,
  response: { status, data: { message } },
})
const noAnswer = { isAxiosError: true, code: 'ECONNABORTED', message: 'timeout' }
const submit = () => screen.getByTestId('archive-confirm-submit')

let rerender: (user: UserProfileDto) => void
function show(shown = HR) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const page = (user: UserProfileDto) => (
    <QueryClientProvider client={client}>
      <I18nTestProvider>
        <UserWriteBanners of="u-1" />
        <AdminActionsMenu userId="u-1" user={user} actions={['archive']} />
      </I18nTestProvider>
    </QueryClientProvider>
  )
  const view = render(page(shown))
  rerender = (user) => view.rerender(page(user))
  return client
}
async function ask() {
  await userEvent.click(screen.getByTestId('admin-actions-trigger'))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Архівувати' }))
  return screen.findByRole('alertdialog')
}
async function archive() {
  await ask()
  await screen.findByTestId('archive-plain-confirm')
  await userEvent.click(submit())
}

beforeEach(async () => {
  dropWrite('archive-u-1')
  dropWrite('restore-u-1')
  act(clearSnackbars)
  viewer.role = 'ADMIN'
  press.ms = -Infinity
  vi.mocked(api.get).mockReset().mockResolvedValue({ data: PLAIN })
  vi.mocked(api.delete).mockReset().mockResolvedValue({ data: {} })
  vi.mocked(api.post).mockReset().mockResolvedValue({ data: {} })
  await loadCatalog('uk')
})
afterEach(() => vi.restoreAllMocks())

describe('«Архівувати» in the menu of a profile', () => {
  it('asks for no name when nothing is attached, sends one request and says who went', async () => {
    const client = show()
    const refresh = vi.spyOn(client, 'invalidateQueries')
    await ask()
    expect(await screen.findByTestId('archive-plain-confirm')).toHaveTextContent('Ірина Мельник')
    expect(screen.queryByTestId('archive-confirm-name-input')).toBeNull()
    expect(api.delete).not.toHaveBeenCalled()

    await userEvent.click(submit())
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(api.delete).toHaveBeenCalledExactlyOnceWith('/users/u-1')
    expect(feedback().at(-1)?.message).toMatchObject({ values: { name: 'Ірина Мельник' } })
    const keys = refresh.mock.calls.map(([filters]) => filters!.queryKey)
    for (const key of [['user-profile'], ['users'], ['users-admin'], ['teams']])
      expect(keys).toContainEqual(key)
  })

  it('the focus comes back to the menu after «Скасувати»', async () => {
    show()
    await ask()
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await waitFor(() => expect(screen.getByTestId('admin-actions-trigger')).toHaveFocus())
    expect(api.delete).not.toHaveBeenCalled()

    // The menu that is closed without a choice asks nothing.
    await userEvent.click(screen.getByTestId('admin-actions-trigger'))
    await userEvent.keyboard('{Escape}')
    await act(() => new Promise((done) => setTimeout(done, 30)))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('the question comes when the menu has given the focus back, not over the open menu', async () => {
    show()
    await userEvent.click(screen.getByTestId('admin-actions-trigger'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Архівувати' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument()
  })

  it('the page learns meanwhile that the person is archived: the question goes for good', async () => {
    show()
    await ask()
    rerender({ ...HR, archivedAt: new Date('2026-12-26') })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    rerender(HR)
    await act(() => new Promise((done) => setTimeout(done, 30)))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('someone else archived the person a moment ago: the reason, the page is read again, nothing to repeat', async () => {
    vi.mocked(api.delete).mockRejectedValueOnce({
      isAxiosError: true,
      response: {
        status: 400,
        data: { statusCode: 400, code: 'USER_ALREADY_ARCHIVED', message: 'x' },
      },
    })
    const told = vi.spyOn(toast, 'error')
    const client = show()
    const refresh = vi.spyOn(client, 'invalidateQueries')
    await archive()
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(told).toHaveBeenCalledExactlyOnceWith('Користувача вже заархівовано')
    const keys = refresh.mock.calls.map(([filters]) => filters!.queryKey)
    expect(keys).toEqual(expect.arrayContaining([['user-profile'], ['users-admin']]))
    expect(findWrite('archive-u-1')).toBeUndefined()
    await waitFor(() => expect(screen.getByTestId('admin-actions-trigger')).toHaveFocus())
  })

  it('an archived person is brought back from the menu with one request', async () => {
    show({ ...HR, archivedAt: new Date('2026-12-26') })
    await userEvent.click(screen.getByTestId('admin-actions-trigger'))
    await userEvent.click(await screen.findByTestId('admin-actions-unarchive'))
    await waitFor(() => expect(api.post).toHaveBeenCalledOnce())
    expect(vi.mocked(api.post).mock.calls[0]![0]).toBe('/users/u-1/unarchive')
  })

  it('a repeat from the page that finds other consequences asks again', async () => {
    let fail!: (why: unknown) => void
    vi.mocked(api.delete).mockReturnValueOnce(new Promise((_, refuse) => (fail = refuse)))
    show()
    await archive()
    await waitFor(() => expect(api.delete).toHaveBeenCalledOnce())
    await userEvent.click(screen.getAllByRole('button', { name: /^(Закрити|Скасувати)$/ })[0]!)
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await act(async () => fail(refused(409, 'x')))
    vi.mocked(api.get).mockResolvedValue({ data: { ...PLAIN, teamsCount: 2 } })
    await userEvent.click(await screen.findByRole('button', { name: 'Повторити' }))
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument()
    expect(api.delete).toHaveBeenCalledOnce()
  })

  it('a lost answer is unknown: no second archive is offered, only a check', async () => {
    vi.mocked(api.delete).mockRejectedValue(noAnswer)
    show()
    await archive()
    expect(await screen.findByTestId('archive-unknown')).toBeVisible()
    expect(screen.queryByTestId('archive-confirm-submit')).toBeNull()

    vi.mocked(api.get).mockResolvedValue({ data: [{ ...HR, archivedAt: '2026-12-26' }] })
    await userEvent.click(screen.getByTestId('archive-check'))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(api.delete).toHaveBeenCalledOnce()
  })

  it('closed without an answer it stays on the page, and the menu opens it as it was', async () => {
    vi.mocked(api.delete).mockRejectedValue(noAnswer)
    show()
    await archive()
    await screen.findByTestId('archive-unknown')
    expect(screen.queryByTestId('user-write-banners')).toBeNull()
    await userEvent.click(screen.getAllByRole('button', { name: 'Закрити' })[0]!)
    expect(await screen.findByTestId('user-write-archive-unknown')).toBeVisible()

    await ask()
    expect(screen.getByTestId('archive-unknown')).toBeVisible()
    expect(screen.queryByTestId('archive-confirm-submit')).toBeNull()
  })

  it('a refused archive says why, and can be sent again', async () => {
    vi.mocked(api.delete).mockRejectedValueOnce(refused(409, 'Спершу закрийте проєкт'))
    show()
    await archive()
    expect(await screen.findByTestId('archive-failed')).toBeVisible()
    await waitFor(() => expect(submit()).not.toHaveAttribute('aria-disabled'))
    await userEvent.click(submit())
    await waitFor(() => expect(api.delete).toHaveBeenCalledTimes(2))
  })

  it('without a connection nothing is sent; the count of what goes along can be asked again', async () => {
    show()
    await ask()
    await screen.findByTestId('archive-plain-confirm')
    vi.mocked(api.get).mockRejectedValue(noAnswer)
    await userEvent.click(submit())
    expect(await screen.findByTestId('archive-impact-error')).toBeVisible()
    expect(api.delete).not.toHaveBeenCalled()

    vi.mocked(api.get).mockResolvedValue({ data: PLAIN })
    await userEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByTestId('archive-plain-confirm')).toBeVisible()
  })

  it('a double press neither answers the question nor closes it', async () => {
    press.ms = 500
    show()
    const dialog = await ask()
    await screen.findByTestId('archive-plain-confirm')
    fireEvent.pointerDown(submit())
    fireEvent.click(submit())
    fireEvent.pointerDown(document.body)
    fireEvent.click(document.body)
    // The impact is asked for again before the request goes.
    await act(() => new Promise((done) => setTimeout(done, 30)))
    expect(api.delete).not.toHaveBeenCalled()
    expect(dialog).toBeInTheDocument()
  })

  it.each([
    ['ADMIN', 1],
    ['MANAGER', 0],
    [null, 0],
  ])('the undo is offered to who may restore: %s', async (role, offers) => {
    viewer.role = role
    show()
    await archive()
    await waitFor(() => expect(feedback().at(-1)?.message).toBeDefined())
    expect(feedback().at(-1)?.action ? 1 : 0).toBe(offers)
  })

  it('an undo that failed stays on the page with a way to repeat it', async () => {
    vi.mocked(api.post).mockRejectedValue(refused(409, 'x'))
    show()
    await archive()
    await waitFor(() => expect(feedback().at(-1)?.action).toBeDefined())
    act(() => feedback().at(-1)!.action!.run())
    expect(await screen.findByTestId('user-write-restore-failed')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2))
  })
})
