/**
 * PR #1724, QA round 8: what the edit, the create and the hired dialog share. All three have the
 * same logo, rate and name fields, so every case runs in each of them, with the real fields and a
 * real form. Only the transport and the file upload are mocked.
 */
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { InterviewDto, ProjectDetailDto } from '@crm/shared'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { send, upload } = vi.hoisted(() => ({ send: vi.fn(), upload: vi.fn() }))

vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'viewer-1', role: 'ADMIN' } }) }))
// The router's guard is tested in `use-leave-guard.test.tsx`; here nobody leaves.
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-router')>()),
  useBlocker: () => ({ status: 'idle' }),
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn().mockResolvedValue({ data: [] }), post: send, patch: send },
}))
vi.mock('@/hooks/use-documents', () => ({
  useUploadDocument: () => ({ mutateAsync: upload, isPending: false }),
}))
vi.mock('@/components/documents/document-image', () => ({
  DocumentImage: ({ docId }: { docId: string }) => <img alt={docId} src="mock" />,
}))

import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { CreateProjectFromHiredDialog } from '../../interviews/components/CreateProjectFromHiredDialog'
import { ProjectCreateDialog } from '../components/ProjectCreateDialog'
import { clearWrites } from '../project-writes'
import { ProjectEditDialog } from '../ProjectEditDialog'
import { useCreateProjectForm } from '../use-create-project-form'

const LINK = 'https://logo.test/a.png'
const SENIOR_ID = '11111111-1111-4111-8111-111111111111'

const project = (over: Record<string, unknown> = {}) =>
  ({
    id: 'proj-1',
    name: 'Alpha',
    companyName: 'Acme',
    domain: 'FinTech',
    logoDocumentId: null,
    logoExternalUrl: null,
    rate: 40,
    currency: 'EUR',
    seniorSharePercentOverride: null,
    dropSharePercentOverride: null,
    seniorSharePercentDefault: 26,
    dropSharePercentDefault: null,
    dropId: null,
    pendingSeniorShare: null,
    techStack: null,
    teamSize: null,
    benefits: null,
    paymentType: 'FOP',
    salaryReview: null,
    corpTech: null,
    notesGeneral: null,
    ...over,
  }) as unknown as ProjectDetailDto

function CreateHarness() {
  const [open, setOpen] = useState(true)
  const form = useCreateProjectForm({
    canEditPaymentType: true,
    canEditSeniorShare: true,
    setShowCreate: setOpen,
  })
  return (
    <ProjectCreateDialog
      showCreate={open}
      form={form}
      canEditPaymentType
      canEditSeniorShare
      seniorUsers={[{ id: SENIOR_ID, displayName: 'Sen One' }]}
      dropUsers={[]}
    />
  )
}

const editTree = (over: Record<string, unknown> = {}, open = true) => (
  <QueryClientProvider client={qc}>
    <ProjectEditDialog
      project={project(over)}
      projectId="proj-1"
      viewerRole="ADMIN"
      canOpenEdit
      canEditOverride
      open={open}
      onClose={onClose}
    />
  </QueryClientProvider>
)

let qc: QueryClient
const onClose = vi.fn()

const user = userEvent.setup()
const nameBox = () => screen.getByPlaceholderText('AI Platform v2')
const companyBox = () => screen.getByPlaceholderText('TechCorp AI')
const rateBox = () => screen.getByTestId('amount-currency-amount-input')
const urlMode = () => user.click(screen.getByTestId('image-upload-field-mode-url'))
const urlBox = () => screen.getByTestId('image-upload-field-url-input')
const body = (call = 0) => send.mock.calls[call]![1] as Record<string, unknown>

