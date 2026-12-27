/**
 * CR-865-L-12 / LOW: a failed link used to render the raw `error.message` next to localized copy.
 *
 * COPY-M-1 (copy review 5632646634) corrected the fix twice over. `getApiErrorMessage` falls back
 * to a localized string only when the error has NO `message` key at all, so a ZodError from the
 * client-side `.parse` still rendered its raw message — and `new Error('')` produced an empty
 * string, so the alert did not render and the dialog failed SILENTLY. It now uses
 * `getUserFacingErrorMessage`, which always returns user-facing text. (Note: axios errors were
 * already localized before this PR — `axios.ts` sets `error.message = getUserFacingErrorMessage`
 * on every rejection — so the raw-English-axios framing never applied to them.)
 *
 * The mutation hook is mocked because the subject here is the dialog's error wiring, not the
 * network layer: the test drives the real `onError` callback the component passes to `mutate`.
 */
import type { ComponentProps } from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ZodError } from 'zod'
import { describe, expect, it, onTestFinished, vi, beforeEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { LinkRecordingDialog } from '../LinkRecordingDialog'

const INTERVIEW = {
  id: '33333333-3333-4333-8333-333333333333',
  companyName: 'Acme Ltd',
  stage: 'TECH_INTERVIEW',
}

const OTHER_INTERVIEW = {
  id: '44444444-4444-4444-8444-444444444444',
  companyName: 'Beta Inc',
  stage: 'TECH_INTERVIEW',
}

const mutate = vi.fn()
let isPending = false

const device = vi.hoisted(() => ({ value: 'desktop' as 'mobile' | 'tablet' | 'desktop' }))
vi.mock('@/hooks/use-device-class', () => ({ useDeviceClass: () => device.value }))

vi.mock('@/lib/meeting-recorder-api', () => ({
  useLinkInterviewRecording: () => ({ mutate, isPending }),
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn() } }))

vi.mock('../../use-board-seniors', () => ({
  useBoardSeniors: () => ({
    data: [
      { id: 'senior-1', displayName: 'Senior One' },
      { id: 'senior-2', displayName: 'Senior Two' },
      { id: 'a&b', displayName: 'Senior Three' },
    ],
    isLoading: false,
  }),
}))

/** The options of the last `useQuery` call: its data is mocked, its request is not. */
const query = vi.hoisted(() => ({ last: undefined as { queryFn: () => unknown } | undefined }))
vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  return {
    ...actual,
    useQuery: (options: { queryFn: () => unknown }) => {
      query.last = options
      return { data: [INTERVIEW, OTHER_INTERVIEW], isLoading: false }
    },
  }
})

function renderDialog() {
  return render(
    <LinkRecordingDialog
      open
      onOpenChange={() => {}}
      recordingId="7e000000-0000-4000-a000-000000000002"
      recordingTitle="Vision check recording"
    />,
    { wrapper: I18nTestProvider },
  )
}

/** Drives the real `onError` the component handed to `mutate`, inside act so state flushes. */
async function failWith(error: unknown): Promise<void> {
  const options = mutate.mock.calls[0]?.[1] as { onError: (e: unknown) => void } | undefined
  if (!options) throw new Error('submit did not call mutate')
  await act(async () => {
    options.onError(error)
  })
}

