/** The admin note saves at once and comes back with «Скасувати». */
import { feedback } from '@/test/feedback'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { clearSnackbars } from '@/lib/undo-toast'
import { SAVED_VIEW_ERROR, SAVED_VIEW_TEXT } from '@/test/saved-view-error'
import { AdminNoteDialog } from '../AdminNoteDialog'

const { http, toastError } = vi.hoisted(() => ({
  http: { get: vi.fn(), patch: vi.fn() },
  toastError: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('@/lib/axios', () => ({ api: http }))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useBlocker: () => ({ status: 'idle' }),
}))

const onClose = vi.fn()
let client: QueryClient
const open = (note: string | null, userId = 'u1') => {
  client = new QueryClient()
  client.setQueryData(['user-profile', 'u1'], {})
  client.setQueryData(['user-profile', 'u2'], {})
  return render(<AdminNoteDialog userId={userId} currentNote={note} onClose={onClose} />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    ),
  })
}
const field = () => screen.getByLabelText('Нотатка (макс. 2000 символів)')
const save = () => userEvent.click(screen.getByTestId('section-edit-save'))

beforeEach(async () => {
  http.patch.mockReset().mockResolvedValue({ data: {} })
  http.get.mockReset()
  onClose.mockReset()
  toastError.mockReset()
  act(() => clearSnackbars())
  await loadCatalog('uk')
})

it.each([
  ['a new note', null, 'Дзвонити після обіду', 'Дзвонити після обіду'],
  ['a changed note', 'Стара', 'Нова', 'Нова'],
  ['an emptied note', 'Стара', '', null],
])('%s is saved, and «Скасувати» brings the old one back', async (_, was, typed, sent) => {
  open(was)
  expect(field()).toHaveValue(was ?? '')
  fireEvent.change(field(), { target: { value: typed } })
  expect(field()).toHaveAccessibleDescription(`${typed.length}/2000`)
  await save()
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  expect(http.patch).toHaveBeenCalledExactlyOnceWith('/users/u1/note', { note: sent })
  expect(client.getQueryState(['user-profile', 'u1'])?.isInvalidated).toBe(true)
  expect(client.getQueryState(['user-profile', 'u2'])?.isInvalidated).toBe(false)
  expect(feedback()[0]?.message.message).toBe('Нотатку збережено')
  http.get.mockResolvedValue({ data: { user: { adminNote: sent } } })
  const run = feedback()[0]?.action?.run
  await act(async () => run?.())
  expect(http.get).toHaveBeenCalledExactlyOnceWith('/users/u1')
  expect(http.patch).toHaveBeenLastCalledWith('/users/u1/note', { note: was })
  expect(http.patch).toHaveBeenCalledTimes(2)
})

it('a note that was saved anew since: the undo sends nothing and says so', async () => {
  open('Стара')
  fireEvent.change(field(), { target: { value: 'Нова' } })
  await save()
  await waitFor(() => expect(feedback()).toHaveLength(1))
  http.get.mockResolvedValue({ data: { user: { adminNote: 'Ще новіша' } } })
  client.setQueryData(['another list'], [])
  const run = feedback()[0]?.action?.run
  await act(async () => run?.())
  expect(toastError).toHaveBeenCalledExactlyOnceWith(
    'Нічого не змінено: відтоді тут уже зберегли інше значення',
  )
  expect(http.patch).toHaveBeenCalledTimes(1)
  // Only this person is read again.
  expect(client.getQueryState(['another list'])?.isInvalidated).toBe(false)
})

it('saved, but the answer is unavailable: the catalog text, a refetch, the form closes (#1880)', async () => {
  http.patch.mockRejectedValue(SAVED_VIEW_ERROR)
  open(null)
  fireEvent.change(field(), { target: { value: 'Н' } })
  await save()
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  expect(toastError).toHaveBeenCalledExactlyOnceWith(SAVED_VIEW_TEXT)
  expect(client.getQueryState(['user-profile', 'u1'])?.isInvalidated).toBe(true)
  expect(feedback()).toEqual([])
})

it('the account changed before that answer: its text is not shown to the new one', async () => {
  let fail!: (error: unknown) => void
  http.patch.mockReturnValue(new Promise((_, reject) => (fail = reject)))
  open(null)
  fireEvent.change(field(), { target: { value: 'Н' } })
  await save()
  await waitFor(() => expect(http.patch).toHaveBeenCalled())
  act(() => clearSnackbars())
  await act(async () => fail(SAVED_VIEW_ERROR))
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  expect(toastError).not.toHaveBeenCalled()
})

it.each([[null], ['Стара']])('an untouched note (%s) sends nothing', async (note) => {
  open(note)
  const form = screen.getByRole('dialog', { name: /Нотатка адміністратора/ })
  expect(within(form).getByText('Нотатка')).toBeInTheDocument()
  expect(field()).toHaveAttribute('placeholder', 'Внутрішня нотатка, видна лише адміністраторам')
  await save()
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(http.patch).not.toHaveBeenCalled()
})

it('a typed note asks before it is lost', async () => {
  open(null)
  fireEvent.change(field(), { target: { value: 'Н' } })
  await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByText('Вийти без збереження?')).toBeInTheDocument()
})

it('a save without an answer holds the note of this person only', async () => {
  http.patch.mockRejectedValueOnce(new Error('Network Error'))
  const view = open(null, 'u3')
  fireEvent.change(field(), { target: { value: 'Н' } })
  await save()
  expect(await screen.findByTestId('section-edit-unknown')).toBeInTheDocument()
  view.unmount()
  open(null, 'u4')
  fireEvent.change(field(), { target: { value: 'Н' } })
  await save()
  expect(http.patch).toHaveBeenCalledTimes(2)
})