const DIALOGS = [
  {
    dialog: 'edit',
    button: 'Зберегти',
    open: async () => {
      render(editTree(), { wrapper: I18nTestProvider })
    },
  },
  {
    dialog: 'create',
    button: 'Створити',
    open: async () => {
      render(
        <QueryClientProvider client={qc}>
          <CreateHarness />
        </QueryClientProvider>,
        { wrapper: I18nTestProvider },
      )
      await user.type(nameBox(), 'Alpha')
      await user.type(companyBox(), 'Acme')
      await user.selectOptions(screen.getByLabelText('Сеньйор'), SENIOR_ID)
      await user.type(rateBox(), '40')
    },
  },
  {
    dialog: 'hired',
    button: 'Створити проєкт',
    open: async () => {
      render(
        <QueryClientProvider client={qc}>
          <CreateProjectFromHiredDialog
            open
            onClose={onClose}
            seniorName="Sen One"
            companyName="Acme"
            domain={null}
            canAddMembers
            // QA-M-40: the hire carries the values; a refused move answers null, as the board does.
            onHire={(project) =>
              send('/interviews/int-1/move', project).then(
                () => ({ createdProjectId: 'proj-1' }) as InterviewDto,
                () => null,
              )
            }
          />
        </QueryClientProvider>,
        { wrapper: I18nTestProvider },
      )
      await user.clear(nameBox())
      await user.type(nameBox(), 'Alpha')
      await user.type(rateBox(), '40')
    },
  },
]

beforeEach(async () => {
  clearWrites()
  await loadCatalog('uk')
  vi.clearAllMocks()
  send.mockReset()
  send.mockResolvedValue({ data: { id: 'proj-1' } })
  // The edit form reads the project again before it asks about new money.
  vi.mocked(api.get).mockImplementation((url) =>
    Promise.resolve({ data: url.startsWith('/projects/') ? project() : [] }),
  )
  upload.mockResolvedValue({ id: 'doc-1' })
  qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
})
afterEach(cleanup)

