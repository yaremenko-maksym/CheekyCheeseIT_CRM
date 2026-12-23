import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOCUMENT_MAX_BYTES, DOCUMENT_MIME_WHITELIST } from '@crm/shared'
import { dismissUpload, useUploads, type UploadJob } from '@/lib/upload-queue'
import { isReloadHeld } from '@/lib/reload-guard'
import { loadCatalog } from '@/test/i18n'
import { api, doc, renderPage, requests, screenState, server } from './page-harness'

vi.mock('@/lib/axios', async () => ({ api: (await import('./page-harness')).api }))
vi.mock('@/hooks/use-device-class', async () => {
  const { screenState: state } = await import('./page-harness')
  return {
    useDeviceClass: () => state.device,
    useMediaQuery: (q: string) => q === '(min-width: 90rem)' && state.wide,
  }
})
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: React.ReactNode }) => <a href="/">{children}</a>,
}))
vi.mock('@/components/invoices/invoice-detail-dialog', () => ({ InvoiceDetailDialog: () => null }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

import { DocumentsPage as Page } from '../DocumentsPage'

let jobs: UploadJob[] = []
function DocumentsPage(props: Parameters<typeof Page>[0]) {
  const uploads = useUploads()
  useEffect(() => {
    jobs = uploads
  }, [uploads])
  return <Page {...props} />
}

const pdf = (name = 'Резюме, Ірина Тест.pdf') =>
  new File(['%PDF-1.4'], name, { type: 'application/pdf' })
const PEOPLE = [
  { id: 'viewer', displayName: 'Олексій Коваленко', email: 'viewer@example.com' },
  { id: 'u1', displayName: 'Ірина Тест', email: 'iryna@example.com' },
]

beforeEach(async () => {
  await loadCatalog('uk')
  screenState.device = 'desktop'
  screenState.wide = false
  api.get.mockClear()
  api.post.mockReset()
  toast.success.mockClear()
  toast.error.mockClear()
  server.get = {
    '/documents': () => [doc('a', 'RESUME', 'Старе.pdf')],
    '/users': () => PEOPLE,
    '/projects': () => [
      { id: 'p1', companyName: 'Платформа курсів', domain: 'courses.example' },
      { id: 'p2', companyName: 'Без домену', domain: null },
    ],
  }
})
afterEach(() => {
  act(() => jobs.forEach((job) => dismissUpload(job.id)))
  vi.restoreAllMocks()
})

const add = () => screen.findByRole('button', { name: 'Додати файл' })
const pick = (file: File) =>
  fireEvent.change(screen.getByTestId('upload-file-input'), { target: { files: [file] } })
const form = () => screen.findByRole('dialog', { name: 'Новий файл' })
const submit = () => screen.getByTestId('upload-submit')

async function choose(testId: string, option: string) {
  const user = userEvent.setup({ pointerEventsCheck: 0 })
  await user.click(screen.getByTestId(testId))
  await user.click(await screen.findByRole('option', { name: option }))
}

const sent = async () => {
  await waitFor(() => expect(api.post).toHaveBeenCalled())
  const [path, body] = api.post.mock.calls.at(-1)!
  return { path, ...Object.fromEntries((body as FormData).entries()) }
}

describe.each(['mobile', 'tablet', 'desktop'] as const)('upload on %s', (device) => {
  beforeEach(() => {
    screenState.device = device
  })

  it('goes from the system picker to a short form and then to the queue', async () => {
    let finish = () => {}
    api.post.mockImplementation(
      () => new Promise((resolve) => (finish = () => resolve({ data: { id: 'new' } }))),
    )
    renderPage(DocumentsPage, 'ADMIN')
    const input = screen.getByTestId('upload-file-input')
    const click = vi.spyOn(input, 'click').mockImplementation(() => {})
    fireEvent.click(await add())
    expect(click).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()

    pick(pdf())
    const dialog = await form()
    expect(dialog).toHaveTextContent('Резюме, Ірина Тест.pdf')
    // The main button comes first on a phone and last beside «Скасувати» elsewhere.
    expect(
      within(dialog)
        .getAllByRole('button')
        .map((el) => el.textContent)
        .filter((text) => text === 'Додати' || text === 'Скасувати'),
    ).toEqual(device === 'mobile' ? ['Додати', 'Скасувати'] : ['Скасувати', 'Додати'])
    expect(within(dialog).getByText('Категорія')).toBeInTheDocument()
    expect(within(dialog).getByRole('radiogroup', { name: 'Категорія' })).toBeInTheDocument()
    expect(within(dialog).getByRole('radio', { name: 'Резюме' })).toBeChecked()
    fireEvent.click(submit())
    // The form goes at once; the queue carries the job.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(jobs).toMatchObject([{ label: 'Резюме, Ірина Тест.pdf', state: 'uploading' }])
    expect(await sent()).toMatchObject({
      path: '/documents',
      category: 'RESUME',
      ownerId: 'viewer',
    })
    expect(await sent()).not.toHaveProperty('projectId')
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(requests('/documents')).toHaveLength(1)

    await act(async () => finish())
    await waitFor(() => expect(requests('/documents')).toHaveLength(2))
    expect(jobs).toEqual([])
    expect(toast.success).toHaveBeenCalledWith('Документ завантажено')
  })
})

describe('upload', () => {
  it('holds a reload only while the form is open', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await add()
    expect(isReloadHeld()).toBe(false)
    pick(pdf())
    await form()
    expect(isReloadHeld()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await waitFor(() => expect(isReloadHeld()).toBe(false))
  })

  it('leaves the address alone when no preview is open', async () => {
    const { seen } = renderPage(DocumentsPage, 'ADMIN')
    await add()
    pick(pdf())
    await form()
    expect(seen.changes).toBe(0)
  })

  it('empties the picker after each choice, so the same file can be picked again', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await add()
    const input = screen.getByTestId('upload-file-input')
    const values: string[] = []
    Object.defineProperty(input, 'value', {
      configurable: true,
      get: () => '',
      set: (value: string) => void values.push(value),
    })
    fireEvent.change(input, { target: { files: [] } })
    expect(values).toEqual([''])
    expect(toast.error).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
    pick(pdf())
    await form()
    expect(values).toEqual(['', ''])
  })

  it('closes beside the list when a row is opened', async () => {
    screenState.wide = true
    renderPage(DocumentsPage, 'ADMIN')
    await add()
    pick(pdf())
    await form()
    fireEvent.click(screen.getByRole('button', { name: 'Старе.pdf' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Новий файл' })).toBeNull())
    expect(await screen.findByRole('dialog', { name: 'Старе.pdf' })).toBeInTheDocument()
  })

  it('reports progress to the queue', async () => {
    let progress: (e: { loaded: number; total: number }) => void = () => {}
    api.post.mockImplementation((_url, _body, config) => {
      progress = (config as { onUploadProgress: typeof progress }).onUploadProgress
      return new Promise(() => {})
    })
    renderPage(DocumentsPage, 'JUNIOR')
    await add()
    pick(pdf())
    await form()
    fireEvent.click(submit())
    await sent()
    act(() => progress({ loaded: 62, total: 100 }))
    expect(jobs[0]?.progress).toBe(62)
  })

  it('keeps a failed job for another try with the same data', async () => {
    api.post.mockRejectedValueOnce(new Error('')).mockResolvedValueOnce({ data: { id: 'new' } })
    renderPage(DocumentsPage, 'JUNIOR')
    await add()
    pick(pdf())
    await form()
    fireEvent.click(screen.getByRole('radio', { name: 'Скан' }))
    fireEvent.click(submit())
    await waitFor(() => expect(jobs[0]?.state).toBe('error'))
    act(() => jobs[0]!.retry())
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2))
    expect(await sent()).toMatchObject({ category: 'SCAN', ownerId: 'viewer' })
    await waitFor(() => expect(jobs).toEqual([]))
  })

  it('takes only the formats the API takes, and says why it refuses a file', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await add()
    expect(screen.getByTestId('upload-file-input')).toHaveAttribute(
      'accept',
      DOCUMENT_MIME_WHITELIST.join(','),
    )
    pick(new File(['x'], 'a.docx', { type: 'application/msword' }))
    expect(toast.error).toHaveBeenLastCalledWith(
      'Цей формат не підтримується. Оберіть PDF, JPG, PNG, WebP або HEIC',
    )
    const big = pdf()
    Object.defineProperty(big, 'size', { value: DOCUMENT_MAX_BYTES + 1 })
    pick(big)
    expect(toast.error.mock.lastCall?.[0]).toMatch(
      /^Файл завеликий \(10,0.МБ\)\. Оберіть файл до 10,0.МБ$/,
    )
    expect(screen.queryByRole('dialog')).toBeNull()
    const edge = pdf()
    Object.defineProperty(edge, 'size', { value: DOCUMENT_MAX_BYTES })
    pick(edge)
    expect(await form()).toBeInTheDocument()
  })

  it('asks for a project for a contract, and reads the projects only then', async () => {
    api.post.mockResolvedValue({ data: {} })
    const { client } = renderPage(DocumentsPage, 'ADMIN')
    await add()
    pick(pdf())
    const dialog = await form()
    expect(dialog).toHaveTextContent('Резюме і скан можна додати іншій людині.')
    expect(requests('/projects')).toHaveLength(0)
    expect(submit()).toBeEnabled()
    fireEvent.click(screen.getByRole('radio', { name: 'Договір' }))
    expect(dialog).not.toHaveTextContent('Резюме і скан можна додати іншій людині.')
    expect(submit()).toBeDisabled()
    await waitFor(() => expect(requests('/projects')).toHaveLength(1))
    const projects = client.getQueryCache().find({ queryKey: ['projects', { archived: 'active' }] })
    expect(projects?.observers[0]?.options.staleTime).toBe(300_000)
    const project = within(dialog).getByLabelText('Проєкт')
    expect(project).toHaveTextContent('Оберіть проєкт')
    expect(dialog).not.toHaveTextContent('Немає доступних проєктів')
    await choose('upload-project', 'Платформа курсів (courses.example)')
    expect(project).toHaveTextContent('Платформа курсів (courses.example)')
    expect(within(dialog).getByLabelText('Власник')).toHaveTextContent('Олексій Коваленко')
    await choose('upload-owner', 'Ірина Тест (iryna@example.com)')
    fireEvent.click(submit())
    expect(await sent()).toMatchObject({ category: 'CONTRACT', projectId: 'p1', ownerId: 'u1' })
  })

  it('does not send the project of a contract with another category', async () => {
    api.post.mockResolvedValue({ data: {} })
    renderPage(DocumentsPage, 'SENIOR', { category: 'CONTRACT' })
    await add()
    pick(pdf())
    await form()
    expect(screen.getByRole('radio', { name: 'Договір' })).toBeChecked()
    await waitFor(() => expect(requests('/projects')).toHaveLength(1))
    await choose('upload-project', 'Без домену')
    fireEvent.click(screen.getByRole('radio', { name: 'Скан' }))
    fireEvent.click(submit())
    expect(await sent()).not.toHaveProperty('projectId')
  })

  it('says so when there is no project to choose', async () => {
    server.get['/projects'] = () => []
    renderPage(DocumentsPage, 'DROP', { category: 'CONTRACT' })
    await add()
    pick(pdf())
    await form()
    expect(await screen.findByText('Немає доступних проєктів')).toBeInTheDocument()
  })

  it('«Замінити» changes the file and keeps the fields', async () => {
    renderPage(DocumentsPage, 'JUNIOR')
    await add()
    pick(pdf())
    await form()
    fireEvent.click(screen.getByRole('radio', { name: 'Скан' }))
    const click = vi.spyOn(screen.getByTestId('upload-file-input'), 'click')
    fireEvent.click(screen.getByRole('button', { name: 'Замінити' }))
    expect(click).toHaveBeenCalledTimes(1)
    pick(pdf('Інший.pdf'))
    const dialog = await form()
    expect(dialog).toHaveTextContent('Інший.pdf')
    expect(dialog).not.toHaveTextContent('Резюме, Ірина Тест.pdf')
    expect(screen.getByRole('radio', { name: 'Скан' })).toBeChecked()
  })

  it('forgets the fields after it was cancelled', async () => {
    renderPage(DocumentsPage, 'JUNIOR')
    await add()
    pick(pdf())
    await form()
    fireEvent.click(screen.getByRole('radio', { name: 'Скан' }))
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.post).not.toHaveBeenCalled()
    pick(pdf())
    await form()
    expect(screen.getByRole('radio', { name: 'Резюме' })).toBeChecked()
  })
})

