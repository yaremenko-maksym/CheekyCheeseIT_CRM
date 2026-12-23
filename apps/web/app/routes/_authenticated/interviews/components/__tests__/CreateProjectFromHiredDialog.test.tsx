/**
 * PR #1526 (ACCOUNTANT removal) — `CreateProjectFromHiredDialog` team pickers.
 * The accountant picker is gone; the dialog staffs a project with HR and
 * JUNIOR only. A picker disappears once nobody is left to add, and every
 * picked HR and junior is attached to the hired project.
 *
 * QA-M-40: the dialog opens BEFORE the move. Save hands its values to `onHire`
 * (one move to HIRED that creates the project); the dialog never posts `/projects`.
 *
 * Mocked at the boundaries only (axios, `onHire`); react-query is real.
 */
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { HiredProjectDto, InterviewDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const USERS = [
  {
    id: 'hr-1',
    role: 'HR',
    displayName: 'Olena HR',
    email: 'h@x.io',
    avatarUrl: null,
    avatarDocumentId: null,
  },
  {
    id: 'jun-1',
    role: 'JUNIOR',
    displayName: 'Ivan Junior',
    email: 'j@x.io',
    avatarUrl: null,
    avatarDocumentId: null,
  },
  {
    id: 'adm-1',
    role: 'ADMIN',
    displayName: 'Admin',
    email: 'a@x.io',
    avatarUrl: null,
    avatarDocumentId: null,
  },
]

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn(() => Promise.resolve({ data: USERS })),
    post: vi.fn(() => Promise.resolve({ data: {} })),
  },
}))

import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { CreateProjectFromHiredDialog } from '../CreateProjectFromHiredDialog'

type OnHire = (project: HiredProjectDto) => Promise<InterviewDto | null>

const hiredWith = (createdProjectId: string | null) =>
  vi.fn<OnHire>(() => Promise.resolve({ createdProjectId } as InterviewDto))

function renderDialog(onClose = vi.fn(), onHire = hiredWith('project-1')) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const invalidate = vi.spyOn(qc, 'invalidateQueries')
  render(
    <QueryClientProvider client={qc}>
      <CreateProjectFromHiredDialog
        open
        onClose={onClose}
        seniorName="Senior One"
        companyName="Acme"
        onHire={onHire}
      />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return { onClose, onHire, invalidate }
}

function pickerOf(name: string): HTMLElement {
  const select = screen
    .getAllByRole('combobox')
    .find((c) => within(c).queryByRole('option', { name }) !== null)
  if (!select) throw new Error(`no picker offers ${name}`)
  return select
}

const submit = () => {
  fireEvent.change(screen.getByPlaceholderText('5000'), { target: { value: '4200' } })
  fireEvent.click(screen.getByRole('button', { name: 'Створити проєкт' }))
}

const projectPosts = () => vi.mocked(api.post).mock.calls.filter(([url]) => url === '/projects')

