/**
 * PR #1526 (ACCOUNTANT removal) — `CreateProjectFromHiredDialog` team pickers.
 * The accountant picker is gone; the dialog staffs a project with HR and
 * JUNIOR only. A picker disappears once nobody is left to add, and every
 * picked HR and junior is attached to the new project after it is created.
 *
 * Mocked at the boundaries only (axios); react-query is real.
 */
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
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
    post: vi.fn((url: string) =>
      Promise.resolve({ data: url === '/projects' ? { id: 'project-1' } : {} }),
    ),
  },
}))

import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { CreateProjectFromHiredDialog } from '../CreateProjectFromHiredDialog'

function renderDialog(onClose = vi.fn()) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <CreateProjectFromHiredDialog
        open
        onClose={onClose}
        seniorId="sen-1"
        seniorName="Senior One"
        companyName="Acme"
      />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

function pickerOf(name: string): HTMLElement {
  const select = screen
    .getAllByRole('combobox')
    .find((c) => within(c).queryByRole('option', { name }) !== null)
  if (!select) throw new Error(`no picker offers ${name}`)
  return select
}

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

  it('attaches every picked HR and junior to the created project', async () => {
    renderDialog()
    await screen.findByRole('option', { name: 'Olena HR' })
    fireEvent.change(pickerOf('Olena HR'), { target: { value: 'hr-1' } })
    fireEvent.change(pickerOf('Ivan Junior'), { target: { value: 'jun-1' } })
    fireEvent.change(screen.getByPlaceholderText('5000'), { target: { value: '4200' } })

    fireEvent.click(screen.getByRole('button', { name: 'Створити проєкт' }))

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/projects/project-1/members', { userId: 'jun-1' }),
    )
    expect(api.post).toHaveBeenCalledWith('/projects/project-1/members', { userId: 'hr-1' })
  })

  it('creates the project with the typed rate, as a number', async () => {
    renderDialog()
    await screen.findByRole('option', { name: 'Olena HR' })
    fireEvent.change(screen.getByPlaceholderText('5000'), { target: { value: '4200' } })

    fireEvent.click(screen.getByRole('button', { name: 'Створити проєкт' }))

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/projects', expect.objectContaining({ rate: 4200 })),
    )
  })
})

// QA-M-20 / QA-M-21 (PR #1724): the same logo field and the same POST as the create dialog.
describe('CreateProjectFromHiredDialog — logo and refusals', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    vi.mocked(api.post).mockClear()
    vi.mocked(toast.error).mockClear()
  })

  const submit = () => {
    fireEvent.change(screen.getByPlaceholderText('5000'), { target: { value: '4200' } })
    fireEvent.click(screen.getByRole('button', { name: 'Створити проєкт' }))
  }

  it('a logo URL typed and then left for the file mode is not saved', async () => {
    renderDialog()
    expect(screen.getByRole('group', { name: 'Логотип компанії' })).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('image-upload-field-mode-url'))
    const input = screen.getByTestId('image-upload-field-url-input')
    fireEvent.change(input, { target: { value: 'https://b.test/ghost.png' } })
    fireEvent.blur(input)
    expect(screen.getByTestId('image-upload-field-reset')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('image-upload-field-mode-file'))
    submit()
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(
        '/projects',
        expect.objectContaining({ logoExternalUrl: null, logoDocumentId: null }),
      ),
    )
  })

  it('a refused create says so, stays open and adds nobody', async () => {
    vi.mocked(api.post).mockRejectedValueOnce({})
    const onClose = vi.fn()
    renderDialog(onClose)
    await screen.findByRole('option', { name: 'Olena HR' })
    fireEvent.change(pickerOf('Olena HR'), { target: { value: 'hr-1' } })
    submit()
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося зберегти — спробуйте ще раз'),
    )
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  })

  // QA-L-32: for a 500 only the general text of the server error was shown.
  it.each([
    ['without a body', {}],
    ['with the status 500', { message: 'Помилка на нашій стороні.', response: { status: 500 } }],
    [
      'with a known code',
      { response: { status: 403, data: { code: 'PROJECT_MEMBER_ROLE_RESTRICTED' } } },
    ],
  ])(
    'a member refused %s is named, the others are added, the project is created once',
    async (_, refusal) => {
      const onClose = vi.fn()
      renderDialog(onClose)
      await screen.findByRole('option', { name: 'Olena HR' })
      fireEvent.change(pickerOf('Olena HR'), { target: { value: 'hr-1' } })
      fireEvent.change(pickerOf('Ivan Junior'), { target: { value: 'jun-1' } })
      vi.mocked(api.post)
        .mockResolvedValueOnce({ data: { id: 'project-1' } })
        .mockRejectedValueOnce(refusal)
      submit()
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
      expect(toast.error).toHaveBeenCalledTimes(1)
      expect(toast.error).toHaveBeenCalledWith(
        'Проєкт створено, але не вдалося додати до складу: Olena HR. Спробуйте ще раз на сторінці проєкту.',
      )
      expect(vi.mocked(api.post).mock.calls.filter(([url]) => url === '/projects')).toHaveLength(1)
      expect(api.post).toHaveBeenCalledWith('/projects/project-1/members', { userId: 'jun-1' })
    },
  )
})

describe('CreateProjectFromHiredDialog — fields', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    vi.mocked(api.post).mockClear()
  })

  it('starts without a rate and sends trimmed names and the chosen currency', async () => {
    renderDialog()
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
      expect(api.post).toHaveBeenCalledWith(
        '/projects',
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