describe.each(DIALOGS)('$dialog dialog', ({ dialog, button, open }) => {
  const submit = () => user.click(screen.getByRole('button', { name: button }))
  /** A new rate of an existing project is asked about before it is sent. */
  const agree = async () => {
    if (dialog === 'edit') await user.click(await screen.findByTestId('project-money-confirm-act'))
  }
  const sent = (count = 1) => waitFor(() => expect(send).toHaveBeenCalledTimes(count))

  // B-M-21: `Number('45.')` dropped the point while the user typed, so 455 was stored.
  // CR-M-4, QA-L-30: `1,000` was stored as 1 and `-5` as 5, both without a message.
  const REFUSED = '45.5|45,5|45.|1,000|1.000|1 000|-5|0|2147483648|99999999999'.split('|')
  it.each(REFUSED.flatMap((text) => [['typed', text] as const, ['pasted', text] as const]))(
    'a rate %s as "%s" is refused with a message and stays as entered',
    async (how, text) => {
      await open()
      await user.clear(rateBox())
      await (how === 'typed' ? user.type(rateBox(), text) : user.paste(text))
      expect(rateBox()).toHaveValue(text)
      await submit()
      const message = await screen.findByText('Введіть ціле число від 1 до 2 147 483 647')
      expect(message).toHaveAttribute(
        'data-testid',
        `${dialog === 'hired' ? 'hired-create' : dialog}-project-rate-error`,
      )
      expect(rateBox()).toHaveValue(text)
      expect(send).not.toHaveBeenCalled()
      await waitFor(() => expect(rateBox()).toHaveFocus())
    },
  )

  it.each(['typed', 'pasted'])('a rate %s as "1000" is sent as 1000', async (how) => {
    await open()
    await user.clear(rateBox())
    await (how === 'typed' ? user.type(rateBox(), '1000') : user.paste('1000'))
    await submit()
    await agree()
    await sent()
    expect(body().rate).toBe(1000)
  })

  it('a wrong name does not keep the first save from checking the rate', async () => {
    await open()
    await user.clear(nameBox())
    await user.tab()
    await waitFor(() => expect(nameBox()).toHaveAttribute('aria-invalid', 'true'))
    await user.clear(rateBox())
    await submit()
    expect(await screen.findByText('Введіть ціле число від 1 до 2 147 483 647')).toBeInTheDocument()
    expect(send).not.toHaveBeenCalled()
  })

  it.runIf(dialog !== 'edit')('an empty start date is marked, caption and field', async () => {
    await open()
    const date = screen.getByLabelText('Дата початку')
    const caption = screen.getByText('Дата початку')
    expect(caption).not.toHaveClass('text-destructive')
    expect(date).not.toHaveClass('border-destructive')
    expect(caption.className + date.className).not.toMatch(/true|false|undefined/)
    await user.clear(date)
    await submit()
    expect(await screen.findByText('Виберіть дату')).toBeInTheDocument()
    expect(caption).toHaveClass('text-destructive')
    expect(date).toHaveClass('border-destructive')
  })

  // B-L-20: the edit dialog closed as if an emptied rate had been saved.
  it('every field caption names its control', async () => {
    await open()
    expect(screen.getByLabelText('Назва проєкту')).toBe(nameBox())
    expect(screen.getByLabelText('Компанія')).toBe(companyBox())
    expect(screen.getByLabelText('Домен')).toBeInstanceOf(HTMLSelectElement)
  })

  it('an emptied rate is refused, and a whole number passes after it', async () => {
    await open()
    await user.clear(rateBox())
    await submit()
    expect(await screen.findByText('Введіть ціле число від 1 до 2 147 483 647')).toBeVisible()
    expect(onClose).not.toHaveBeenCalled()
    await user.type(rateBox(), '2147483647')
    await submit()
    await agree()
    await sent()
    expect(body().rate).toBe(2147483647)
  })

  // B-L-22: the raw library text in English was shown.
  it.each([
    ['name', nameBox, 'a'.repeat(256), 'Не довше 255 символів'],
    ['company name', companyBox, 'a'.repeat(256), 'Не довше 255 символів'],
    ['name', nameBox, ' ', 'Вкажіть назву'],
    ['company name', companyBox, ' ', 'Вкажіть назву'],
  ])('a wrong %s is refused in the field', async (_field, box, value, text) => {
    await open()
    await user.clear(box())
    await user.click(box())
    await user.paste(value)
    await submit()
    expect(await screen.findByText(text)).toBeVisible()
    expect(box()).toBeInvalid()
    expect(box()).toHaveAccessibleDescription(text)
    expect(send).not.toHaveBeenCalled()
    await waitFor(() => expect(box()).toHaveFocus())
    await user.clear(box())
    await user.type(box(), 'Right')
    await submit()
    await sent()
    expect(box === nameBox ? body().name : body().companyName).toBe('Right')
  })

  it('a logo link typed and then cleared is not saved', async () => {
    await open()
    await urlMode()
    await user.type(urlBox(), LINK)
    await user.tab()
    await user.click(screen.getByTestId('image-upload-field-reset'))
    expect(urlBox()).toHaveValue('')
    await user.type(nameBox(), ' 2')
    await submit()
    await sent()
    expect(body().name).toBe('Alpha 2')
    expect(body().logoExternalUrl ?? null).toBeNull()
  })

  it('a refused logo link can be cleared, and the next save passes', async () => {
    send.mockRejectedValueOnce({ response: { status: 400, data: {} } })
    await open()
    await urlMode()
    await user.type(urlBox(), 'http://bad')
    await user.type(nameBox(), ' 2')
    await submit()
    await sent()
    expect(body().logoExternalUrl).toBe('http://bad')
    await user.click(await screen.findByTestId('image-upload-field-reset'))
    await waitFor(() => expect(screen.getByRole('button', { name: button })).toBeEnabled())
    await submit()
    await waitFor(() => expect(send.mock.calls.length).toBeGreaterThan(1))
    expect(body(1).name).toBe('Alpha 2')
    expect(body(1).logoExternalUrl ?? null).toBeNull()
  })

  it('an uploaded logo shows its picture and the remove button at once, and is saved', async () => {
    await open()
    await user.upload(
      screen.getByTestId('image-upload-field-file-input'),
      new File(['x'], 'logo.png', { type: 'image/png' }),
    )
    expect(await screen.findByAltText('doc-1')).toBeVisible()
    expect(screen.getByTestId('image-upload-field-clear')).toBeVisible()
    await submit()
    await sent()
    expect(body()).toMatchObject({ logoDocumentId: 'doc-1', logoExternalUrl: null })
  })

  if (dialog !== 'edit')
    it('an emptied start date is refused with a message', async () => {
      await open()
      const date = screen.getByLabelText('Дата початку')
      await user.clear(date)
      await submit()
      expect(await screen.findByText('Виберіть дату')).toBeVisible()
      expect(date).toBeInvalid()
      expect(date).toHaveAccessibleDescription('Виберіть дату')
      expect(send).not.toHaveBeenCalled()
    })
})