describe('LinkRecordingDialog — a failed link shows localized copy, never a raw axios message', () => {
  beforeEach(() => {
    mutate.mockClear()
  })

  async function submitAfterSelecting(): Promise<void> {
    const user = userEvent.setup()
    renderDialog()
    // The interview list is gated behind choosing a senior.
    await user.selectOptions(screen.getByLabelText(/Сеньйор|Senior/i), 'senior-1')
    await user.click(await screen.findByText('Acme Ltd'))
    await user.click(screen.getByRole('button', { name: /Прив’язати|Link/i }))
    await waitFor(() => expect(mutate).toHaveBeenCalled())
  }

  it('always renders something user-facing, even for an error with an empty message', async () => {
    await loadCatalog('uk')
    await submitAfterSelecting()

    // The silent-failure case: an empty message used to render an empty alert — i.e. nothing.
    await failWith(new Error(''))

    expect(await screen.findByText('Сталася помилка. Спробуйте ще раз.')).toBeInTheDocument()
  })

  it('shows no raw message for a client-side validation error (ZodError)', async () => {
    await loadCatalog('uk')
    await submitAfterSelecting()

    const zodError = new ZodError([
      {
        code: 'invalid_type',
        expected: 'string',
        path: ['companyName'],
        message: 'Expected string, received null',
      },
    ] as never)
    await failWith(zodError)

    expect(screen.queryByText(/Expected string, received null/)).not.toBeInTheDocument()
    expect(await screen.findByText('Сталася помилка. Спробуйте ще раз.')).toBeInTheDocument()
  })

  it('keeps the link-specific title alongside the reason', async () => {
    await loadCatalog('uk')
    await submitAfterSelecting()

    await failWith({
      isAxiosError: true,
      message: 'Не вдалося виконати запит. Спробуйте ще раз.',
      response: { status: 500, data: '' },
    })

    // COPY-M-2: a status-level reason never mentions linking, so the existing msgid becomes the
    // alert TITLE and the reason is the description — both visible, no new msgid.
    // Larger and bolder than the reason under it, which is `text-sm`.
    expect(await screen.findByText('Не вдалося прив’язати запис')).toHaveClass(
      'text-base',
      'font-semibold',
    )
    // The reason for a 5xx is the status-level line — which, on its own, never mentions linking.
    expect(
      screen.getByText(
        'Помилка на нашій стороні. Ми вже знаємо про проблему — спробуйте трохи пізніше.',
      ),
    ).toBeInTheDocument()
  })

  it('translates an API error envelope by code instead of printing error.message', async () => {
    await loadCatalog('uk')
    await submitAfterSelecting()

    await failWith({
      isAxiosError: true,
      message: 'Request failed with status code 403',
      response: {
        status: 403,
        // The exact envelope `apiError()` emits — `statusCode` included, which
        // `apiErrorEnvelopeSchema` requires before the code is translated.
        data: {
          statusCode: 403,
          code: 'MEETING_RECORDER_RECORDING_ACCESS_DENIED',
          message: 'English fallback',
        },
      },
    })

    expect(await screen.findByText('Немає доступу до цього запису зустрічі')).toBeInTheDocument()
    expect(screen.queryByText(/Request failed with status code/)).not.toBeInTheDocument()
    expect(screen.queryByText('English fallback')).not.toBeInTheDocument()
  })

  it('falls back to localized copy when the error carries no message at all', async () => {
    await loadCatalog('uk')
    await submitAfterSelecting()

    await failWith({})

    expect(await screen.findByText('Не вдалося прив’язати запис')).toBeInTheDocument()
  })

  /**
   * An axios failure with no envelope: by the time a component sees it, `axios.ts`'s response
   * interceptor has already replaced `.message` with `getUserFacingErrorMessage`'s localized
   * text, so that is what must be rendered — never the raw "Request failed with status code N"
   * axios generated.
   */
  it('renders the already-localized axios message for an envelope-less failure', async () => {
    await loadCatalog('uk')
    await submitAfterSelecting()

    await failWith({
      isAxiosError: true,
      message: 'Недостатньо прав для цієї дії.',
      response: { status: 403, data: '' },
    })

    expect(await screen.findByText('Недостатньо прав для цієї дії.')).toBeInTheDocument()
    expect(screen.queryByText(/Request failed with status code/)).not.toBeInTheDocument()
  })
})

