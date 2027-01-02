/**
 * SeniorAvailabilitySection (vacancy-queue design §5.2): reads GET /users/:id/availability, shows the
 * stored value, and PUTs the chosen one. The calendar popover is not driven here (DatePickerField
 * has its own tests); a stored day seeds the draft instead.
 */
import { feedback } from '@/test/feedback'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { setupI18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { i18n } from '@/lib/i18n'
import { SeniorAvailabilitySection } from '../SeniorAvailabilitySection'

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(), put: vi.fn() } }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { api } from '@/lib/axios'
import { toast } from 'sonner'
import { clearSnackbars } from '@/lib/undo-toast'

const USER = '5a110014-0000-4000-bb00-0000000000a2'

// far future: a FREE day that is today or past reads as plain «Вільно» (see the label)
const FUTURE = '2099-11-01'

function renderSection(i18nInstance = i18n, userIds: string[] = [USER], canEdit = true) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <I18nProvider i18n={i18nInstance}>
        {userIds.map((id) => (
          <SeniorAvailabilitySection key={id} userId={id} canEdit={canEdit} />
        ))}
      </I18nProvider>
    </QueryClientProvider>,
  )
  return { client: qc }
}

beforeEach(() => {
  vi.clearAllMocks()
  clearSnackbars()
})