describe.each(DIALOGS.slice(0, 2))('$dialog dialog, a refused logo', ({ dialog, button, open }) => {
  const field = () => within(screen.getByTestId(`${dialog}-project-logo`))
  const submit = () => user.click(screen.getByRole('button', { name: button }))
  const choose = async (id: string) => {
    upload.mockResolvedValueOnce({ id })
    await user.upload(
      screen.getByTestId('image-upload-field-file-input'),
      new File(['x'], 'logo.png', { type: 'image/png' }),
    )
    await screen.findByRole('img', { name: id })
  }
  const refusal = (code: string) => ({
    response: { status: 400, data: { statusCode: 400, code, message: 'refused' } },
  })

  it.each([
    ['LOGO_DOCUMENT_NOT_FOUND', 'Документ логотипа не знайдено'],
    ['LOGO_DOCUMENT_DELETED', 'Документ логотипа видалено'],
    ['LOGO_DOCUMENT_WRONG_CATEGORY', 'Цей документ не логотип'],
    ['LOGO_DOCUMENT_WRONG_PROJECT', 'Цей документ належить іншому проєкту'],
  ])('%s: the reason stands at the logo until the logo changes', async (code, text) => {
    await open()
    await choose('doc-1')
    send.mockRejectedValue(refusal(code))
    await submit()
    expect(await field().findByText(text)).toBeInTheDocument()
    expect(field().getByRole('img', { name: 'doc-1' })).toBeInTheDocument()
    await user.click(field().getByTestId('image-upload-field-reset'))
    expect(field().queryByText(text)).not.toBeInTheDocument()
  })

  it('the next save takes the reason away, and another refusal leaves the logo alone', async () => {
    await open()
    await choose('doc-1')
    send.mockRejectedValueOnce(refusal('LOGO_DOCUMENT_DELETED'))
    send.mockRejectedValueOnce(refusal('PROJECT_NOT_FOUND'))
    await submit()
    await field().findByText('Документ логотипа видалено')
    await submit()
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2))
    expect(field().queryByText(/Документ логотипа|Проєкт/)).not.toBeInTheDocument()
  })

  it('a logo changed while the answer was on its way gets no reason', async () => {
    await open()
    await choose('doc-1')
    let refuse: (error: unknown) => void = () => {}
    send.mockReturnValue(new Promise((_, reject) => (refuse = reject)))
    await submit()
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    await user.click(field().getByTestId('image-upload-field-reset'))
    refuse(refusal('LOGO_DOCUMENT_DELETED'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(field().queryByText('Документ логотипа видалено')).not.toBeInTheDocument()
  })
})

describe('create dialog, a refusal and a change of the other field', () => {
  const pick = () =>
    user.upload(
      screen.getByTestId('image-upload-field-file-input'),
      new File(['x'], 'logo.png', { type: 'image/png' }),
    )
  const refuse = async (code: string) => {
    send.mockRejectedValue({
      response: { status: 400, data: { statusCode: 400, code, message: 'refused' } },
    })
    await user.click(screen.getByRole('button', { name: 'Створити' }))
  }

  it('a new logo keeps the reason at the senior', async () => {
    await DIALOGS[1]!.open()
    await refuse('SENIOR_NOT_FOUND')
    await screen.findByText('Сеньйора не знайдено')
    await pick()
    await screen.findByRole('img', { name: 'doc-1' })
    expect(screen.getByLabelText('Сеньйор')).toHaveAccessibleDescription('Сеньйора не знайдено')
  })

  it('another senior keeps the reason at the logo', async () => {
    await DIALOGS[1]!.open()
    await pick()
    await screen.findByRole('img', { name: 'doc-1' })
    await refuse('LOGO_DOCUMENT_DELETED')
    await screen.findByText('Документ логотипа видалено')
    await user.selectOptions(screen.getByLabelText('Сеньйор'), '')
    expect(screen.getByLabelText('Сеньйор')).toHaveValue('')
    expect(screen.getByText('Документ логотипа видалено')).toBeInTheDocument()
  })
})