describe('CreateProjectFromHiredDialog — team pickers', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    vi.mocked(api.post).mockClear()
    vi.mocked(toast.error).mockClear()
  })

  it('offers HR and JUNIOR only, and drops a picker once nobody is left to add', async () => {
    renderDialog()
    await screen.findByRole('option', { name: 'Olena HR' })
    expect(screen.queryByRole('option', { name: 'Admin' })).not.toBeInTheDocument()
    const addSlots = () => screen.getAllByRole('option', { name: '— додати —' })
    expect(addSlots()).toHaveLength(2)

    fireEvent.change(pickerOf('Olena HR'), { target: { value: 'hr-1' } })

    await waitFor(() => expect(addSlots()).toHaveLength(1))
    expect(screen.getByText('Olena HR')).toBeInTheDocument()
  })

  it('attaches every picked HR and junior to the project the hire created', async () => {
    const { invalidate } = renderDialog()
    await screen.findByRole('option', { name: 'Olena HR' })
    fireEvent.change(pickerOf('Olena HR'), { target: { value: 'hr-1' } })
    fireEvent.change(pickerOf('Ivan Junior'), { target: { value: 'jun-1' } })

    submit()

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/projects/project-1/members', { userId: 'jun-1' }),
    )
    expect(api.post).toHaveBeenCalledWith('/projects/project-1/members', { userId: 'hr-1' })
    // the projects list shows the new project and its team
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['projects'] }))
  })

  it('hires once with the typed rate, as a number, and never posts /projects itself', async () => {
    const { onHire, onClose } = renderDialog()
    await screen.findByRole('option', { name: 'Olena HR' })

    submit()

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(onHire).toHaveBeenCalledTimes(1)
    expect(onHire).toHaveBeenCalledWith(expect.objectContaining({ rate: 4200 }))
    expect(projectPosts()).toHaveLength(0)
  })

  it('while the hire is in flight Save is disabled and says so, then comes back', async () => {
    let answer: (hired: InterviewDto | null) => void = () => undefined
    const onHire = vi.fn<OnHire>(
      () =>
        new Promise((resolve) => {
          answer = resolve
        }),
    )
    const onClose = vi.fn()
    renderDialog(onClose, onHire)
    await screen.findByRole('option', { name: 'Olena HR' })

    submit()

    const busy = await screen.findByRole('button', { name: 'Створення…' })
    expect(busy).toBeDisabled()
    // CR-L-3: the answer must have a dialog to land in, so nothing closes it meanwhile.
    expect(screen.getByRole('button', { name: 'Скасувати' })).toBeDisabled()
    expect(screen.getByTestId('dialog-close')).toBeDisabled()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()

    answer(null)
    const idle = await screen.findByRole('button', { name: 'Створити проєкт' })
    expect(idle).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Скасувати' })).toBeEnabled()
    expect(screen.getByTestId('dialog-close')).toBeEnabled()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

// CR-L-4: the hire is done before the members are in; a second Save in that window would send a
// second hire move (409). Pending lasts until the members are added and the dialog closes.
describe('CreateProjectFromHiredDialog — one hire per Save', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    vi.mocked(api.post).mockClear()
    vi.mocked(toast.error).mockClear()
  })

  // Found by role, not by its label, so a Save that came back enabled is still pressed.
  const saveButton = () => screen.getByRole('button', { name: /Створити проєкт|Створення…/ })
  const memberPosts = () =>
    vi.mocked(api.post).mock.calls.filter(([url]) => url === '/projects/project-1/members')

  it('a second Save while members are being added sends nothing', async () => {
    const onClose = vi.fn()
    const onHire = hiredWith('project-1')
    renderDialog(onClose, onHire)
    await screen.findByRole('option', { name: 'Olena HR' })
    fireEvent.change(pickerOf('Olena HR'), { target: { value: 'hr-1' } })
    let releaseMember: () => void = () => undefined
    vi.mocked(api.post).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseMember = () => resolve({ data: {} })
        }),
    )

    submit()
    await waitFor(() => expect(memberPosts()).toHaveLength(1))
    fireEvent.click(saveButton())

    await waitFor(() => expect(saveButton()).toBeDisabled())
    expect(saveButton()).toHaveTextContent('Створення…')
    expect(onHire).toHaveBeenCalledTimes(1)
    expect(memberPosts()).toHaveLength(1)
    expect(onClose).not.toHaveBeenCalled()

    releaseMember()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(onHire).toHaveBeenCalledTimes(1)
    expect(memberPosts()).toHaveLength(1)
  })

  it('a double click on Save hires once', async () => {
    const onClose = vi.fn()
    const onHire = hiredWith('project-1')
    renderDialog(onClose, onHire)
    await screen.findByRole('option', { name: 'Olena HR' })

    fireEvent.change(screen.getByPlaceholderText('5000'), { target: { value: '4200' } })
    // Both clicks land before the pending render can disable the button.
    fireEvent.click(saveButton())
    fireEvent.click(saveButton())

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(onHire).toHaveBeenCalledTimes(1)
  })

  it('a Save answered null re-enables the form for a retry', async () => {
    const onClose = vi.fn()
    const onHire = vi
      .fn<OnHire>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ createdProjectId: 'project-1' } as InterviewDto)
    renderDialog(onClose, onHire)
    await screen.findByRole('option', { name: 'Olena HR' })

    submit()
    await waitFor(() => expect(onHire).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(saveButton()).toBeEnabled())
    expect(saveButton()).toHaveTextContent('Створити проєкт')
    expect(screen.getByRole('button', { name: 'Скасувати' })).toBeEnabled()
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(saveButton())
    await waitFor(() => expect(onHire).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })
})