describe('who may add what', () => {
  it.each([
    ['ADMIN', ['Резюме', 'Скан', 'Договір'], true],
    ['SENIOR', ['Резюме', 'Скан', 'Договір'], false],
    ['HR', ['Резюме', 'Скан'], true],
    ['JUNIOR', ['Резюме', 'Скан'], false],
    ['DROP', ['Резюме', 'Скан', 'Договір'], false],
  ] as const)('%s', async (role, categories, owner) => {
    renderPage(DocumentsPage, role)
    await add()
    pick(pdf())
    await form()
    expect(screen.getAllByRole('radio').map((el) => el.textContent)).toEqual(categories)
    expect(screen.queryAllByTestId('upload-owner')).toHaveLength(owner ? 1 : 0)
  })

  it('starts with the first category when the filter names one the role cannot add', async () => {
    renderPage(DocumentsPage, 'JUNIOR', { category: 'CONTRACT' })
    await add()
    pick(pdf())
    await form()
    expect(screen.getByRole('radio', { name: 'Резюме' })).toBeChecked()
  })

  it('a MANAGER adds only for the people exclusively theirs, starting with the first', async () => {
    api.post.mockResolvedValue({ data: {} })
    server.get['/users'] = (config) =>
      config?.params?.['writable']
        ? [{ id: 'mine', displayName: 'Ігор Сидоренко', email: 'ihor@example.com' }]
        : PEOPLE
    const { client } = renderPage(DocumentsPage, 'MANAGER')
    await add()
    const writable = client.getQueryCache().find({ queryKey: ['users', { writable: true }] })
    expect(writable?.observers[0]?.options.staleTime).toBe(300_000)
    pick(pdf())
    await form()
    expect(screen.getByTestId('upload-owner')).toHaveTextContent('Ігор Сидоренко')
    fireEvent.click(submit())
    expect(await sent()).toMatchObject({ ownerId: 'mine' })
  })

  it('a MANAGER with nobody of their own has no button', async () => {
    server.get['/users'] = (config) => (config?.params?.['writable'] ? [] : PEOPLE)
    renderPage(DocumentsPage, 'MANAGER')
    await screen.findByTestId('document-row')
    await waitFor(() => expect(requests('/users')).toHaveLength(2))
    expect(screen.queryByRole('button', { name: 'Додати файл' })).toBeNull()
  })

  it.each(['RECEIPT', 'INVOICE', 'AVATAR', 'LOGO'] as const)(
    'nobody adds a file under the %s filter',
    async (category) => {
      server.get['/documents'] = () => [doc('x', category, 'x.pdf')]
      renderPage(DocumentsPage, 'ADMIN', { category })
      await screen.findByTestId('document-row')
      expect(screen.queryByRole('button', { name: 'Додати файл' })).toBeNull()
    },
  )
})