describe('LinkRecordingDialog — choosing and linking', () => {
  type Props = ComponentProps<typeof LinkRecordingDialog>
  const RECORDING_ID = '7e000000-0000-4000-a000-000000000002'

  const dialog = (props: Partial<Props> = {}) => (
    <LinkRecordingDialog
      open
      onOpenChange={() => {}}
      recordingId={RECORDING_ID}
      recordingTitle="Vision check recording"
      {...props}
    />
  )
  const senior = () => screen.getByLabelText('Сеньйор')
  const search = () => screen.getByLabelText('Пошук співбесіди')
  const submit = () => screen.getByRole('button', { name: 'Прив’язати' })

  beforeEach(async () => {
    vi.clearAllMocks()
    isPending = false
    device.value = 'desktop'
    await loadCatalog('uk')
  })

  // Interviews §6: «Прив’язати» opens the dialog as a sheet / panel.
  it.each([
    ['mobile', 'bottom'],
    ['tablet', 'right'],
    ['desktop', 'right'],
  ] as const)('on %s it opens from the %s side, named by its title', (deviceClass, side) => {
    device.value = deviceClass
    render(dialog(), { wrapper: I18nTestProvider })
    const sheet = screen.getByRole('dialog', { name: 'Прив’язати запис до співбесіди' })
    expect(sheet).toHaveAttribute('data-side', side)
    expect(within(sheet).getByTestId('cancel-button')).toBeInTheDocument()
  })

  it('opens with the focus on its content, not on the close button', async () => {
    render(dialog(), { wrapper: I18nTestProvider })
    await waitFor(() => expect(screen.getByTestId('link-recording-content')).toHaveFocus())
  })

  it('keeps its content out of the Tab order, and «Скасувати» closes it', async () => {
    // catches: the scroll container stealing the first Tab stop, or a cancel that does not close
    const onOpenChange = vi.fn()
    const user = userEvent.setup()
    render(dialog({ onOpenChange }), { wrapper: I18nTestProvider })
    expect(screen.getByTestId('link-recording-content')).toHaveAttribute('tabindex', '-1')
    await user.click(screen.getByTestId('cancel-button'))
    expect(onOpenChange.mock.calls).toEqual([[false]])
  })

  it('asks for the interviews of the chosen senior only, with the id encoded', async () => {
    // catches: a request without the senior, or an id that adds its own query parameters
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: [] })
    onTestFinished(() => get.mockRestore())
    render(dialog(), { wrapper: I18nTestProvider })
    await userEvent.setup().selectOptions(senior(), 'a&b')
    await expect(query.last?.queryFn()).resolves.toEqual([])
    expect(get.mock.calls).toEqual([['/interviews?seniorId=a%26b']])
  })

  it('offers the search only after a senior, and the button only after an interview', async () => {
    const user = userEvent.setup()
    render(dialog(), { wrapper: I18nTestProvider })
    expect(senior()).toHaveValue('')
    expect(screen.queryByLabelText('Пошук співбесіди')).not.toBeInTheDocument()
    expect(submit()).toBeDisabled()

    await user.selectOptions(senior(), 'senior-1')
    expect(submit()).toBeDisabled()
    await user.type(search(), 'beta')
    expect(search()).toHaveValue('beta')
    expect(screen.queryByRole('radio', { name: /Acme Ltd/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: /Beta Inc/ }))
    expect(submit()).toBeEnabled()
  })

  it('another senior clears the search and the chosen interview', async () => {
    const user = userEvent.setup()
    render(dialog(), { wrapper: I18nTestProvider })
    await user.selectOptions(senior(), 'senior-1')
    await user.type(search(), 'beta')
    await user.click(screen.getByRole('radio', { name: /Beta Inc/ }))

    await user.selectOptions(senior(), 'senior-2')
    expect(search()).toHaveValue('')
    expect(screen.getByRole('radio', { name: /Beta Inc/ })).not.toBeChecked()
    expect(submit()).toBeDisabled()
  })

  it('a closed dialog opens again without the earlier choice', async () => {
    const user = userEvent.setup()
    const { rerender } = render(dialog(), { wrapper: I18nTestProvider })
    await user.selectOptions(senior(), 'senior-1')
    await user.click(screen.getByRole('radio', { name: /Acme Ltd/ }))

    rerender(dialog({ open: false }))
    rerender(dialog())
    expect(senior()).toHaveValue('')
    expect(submit()).toBeDisabled()
  })

  it('says that it is linking and cannot be sent twice', async () => {
    const user = userEvent.setup()
    const { rerender } = render(dialog(), { wrapper: I18nTestProvider })
    await user.selectOptions(senior(), 'senior-1')
    await user.click(screen.getByRole('radio', { name: /Acme Ltd/ }))
    isPending = true
    rerender(dialog())
    expect(screen.getByRole('button', { name: 'Прив’язування…' })).toBeDisabled()
  })

  it('dismissed, returns the focus to its opener, also after an earlier link', async () => {
    const user = userEvent.setup()
    const page = (open: boolean) => (
      <>
        <button type="button">opener</button>
        {dialog({ open })}
      </>
    )
    const opener = () => screen.getByRole('button', { name: 'opener' })
    const { rerender } = render(page(false), { wrapper: I18nTestProvider })
    await user.click(opener())
    rerender(page(true))
    await user.selectOptions(senior(), 'senior-1')
    await user.click(screen.getByRole('radio', { name: /Acme Ltd/ }))
    await user.click(submit())
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1))
    act(() => (mutate.mock.calls[0]![1] as { onSuccess: () => void }).onSuccess())
    rerender(page(false))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    await user.click(opener())
    rerender(page(true))
    await user.selectOptions(senior(), 'senior-1')
    rerender(page(false))
    await waitFor(() => expect(opener()).toHaveFocus())
  })

  it('sends the choice, then reports, closes and leaves the focus to its parent', async () => {
    const onLinked = vi.fn()
    const onOpenChange = vi.fn()
    const user = userEvent.setup()
    const page = (shown: boolean) => (
      <>
        <button type="button">opener</button>
        {shown && dialog({ previousInterviewId: OTHER_INTERVIEW.id, onLinked, onOpenChange })}
      </>
    )
    const { rerender } = render(page(false), { wrapper: I18nTestProvider })
    await user.click(screen.getByRole('button', { name: 'opener' }))
    rerender(page(true))
    await user.selectOptions(senior(), 'senior-1')
    await user.click(screen.getByRole('radio', { name: /Acme Ltd/ }))
    await user.click(submit())

    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1))
    const [variables, options] = mutate.mock.calls[0] as [unknown, { onSuccess: () => void }]
    expect(variables).toEqual({
      recordingId: RECORDING_ID,
      interviewId: INTERVIEW.id,
      previousInterviewId: OTHER_INTERVIEW.id,
    })
    act(() => options.onSuccess())
    expect(toast.success).toHaveBeenCalledWith('Запис прив’язано')
    expect(onLinked).toHaveBeenCalledWith(INTERVIEW.id)
    expect(onOpenChange).toHaveBeenCalledWith(false)

    // The parent takes the dialog away at once; the opener must not get the focus back.
    rerender(page(false))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(screen.getByRole('button', { name: 'opener' })).not.toHaveFocus()
  })

  it('a dialog cancelled the first time gives the focus back to its opener', async () => {
    const user = userEvent.setup()
    const page = (open: boolean) => (
      <>
        <button type="button">opener</button>
        {dialog({ open, onLinked: vi.fn() })}
      </>
    )
    const { rerender } = render(page(false), { wrapper: I18nTestProvider })
    const opener = screen.getByRole('button', { name: 'opener' })
    await user.click(opener)
    rerender(page(true))
    expect(opener).not.toHaveFocus()
    rerender(page(false))
    await waitFor(() => expect(opener).toHaveFocus())
  })

  it('a cancelled dialog gives the focus back to its opener, also after an earlier link', async () => {
    const onLinked = vi.fn()
    const user = userEvent.setup()
    const page = (open: boolean) => (
      <>
        <button type="button">opener</button>
        {dialog({ open, onLinked })}
      </>
    )
    const { rerender } = render(page(false), { wrapper: I18nTestProvider })
    const opener = screen.getByRole('button', { name: 'opener' })
    await user.click(opener)
    rerender(page(true))
    await user.selectOptions(senior(), 'senior-1')
    await user.click(screen.getByRole('radio', { name: /Acme Ltd/ }))
    await user.click(submit())
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1))
    const [, options] = mutate.mock.calls[0] as [unknown, { onSuccess: () => void }]
    act(() => options.onSuccess())
    rerender(page(false))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(opener).not.toHaveFocus()

    await user.click(opener)
    rerender(page(true))
    expect(opener).not.toHaveFocus()
    rerender(page(false))
    await waitFor(() => expect(opener).toHaveFocus())
  })

  it('a link without `onLinked` still closes the dialog', async () => {
    const onOpenChange = vi.fn()
    const user = userEvent.setup()
    render(dialog({ onOpenChange }), { wrapper: I18nTestProvider })
    await user.selectOptions(senior(), 'senior-1')
    await user.click(screen.getByRole('radio', { name: /Acme Ltd/ }))
    await user.click(submit())
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1))
    const [, options] = mutate.mock.calls[0] as [unknown, { onSuccess: () => void }]
    act(() => options.onSuccess())
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