it('edit dialog: opened again, it has no reason at the logo', async () => {
  const { rerender } = render(editTree({ logoDocumentId: 'doc-1' }), { wrapper: I18nTestProvider })
  await user.type(nameBox(), ' 2')
  send.mockRejectedValue({
    response: {
      status: 400,
      data: { statusCode: 400, code: 'LOGO_DOCUMENT_DELETED', message: 'refused' },
    },
  })
  await user.click(screen.getByRole('button', { name: 'Зберегти' }))
  await screen.findByText('Документ логотипа видалено')
  rerender(editTree({ logoDocumentId: 'doc-1' }, false))
  rerender(editTree({ logoDocumentId: 'doc-1' }))
  await screen.findByTestId('edit-project-logo')
  expect(screen.queryByText('Документ логотипа видалено')).not.toBeInTheDocument()
})

describe('create dialog — start date', () => {
  it('starts on the Kyiv day, also while it is still the day before in UTC', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-30T22:30:00Z') })
    try {
      await DIALOGS[1]!.open()
      expect(screen.getByLabelText('Дата початку')).toHaveValue('2026-07-01')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('hired dialog — members', () => {
  it('the caption of a member list names its select', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({
      data: [{ id: 'hr-1', displayName: 'Hr One', role: 'HR', avatarUrl: null }],
    })
    await DIALOGS[2]!.open()
    expect(await screen.findByLabelText('HR')).toBeInstanceOf(HTMLSelectElement)
  })
})

describe('edit dialog — saved values', () => {
  const save = () => user.click(screen.getByRole('button', { name: 'Зберегти' }))
  const pickCurrency = async (currency: string) => {
    await user.click(screen.getByRole('combobox', { name: 'Валюта' }))
    await user.click(await screen.findByRole('option', { name: currency }))
  }

  it('a saved logo link cleared and typed again is kept', async () => {
    render(editTree({ logoExternalUrl: LINK }), { wrapper: I18nTestProvider })
    await user.click(screen.getByTestId('image-upload-field-reset'))
    expect(urlBox()).toHaveValue('')
    await user.type(urlBox(), LINK)
    await user.tab()
    expect(urlBox()).toHaveValue(LINK)
    await user.type(nameBox(), ' 2')
    await save()
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(body()).toStrictEqual({ name: 'Alpha 2' })
  })

  it('a saved logo link cleared and replaced by another one is saved', async () => {
    render(editTree({ logoExternalUrl: LINK }), { wrapper: I18nTestProvider })
    await user.click(screen.getByTestId('image-upload-field-reset'))
    await user.type(urlBox(), 'https://logo.test/b.png')
    await save()
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(body()).toStrictEqual({
      logoDocumentId: null,
      logoExternalUrl: 'https://logo.test/b.png',
    })
  })

  // A project made from a hired interview has the rate 0.
  it('an untouched rate of 0 does not stop a save of another field', async () => {
    render(editTree({ rate: 0 }), { wrapper: I18nTestProvider })
    expect(rateBox()).toHaveValue('0')
    await user.type(nameBox(), ' 2')
    await save()
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(body()).toStrictEqual({ name: 'Alpha 2' })
  })

  it('a rate of 0 is refused when its currency changes, until the currency is back', async () => {
    render(editTree({ rate: 0 }), { wrapper: I18nTestProvider })
    await pickCurrency('USDT')
    await save()
    expect(await screen.findByTestId('edit-project-rate-error')).toBeVisible()
    expect(send).not.toHaveBeenCalled()
    await pickCurrency('EUR')
    await save()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(send).not.toHaveBeenCalled()
  })

  it('a message of the last visit is gone when the dialog opens again', async () => {
    const { rerender } = render(editTree(), { wrapper: I18nTestProvider })
    await user.clear(nameBox())
    await user.tab()
    expect(screen.getByText('Вкажіть назву')).toBeVisible()
    act(() => rerender(editTree({}, false)))
    act(() => rerender(editTree()))
    expect(nameBox()).toHaveValue('Alpha')
    expect(screen.queryByText('Вкажіть назву')).not.toBeInTheDocument()
  })
})