// QA-M-20 / QA-M-21 (PR #1724): the same logo field as the create dialog.
describe('CreateProjectFromHiredDialog — logo and refusals', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    vi.mocked(api.post).mockClear()
    vi.mocked(toast.error).mockClear()
  })

  it('a logo URL typed and then left for the file mode is not saved', async () => {
    const { onHire } = renderDialog()
    expect(screen.getByRole('group', { name: 'Логотип компанії' })).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('image-upload-field-mode-url'))
    const input = screen.getByTestId('image-upload-field-url-input')
    fireEvent.change(input, { target: { value: 'https://b.test/ghost.png' } })
    fireEvent.blur(input)
    expect(screen.getByTestId('image-upload-field-reset')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('image-upload-field-mode-file'))
    submit()
    await waitFor(() =>
      expect(onHire).toHaveBeenCalledWith(
        expect.objectContaining({ logoExternalUrl: null, logoDocumentId: null }),
      ),
    )
  })

  // QA-M-40: a failed move moved nothing; the parent toasts, and Save stays the same call.
  it('a refused hire stays open, adds nobody, and Save tries the same hire again', async () => {
    const onHire = vi.fn<OnHire>(() => Promise.resolve(null))
    const { onClose } = renderDialog(vi.fn(), onHire)
    await screen.findByRole('option', { name: 'Olena HR' })
    fireEvent.change(pickerOf('Olena HR'), { target: { value: 'hr-1' } })
    submit()
    await waitFor(() => expect(onHire).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Створити проєкт' })).toBeEnabled(),
    )
    expect(api.post).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Створити проєкт' }))
    await waitFor(() => expect(onHire).toHaveBeenCalledTimes(2))
    expect(onHire.mock.calls[1]?.[0]).toEqual(onHire.mock.calls[0]?.[0])
  })

  it('a hire that answers no project says so, closes and adds nobody', async () => {
    const { onClose } = renderDialog(vi.fn(), hiredWith(null))
    await screen.findByRole('option', { name: 'Olena HR' })
    fireEvent.change(pickerOf('Olena HR'), { target: { value: 'hr-1' } })
    submit()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(toast.error).toHaveBeenCalledWith(
      'Співбесіду переміщено в «Найнято», але проєкт не створено. Створіть його на сторінці «Проєкти».',
    )
    expect(api.post).not.toHaveBeenCalled()
  })

  it('a member the seed already seated is not reported as a failure', async () => {
    const { onClose } = renderDialog()
    await screen.findByRole('option', { name: 'Olena HR' })
    fireEvent.change(pickerOf('Olena HR'), { target: { value: 'hr-1' } })
    vi.mocked(api.post).mockRejectedValueOnce({
      response: {
        status: 400,
        data: {
          statusCode: 400,
          code: 'ALREADY_ACTIVE_PROJECT_MEMBER',
          message: 'Already a member',
        },
      },
    })
    submit()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(toast.error).not.toHaveBeenCalled()
  })

  // QA-L-32: for a 500 only the general text of the server error was shown.
  it.each([
    ['without a body', {}],
    ['with the status 500', { message: 'Помилка на нашій стороні.', response: { status: 500 } }],
    [
      'with a known code',
      { response: { status: 403, data: { code: 'PROJECT_MEMBER_ROLE_RESTRICTED' } } },
    ],
  ])('a member refused %s is named, the others are added, one hire', async (_, refusal) => {
    const { onClose, onHire } = renderDialog()
    await screen.findByRole('option', { name: 'Olena HR' })
    fireEvent.change(pickerOf('Olena HR'), { target: { value: 'hr-1' } })
    fireEvent.change(pickerOf('Ivan Junior'), { target: { value: 'jun-1' } })
    vi.mocked(api.post).mockRejectedValueOnce(refusal)
    submit()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith(
      'Проєкт створено, але не вдалося додати до складу: Olena HR. Спробуйте ще раз на сторінці проєкту.',
    )
    expect(onHire).toHaveBeenCalledTimes(1)
    expect(api.post).toHaveBeenCalledWith('/projects/project-1/members', { userId: 'jun-1' })
  })
})

describe('CreateProjectFromHiredDialog — fields', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    vi.mocked(api.post).mockClear()
  })

  it('starts without a rate and sends trimmed names and the chosen currency', async () => {
    const { onHire } = renderDialog()
    const rate = screen.getByLabelText('Ставка')
    expect(rate).toHaveValue('')
    fireEvent.change(rate, { target: { value: '4200' } })
    fireEvent.change(screen.getByLabelText('Назва проєкту'), { target: { value: ' Proj ' } })
    fireEvent.change(screen.getByLabelText('Компанія'), { target: { value: ' Acme 2 ' } })
    expect(screen.getByLabelText('Валюта')).toHaveTextContent('USDT')
    expect(screen.getByText('1 USDT = 1 USD')).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Валюта'))
    fireEvent.click(within(screen.getByRole('listbox')).getByText('EUR'))
    expect(screen.getByLabelText('Валюта')).toHaveTextContent('EUR')
    expect(screen.queryByText('1 USDT = 1 USD')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Створити проєкт' }))
    await waitFor(() =>
      expect(onHire).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Proj', companyName: 'Acme 2', currency: 'EUR' }),
      ),
    )
  })

  it.each(['Назва проєкту', 'Компанія'])('marks an empty "%s", caption and field', (label) => {
    renderDialog()
    const input = screen.getByLabelText(label)
    const caption = screen.getByText(label)
    expect(caption).not.toHaveClass('text-destructive')
    expect(input).not.toHaveClass('border-destructive')
    fireEvent.change(input, { target: { value: ' ' } })
    fireEvent.blur(input)
    expect(caption).toHaveClass('text-destructive')
    expect(input).toHaveClass('border-destructive')
  })

  it('a caption without a picker points at nothing', async () => {
    renderDialog()
    await screen.findByRole('option', { name: 'Olena HR' })
    const caption = screen.getByText('Джуніор')
    expect(caption).toHaveAttribute('for', pickerOf('Ivan Junior').id)
    fireEvent.change(pickerOf('Ivan Junior'), { target: { value: 'jun-1' } })
    await waitFor(() => expect(caption).not.toHaveAttribute('for'))
    expect(caption).toBeInTheDocument()
  })
})