describe('SeniorAvailabilitySection', () => {
  it('read-only (#1615 g2, a MANAGER on a shared senior): the stored value, no toggle, no save', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { status: 'BUSY' } })
    renderSection(i18n, [USER], false)
    expect(await screen.findByTestId('senior-availability-current')).toHaveTextContent('Зайнято')
    expect(screen.queryByTestId('senior-availability-status')).toBeNull()
    expect(screen.queryByTestId('senior-availability-save')).toBeNull()
    expect(vi.mocked(api.put)).not.toHaveBeenCalled()
  })

  it('read-only, never set: «Не вказано»', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: null })
    renderSection(i18n, [USER], false)
    expect(await screen.findByTestId('senior-availability-current')).toHaveTextContent('Не вказано')
    expect(screen.queryByTestId('senior-availability-save')).toBeNull()
  })

  it('never set: «Не вказано», FREE without a day cannot be saved', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: null })
    renderSection()
    expect(await screen.findByTestId('senior-availability-current')).toHaveTextContent('Не вказано')
    expect(vi.mocked(api.get)).toHaveBeenCalledWith(`/users/${USER}/availability`)
    expect(screen.getByTestId('senior-availability-from')).toBeInTheDocument()
    expect(screen.getByTestId('senior-availability-save')).toBeDisabled()
  })

  it('a stored FREE day is shown and seeds the draft; saving it PUTs the same value', async () => {
    const free = { status: 'FREE', availableFrom: FUTURE }
    vi.mocked(api.get).mockResolvedValue({ data: free })
    vi.mocked(api.put).mockResolvedValue({ data: free })
    renderSection()
    // §5.2: a short month («1 лист.»), not the full «1 листопада» (SPEC-L-1)
    expect(await screen.findByTestId('senior-availability-current')).toHaveTextContent(
      /^Вільно з 1 лист\.$/,
    )
    await userEvent.click(screen.getByTestId('senior-availability-save'))
    await waitFor(() =>
      expect(vi.mocked(api.put)).toHaveBeenCalledWith(`/users/${USER}/availability`, free),
    )
    await waitFor(() => expect(feedback().map(({ kind }) => kind)).toEqual(['snackbar']))
    expect(feedback()[0]?.message.message).toBe('Доступність збережено')
  })

  it('switching to BUSY hides the day and PUTs {status: BUSY}; the stored value follows', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { status: 'FREE', availableFrom: FUTURE } })
    vi.mocked(api.put).mockResolvedValue({ data: { status: 'BUSY' } })
    renderSection()
    await userEvent.click(await screen.findByTestId('senior-availability-status-busy'))
    expect(screen.queryByTestId('senior-availability-from')).toBeNull()
    await userEvent.click(screen.getByTestId('senior-availability-save'))
    await waitFor(() =>
      expect(screen.getByTestId('senior-availability-current')).toHaveTextContent('Зайнято'),
    )
    expect(vi.mocked(api.put)).toHaveBeenCalledWith(`/users/${USER}/availability`, {
      status: 'BUSY',
    })
    // «Скасувати» puts the day back with one write.
    await waitFor(() => expect(feedback()[0]?.kind).toBe('undo'))
    const free = { status: 'FREE', availableFrom: FUTURE }
    vi.mocked(api.get).mockImplementation(async (url) => ({
      data: url === `/users/${USER}/availability` ? { status: 'BUSY' } : null,
    }))
    vi.mocked(api.put).mockResolvedValue({ data: free })
    const run = feedback()[0]?.action?.run
    await act(async () => run?.())
    expect(vi.mocked(api.put)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(api.put)).toHaveBeenLastCalledWith(`/users/${USER}/availability`, free)
    await waitFor(() =>
      expect(screen.getByTestId('senior-availability-current')).toHaveTextContent('Вільно з'),
    )
    // The first load and the look before the undo: nothing else is read.
    expect(vi.mocked(api.get)).toHaveBeenCalledTimes(2)
  })

  it('a day that was saved anew since: the undo sends nothing, says so and shows it', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { status: 'FREE', availableFrom: FUTURE } })
    vi.mocked(api.put).mockResolvedValue({ data: { status: 'BUSY' } })
    const { client } = renderSection()
    client.setQueryData(['another list'], [])
    await userEvent.click(await screen.findByTestId('senior-availability-status-busy'))
    await userEvent.click(screen.getByTestId('senior-availability-save'))
    await waitFor(() => expect(feedback()[0]?.kind).toBe('undo'))
    vi.mocked(api.get).mockResolvedValue({ data: { status: 'FREE', availableFrom: '2099-12-24' } })
    const run = feedback()[0]?.action?.run
    await act(async () => run?.())
    expect(vi.mocked(toast.error)).toHaveBeenCalledExactlyOnceWith(
      'Нічого не змінено: відтоді тут уже зберегли інше значення',
    )
    expect(vi.mocked(api.put)).toHaveBeenCalledTimes(1)
    await waitFor(() =>
      expect(screen.getByTestId('senior-availability-current')).toHaveTextContent('24 груд.'),
    )
    expect(client.getQueryState(['another list'])?.isInvalidated).toBe(false)
  })

  it('a save of one senior keeps the undo of another', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { status: 'FREE', availableFrom: FUTURE } })
    vi.mocked(api.put).mockResolvedValue({ data: { status: 'BUSY' } })
    renderSection(i18n, [USER, 'other'])
    for (const nth of [0, 1]) {
      const busy = await screen.findAllByTestId('senior-availability-status-busy')
      await userEvent.click(busy[nth]!)
      await userEvent.click(screen.getAllByTestId('senior-availability-save')[nth]!)
      await waitFor(() => expect(feedback()).toHaveLength(nth + 1))
    }
  })

  it('the next save of a senior takes his older undo away', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { status: 'FREE', availableFrom: FUTURE } })
    vi.mocked(api.put).mockResolvedValue({ data: { status: 'BUSY' } })
    renderSection()
    await userEvent.click(await screen.findByTestId('senior-availability-status-busy'))
    const kinds = () => feedback().map(({ kind }) => kind)
    await userEvent.click(screen.getByTestId('senior-availability-save'))
    await waitFor(() => expect(kinds()).toEqual(['undo']))
    await userEvent.click(screen.getByTestId('senior-availability-save'))
    await waitFor(() => expect(kinds()).toEqual(['snackbar']))
  })

  it('the first value has nothing to go back to', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: null })
    vi.mocked(api.put).mockResolvedValue({ data: { status: 'BUSY' } })
    renderSection()
    await userEvent.click(await screen.findByTestId('senior-availability-status-busy'))
    await userEvent.click(screen.getByTestId('senior-availability-save'))
    await waitFor(() => expect(feedback().map(({ kind }) => kind)).toEqual(['snackbar']))
  })

  it('a refused save keeps the stored value and toasts an error', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { status: 'BUSY' } })
    vi.mocked(api.put).mockRejectedValue(
      Object.assign(new Error('refused'), { response: { status: 403, data: {} } }),
    )
    renderSection()
    await userEvent.click(await screen.findByTestId('senior-availability-save'))
    await waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
        'Не вдалося зберегти доступність. Спробуйте ще раз.',
      ),
    )
    expect(screen.getByTestId('senior-availability-current')).toHaveTextContent('Зайнято')
  })

  // CR-L-2 (PR #1857): a lost answer was called a failure, and the next save could race it.
  it('a save without an answer: nobody knows, the value is asked again, and the next one waits', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { status: 'BUSY' } })
    vi.mocked(api.put).mockRejectedValue(new Error('Network Error'))
    const { client } = renderSection(i18n, ['lost-1'])
    const asked = vi.spyOn(client, 'invalidateQueries')
    const save = await screen.findByTestId('senior-availability-save')
    await userEvent.click(save)
    const UNKNOWN = [
      'Невідомо, чи зміни збережено',
      { description: 'Запит ще може виконуватися. Зачекайте хвилину і збережіть ще раз.' },
    ]
    await waitFor(() => expect(vi.mocked(toast.error).mock.calls).toEqual([UNKNOWN]))
    await waitFor(() => expect(vi.mocked(api.get)).toHaveBeenCalledTimes(2))
    // This senior's value alone.
    expect(asked.mock.calls).toContainEqual([{ queryKey: ['senior-availability', 'lost-1'] }])
    await userEvent.click(save)
    await waitFor(() => expect(vi.mocked(toast.error).mock.calls).toEqual([UNKNOWN, UNKNOWN]))
    expect(vi.mocked(api.put)).toHaveBeenCalledOnce()
  })

  it('a stored FREE day already past reads as free now: plain «Вільно», no stale day', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { status: 'FREE', availableFrom: '2020-01-01' } })
    renderSection()
    const current = await screen.findByTestId('senior-availability-current')
    expect(current).toHaveTextContent(/^Вільно$/)
    expect(within(current).getByText('Вільно')).toHaveAttribute('data-availability', 'FREE')
  })

  it('English: the FREE option and a past day read «Available», never the resume «Relaxed» (COPY-H-1)', async () => {
    const { messages } = (await import('@crm/shared-i18n-locales/en/messages.po')) as {
      messages: Record<string, string>
    }
    const en = setupI18n({ locale: 'en', messages: { en: messages } })
    vi.mocked(api.get).mockResolvedValue({ data: { status: 'FREE', availableFrom: '2020-01-01' } })
    renderSection(en)
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument()
    expect(await screen.findByTestId('senior-availability-current')).toHaveTextContent(
      /^Available$/,
    )
    expect(screen.getByTestId('senior-availability-status-free')).toHaveTextContent('Available')
    expect(screen.getByTestId('senior-availability-status-busy')).toHaveTextContent('Busy')
    expect(screen.queryByText('Relaxed')).toBeNull()
  })

  it('while the read is pending: a loading line, then the value, never an alert', async () => {
    let resolve: (v: { data: unknown }) => void = () => undefined
    vi.mocked(api.get).mockReturnValue(new Promise((r) => (resolve = r)))
    renderSection()
    expect(await screen.findByRole('status', { name: 'Завантаження' })).toBeInTheDocument()
    expect(screen.queryByTestId('senior-availability-save')).toBeNull()
    resolve({ data: { status: 'BUSY' } })
    expect(await screen.findByTestId('senior-availability-current')).toHaveTextContent('Зайнято')
    expect(screen.queryByRole('status', { name: 'Завантаження' })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    ['whoever may set it', true, 5],
    ['a reader', false, 1],
  ])('while it loads the room is kept for %s', (_, canEdit, blocks) => {
    vi.mocked(api.get).mockReturnValue(new Promise(() => {}))
    renderSection(i18n, [USER], canEdit)
    const loading = screen.getByTestId('senior-availability-loading')
    // eslint-disable-next-line testing-library/no-node-access -- the grey blocks have no role or test id
    expect(loading.querySelectorAll('.animate-pulse')).toHaveLength(blocks)
  })

  it('a failed refresh keeps the value and its form, with no alert', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { status: 'BUSY' } })
    const { client } = renderSection()
    await screen.findByTestId('senior-availability-save')
    vi.mocked(api.get).mockRejectedValue(new Error('500'))
    await act(async () => {
      await client.invalidateQueries()
      // The query tells its readers in a later task.
      await new Promise((done) => setTimeout(done, 20))
    })
    expect(client.getQueryCache().getAll()[0]?.state.status).toBe('error')
    expect(screen.getByTestId('senior-availability-current')).toHaveTextContent('Зайнято')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('in English the loading line says that it loads, not that it uploads', async () => {
    const { messages } = (await import('@crm/shared-i18n-locales/en/messages.po')) as {
      messages: Record<string, string>
    }
    vi.mocked(api.get).mockReturnValue(new Promise(() => {}))
    renderSection(setupI18n({ locale: 'en', messages: { en: messages } }))
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument()
  })

  it('each senior keeps their own value: two sections on one page do not share a cache entry', async () => {
    const OTHER = '5a110014-0000-4000-bb00-0000000000a3'
    vi.mocked(api.get).mockImplementation((url: string) =>
      Promise.resolve({
        data: url.includes(OTHER) ? { status: 'BUSY' } : { status: 'FREE', availableFrom: FUTURE },
      }),
    )
    renderSection(i18n, [USER, OTHER])
    await waitFor(() =>
      expect(screen.getAllByTestId('senior-availability-current')).toHaveLength(2),
    )
    const [first, second] = screen.getAllByTestId('senior-availability-current')
    expect(first).toHaveTextContent(/^Вільно з 1 лист\.$/)
    expect(second).toHaveTextContent(/^Зайнято$/)
  })

  it('the toggle is a named radio group; choosing «Вільно» from BUSY asks for the day', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { status: 'BUSY' } })
    renderSection()
    expect(await screen.findByRole('radiogroup', { name: 'Доступність' })).toBeInTheDocument()
    expect(screen.queryByTestId('senior-availability-from')).toBeNull()
    await userEvent.click(screen.getByTestId('senior-availability-status-free'))
    expect(screen.getByTestId('senior-availability-status-free')).toHaveAttribute(
      'aria-checked',
      'true',
    )
    expect(screen.getByTestId('senior-availability-from')).toBeInTheDocument()
    expect(screen.getByTestId('senior-availability-save')).toBeDisabled()
  })

  it('submitting FREE without a day (e.g. Enter in the form) sends nothing', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: null })
    renderSection()
    fireEvent.submit(await screen.findByTestId('senior-availability-save'))
    await new Promise((r) => setTimeout(r, 0))
    expect(vi.mocked(api.put)).not.toHaveBeenCalled()
  })

  it('a failed read shows an alert, not a form, and asks again on request (DS-M-7)', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('500'))
    renderSection()
    expect(await screen.findByRole('alert')).toHaveTextContent('Не вдалося завантажити дані')
    expect(screen.queryByTestId('senior-availability-save')).toBeNull()
    vi.mocked(api.get).mockResolvedValue({ data: { status: 'BUSY' } })
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByTestId('senior-availability-current')).toHaveTextContent('Зайнято')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
