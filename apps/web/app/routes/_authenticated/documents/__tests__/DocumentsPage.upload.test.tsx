import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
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
/** The router's blocker: what it was told, and the way out it holds. */
const router = vi.hoisted(() => ({
  disabled: undefined as boolean | undefined,
  blocker: { status: 'idle' } as { status: string; proceed?: () => void; reset?: () => void },
}))
vi.mock('@tanstack/react-router', () => ({
  useBlocker: ({ disabled }: { disabled: boolean }) => {
    router.disabled = disabled
    return router.blocker
  },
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
  router.blocker = { status: 'idle' }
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
  it('two presses before the next render send one file, in one line of the queue', async () => {
    api.post.mockImplementation(() => new Promise(() => {}))
    renderPage(DocumentsPage, 'ADMIN')
    await add()
    pick(pdf())
    await form()
    const button = submit()
    act(() => {
      button.click()
      button.click()
    })
    await waitFor(() => expect(api.post).toHaveBeenCalled())
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(jobs).toHaveLength(1)
  })

  it('holds a reload only while the form is open', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await add()
    expect(isReloadHeld()).toBe(false)
    pick(pdf())
    await form()
    expect(isReloadHeld()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Вийти' }))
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
    // The list leaves room for either panel, and takes it back.
    // eslint-disable-next-line testing-library/no-node-access -- the box of the list has no role or test id
    const box = screen.getByRole('heading', { level: 1 }).parentElement
    const ROOM = 'min-[90rem]:pr-[clamp(50%-572px,504px,50%-92px)]'
    const page = screen.getByTestId('documents-page')
    // Its left edge is where the closed panel leaves it.
    expect(box).toHaveClass(ROOM, 'min-[90rem]:pl-[calc(50%-572px)]')
    // The page keeps the cap of the other pages, and drops it where a panel stands beside the list.
    expect(page).toHaveClass('mx-auto', 'w-full', 'max-w-6xl', 'min-[90rem]:max-w-none')
    fireEvent.click(await screen.findByRole('button', { name: 'Старе.pdf' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Вийти' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Новий файл' })).toBeNull())
    const panel = await screen.findByRole('dialog', { name: 'Старе.pdf' })
    expect(box).toHaveClass(ROOM)
    const row = screen.getByRole('row', { name: /Старе\.pdf/ })
    expect(row).toHaveClass('bg-accent')
    fireEvent.click(within(panel).getByRole('button', { name: 'Закрити' }))
    await waitFor(() => expect(box).not.toHaveClass(ROOM))
    expect(page).toHaveClass('mx-auto', 'w-full', 'max-w-6xl')
    expect(page).not.toHaveClass('min-[90rem]:max-w-none')
    expect(row).not.toHaveClass('bg-accent')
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
    expect(screen.getByTestId('upload-owner')).toHaveTextContent(/^Ірина Тест$/)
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

  describe('the target is fixed when the file is picked', () => {
    beforeEach(() => {
      screenState.wide = true
      api.post.mockResolvedValue({ data: {} })
    })

    it('a filter changed beside the open form changes neither the category nor the owner', async () => {
      renderPage(DocumentsPage, 'ADMIN', { category: 'SCAN' })
      await add()
      pick(pdf())
      await form()
      await choose('documents-category-filter', 'Договори')
      expect(screen.getByRole('radio', { name: 'Скан' })).toBeChecked()
      fireEvent.click(submit())
      expect(await sent()).toMatchObject({ category: 'SCAN', ownerId: 'viewer' })
    })

    it('a filter with no add button leaves the form and its reload hold as they are', async () => {
      renderPage(DocumentsPage, 'ADMIN')
      await add()
      pick(pdf())
      await form()
      await choose('documents-category-filter', 'Чеки')
      expect(screen.queryByRole('button', { name: 'Додати файл' })).toBeNull()
      expect(await form()).toHaveTextContent('Резюме, Ірина Тест.pdf')
      expect(isReloadHeld()).toBe(true)
      pick(pdf('Інший.pdf'))
      expect(await form()).toHaveTextContent('Інший.pdf')
      fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Вийти' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(isReloadHeld()).toBe(false)
    })

    it('a choice of the person outlives a filter change', async () => {
      renderPage(DocumentsPage, 'ADMIN')
      await add()
      pick(pdf())
      await form()
      fireEvent.click(screen.getByRole('radio', { name: 'Скан' }))
      await choose('upload-owner', 'Ірина Тест (iryna@example.com)')
      await choose('documents-category-filter', 'Договори')
      fireEvent.click(submit())
      expect(await sent()).toMatchObject({ category: 'SCAN', ownerId: 'u1' })
    })

    it('the next file takes the filter of its own moment', async () => {
      renderPage(DocumentsPage, 'ADMIN')
      await add()
      pick(pdf())
      await form()
      fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Вийти' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      await choose('documents-category-filter', 'Скани')
      pick(pdf())
      await form()
      expect(screen.getByRole('radio', { name: 'Скан' })).toBeChecked()
    })

    it('of two people with one name the closed field shows the email too', async () => {
      server.get['/users'] = () => [
        ...PEOPLE,
        { id: 'u2', displayName: 'Ірина Тест', email: 'iryna.two@example.com' },
      ]
      renderPage(DocumentsPage, 'ADMIN')
      await add()
      pick(pdf())
      const owner = await screen.findByTestId('upload-owner')
      expect(owner).toHaveTextContent(/^Олексій Коваленко$/)
      for (const email of ['iryna@example.com', 'iryna.two@example.com']) {
        await choose('upload-owner', `Ірина Тест (${email})`)
        expect(owner).toHaveTextContent(`Ірина Тест (${email})`)
      }
    })

    it('a MANAGER keeps the person of the moment when the list of people changes', async () => {
      const person = (id: string, displayName: string) => ({
        id,
        displayName,
        email: `${id}@example.com`,
      })
      let writable = [person('mine', 'Ігор Сидоренко')]
      server.get['/users'] = (config) => (config?.params?.['writable'] ? writable : PEOPLE)
      const { client } = renderPage(DocumentsPage, 'MANAGER')
      await add()
      pick(pdf())
      await form()
      writable = [person('new', 'Нова Людина'), ...writable]
      await act(() => client.refetchQueries({ queryKey: ['users', { writable: true }] }))
      // The address is for the choice only: in the closed field it would cut the name.
      expect(screen.getByTestId('upload-owner')).toHaveTextContent(/^Ігор Сидоренко$/)
      fireEvent.click(submit())
      expect(await sent()).toMatchObject({ ownerId: 'mine' })
    })

    it('people who load after the file was picked can still be chosen', async () => {
      let answer: (people: unknown) => void = () => {}
      server.get['/users'] = () => new Promise((resolve) => (answer = resolve))
      renderPage(DocumentsPage, 'ADMIN')
      await add()
      pick(pdf())
      await form()
      expect(screen.queryByTestId('upload-owner')).toBeNull()
      answer(PEOPLE)
      await screen.findByTestId('upload-owner')
      await choose('upload-owner', 'Ірина Тест (iryna@example.com)')
      fireEvent.click(submit())
      expect(await sent()).toMatchObject({ ownerId: 'u1' })
    })
  })

  it('ignores a file picked under a filter that adds nothing', async () => {
    renderPage(DocumentsPage, 'ADMIN', { category: 'RECEIPT' })
    await screen.findByTestId('documents-empty-receipts')
    pick(pdf())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(isReloadHeld()).toBe(false)
  })

  it.each([
    [
      'an unsupported file',
      () => new File(['x'], 'a.docx', { type: 'application/msword' }),
      'Цей формат не підтримується. Оберіть PDF, JPG, PNG, WebP або HEIC',
    ],
    [
      'a too large file',
      () => {
        const big = pdf('big.pdf')
        Object.defineProperty(big, 'size', { value: DOCUMENT_MAX_BYTES + 1 })
        return big
      },
      /^Файл завеликий \(10,0.МБ\)\. Оберіть файл до 10,0.МБ$/,
    ],
  ])('replacing with %s leaves nothing to send and says why in the form', async (_n, bad, why) => {
    api.post.mockResolvedValue({ data: {} })
    renderPage(DocumentsPage, 'JUNIOR')
    await add()
    pick(pdf())
    const dialog = await form()
    fireEvent.click(screen.getByRole('radio', { name: 'Скан' }))
    pick(bad())
    expect(within(dialog).getByRole('alert')).toHaveTextContent(why)
    expect(toast.error).not.toHaveBeenCalled()
    expect(dialog).not.toHaveTextContent('Резюме, Ірина Тест.pdf')
    expect(submit()).toBeDisabled()
    fireEvent.click(submit())
    expect(jobs).toEqual([])

    const click = vi.spyOn(screen.getByTestId('upload-file-input'), 'click')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Обрати файл' }))
    expect(click).toHaveBeenCalledTimes(1)
    pick(pdf('Добрий.pdf'))
    expect(within(dialog).queryByRole('alert')).toBeNull()
    expect(dialog).toHaveTextContent('Добрий.pdf')
    expect(screen.getByRole('radio', { name: 'Скан' })).toBeChecked()
    fireEvent.click(submit())
    expect(await sent()).toMatchObject({ category: 'SCAN' })
  })

  it('forgets the fields after it was cancelled', async () => {
    renderPage(DocumentsPage, 'JUNIOR')
    await add()
    pick(pdf())
    await form()
    fireEvent.click(screen.getByRole('radio', { name: 'Скан' }))
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Вийти' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.post).not.toHaveBeenCalled()
    pick(pdf())
    await form()
    expect(screen.getByRole('radio', { name: 'Резюме' })).toBeChecked()
  })
})

describe('a form with a file or a choice of the person asks before it goes', () => {
  const question = () => screen.findByRole('alertdialog', { name: 'Вийти без збереження?' })
  const noQuestion = () => expect(screen.queryByRole('alertdialog')).toBeNull()
  const answer = (name: 'Вийти' | 'Залишитися') =>
    fireEvent.click(screen.getByRole('button', { name }))
  const openForm = async (role: 'ADMIN' | 'SENIOR' = 'ADMIN', category?: 'CONTRACT') => {
    const page = renderPage(DocumentsPage, role, category ? { category } : {})
    await add()
    pick(pdf())
    await form()
    return page
  }
  /** The form without a file: the replacement could not be sent. */
  const loseFile = async () => {
    pick(new File(['x'], 'x.txt', { type: 'text/plain' }))
    await screen.findByRole('button', { name: 'Обрати файл' })
  }
  const touch = () => fireEvent.click(screen.getByRole('radio', { name: 'Скан' }))
  const press = (name: string) => () => fireEvent.click(screen.getByRole('button', { name }))
  const WAYS = [
    ['the cross', press('Закрити')],
    ['«Скасувати»', press('Скасувати')],
    ['Escape', () => fireEvent.keyDown(document.body, { key: 'Escape' })],
  ] as const

  beforeEach(() => {
    screenState.wide = true
  })

  it.each(WAYS)('%s: stays with its fields, or goes', async (_name, leave) => {
    // No page is waiting here: an answer must not fail on the router.
    const failed = vi.fn()
    window.addEventListener('error', failed)
    onTestFinished(() => window.removeEventListener('error', failed))
    await openForm()
    touch()
    leave()
    expect(await question()).toHaveTextContent('Незбережені зміни буде втрачено.')
    answer('Залишитися')
    await waitFor(noQuestion)
    await form()
    expect(screen.getByRole('radio', { name: 'Скан' })).toBeChecked()
    leave()
    await question()
    answer('Вийти')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    noQuestion()
    expect(api.post).not.toHaveBeenCalled()
    expect(failed).not.toHaveBeenCalled()
  })

  it.each(WAYS)('%s: a chosen file alone is enough', async (_name, leave) => {
    await openForm()
    leave()
    await question()
    answer('Залишитися')
    await waitFor(noQuestion)
    expect(await form()).toHaveTextContent('Резюме, Ірина Тест.pdf')
  })

  it.each(['mobile', 'tablet'] as const)('the sheet on %s asks too', async (device) => {
    screenState.device = device
    screenState.wide = false
    await openForm()
    for (const leave of [WAYS[1][1], WAYS[2][1]]) {
      leave()
      await question()
      answer('Залишитися')
      await waitFor(noQuestion)
      await form()
    }
    press('Скасувати')()
    await question()
    answer('Вийти')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it.each(WAYS)('%s: with no file and no choice the form goes at once', async (_name, leave) => {
    await openForm()
    await loseFile()
    leave()
    noQuestion()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('with no file and no choice a row opens at once', async () => {
    await openForm()
    await loseFile()
    fireEvent.click(screen.getByRole('button', { name: 'Старе.pdf' }))
    expect(await screen.findByRole('dialog', { name: 'Старе.pdf' })).toBeInTheDocument()
    noQuestion()
  })

  it('a row opened with the keyboard waits for the answer, and keeps the focus', async () => {
    const { seen } = await openForm()
    const row = screen.getByRole('button', { name: 'Старе.pdf' })
    row.focus()
    await userEvent.keyboard('{Enter}')
    await question()
    expect(seen.search.openDocId).toBeUndefined()
    answer('Залишитися')
    await waitFor(noQuestion)
    await form()
    expect(screen.queryByRole('dialog', { name: 'Старе.pdf' })).toBeNull()
    await waitFor(() => expect(row).toHaveFocus())
    fireEvent.click(row)
    await question()
    answer('Вийти')
    expect(await screen.findByRole('dialog', { name: 'Старе.pdf' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Новий файл' })).toBeNull()
    noQuestion()
  })

  it('a link to a document waits too, and staying drops the link', async () => {
    const { seen, client } = await openForm()
    touch()
    act(() => seen.go({ openDocId: 'a' }))
    await question()
    answer('Залишитися')
    await waitFor(() => expect(seen.search.openDocId).toBeUndefined())
    server.get['/documents'] = () => [doc('a', 'RESUME', 'Старе.pdf'), doc('b', 'SCAN', 'Нове.pdf')]
    await act(() => client.invalidateQueries({ queryKey: ['documents'] }))
    await screen.findByRole('button', { name: 'Нове.pdf' })
    noQuestion()
    await form()
    act(() => seen.go({ openDocId: 'a' }))
    await question()
    answer('Вийти')
    expect(await screen.findByRole('dialog', { name: 'Старе.pdf' })).toBeInTheDocument()
    expect(seen.search.openDocId).toBe('a')
  })

  it('staying changes no address when no link was followed', async () => {
    const { seen } = await openForm()
    touch()
    press('Скасувати')()
    await question()
    const { changes } = seen
    answer('Залишитися')
    await waitFor(noQuestion)
    expect(seen.changes).toBe(changes)
  })

  it('sends without a question', async () => {
    api.post.mockResolvedValue({ data: {} })
    await openForm()
    touch()
    fireEvent.click(submit())
    await sent()
    noQuestion()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(router.disabled).toBe(true)
  })

  it('another page waits for the answer', async () => {
    const proceed = vi.fn()
    const reset = vi.fn()
    await openForm()
    await loseFile()
    expect(router.disabled).toBe(true)
    router.blocker = { status: 'blocked', proceed, reset }
    touch()
    expect(router.disabled).toBe(false)
    await question()
    answer('Залишитися')
    expect(reset).toHaveBeenCalledTimes(1)
    expect(proceed).not.toHaveBeenCalled()
    answer('Вийти')
    expect(proceed).toHaveBeenCalledTimes(1)
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('counts a category, an owner and the project of a contract, and no choice that was taken back', async () => {
    await openForm()
    expect(router.disabled).toBe(false)
    await loseFile()
    expect(router.disabled).toBe(true)
    touch()
    expect(router.disabled).toBe(false)
    fireEvent.click(screen.getByRole('radio', { name: 'Резюме' }))
    expect(router.disabled).toBe(true)
    await choose('upload-owner', 'Ірина Тест (iryna@example.com)')
    expect(router.disabled).toBe(false)
  })

  it('counts a project only while the file is a contract', async () => {
    await openForm('SENIOR', 'CONTRACT')
    await loseFile()
    expect(router.disabled).toBe(true)
    await screen.findByTestId('upload-project')
    await waitFor(() => expect(requests('/projects')).toHaveLength(1))
    await choose('upload-project', 'Без домену')
    expect(router.disabled).toBe(false)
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
