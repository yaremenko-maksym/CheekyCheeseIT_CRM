import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QUIET_MS } from '@/hooks/use-quiet-start'
import { aDialogIsOpen } from '@/hooks/use-any-dialog-open'
import { onlineManager } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SHELL_CONTENT_ID } from '@/components/shell/shell-ids'
import { documentUrlQueryKey } from '@/hooks/use-documents'
import { loadCatalog } from '@/test/i18n'
import { clearSnackbars, useVisibleFeedback } from '@/lib/undo-toast'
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
  useBlocker: () => ({ status: 'idle' }),
  Link: ({
    children,
    to,
    params,
  }: {
    children?: React.ReactNode
    to: string
    params?: Record<string, string>
  }) => <a href={`${to}?${JSON.stringify(params)}`}>{children}</a>,
}))
vi.mock('@/components/invoices/invoice-detail-dialog', () => ({ InvoiceDetailDialog: () => null }))
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}))
vi.mock('sonner', () => ({ toast }))
const reportCaughtError = vi.hoisted(() => vi.fn())
vi.mock('@/lib/telemetry/errors', async (original) => ({
  ...(await original<object>()),
  reportCaughtError,
}))

import { DocumentsPage as Page } from '../DocumentsPage'

/** The page with the live undo toasts beside it, as the shell draws them. */
function DocumentsPage(props: Parameters<typeof Page>[0]) {
  const toasts = useVisibleFeedback()
  return (
    <>
      <Page {...props} />
      {toasts.map((entry) => (
        <div key={entry.id} data-testid="undo-toast">
          {entry.message.message}
          <button type="button" onClick={entry.action?.run}>
            Undo
          </button>
        </div>
      ))}
    </>
  )
}

const CV = '11111111-1111-4111-8111-111111111111'
const SCAN = '22222222-2222-4222-8222-222222222222'
const year = new Date().getFullYear()
const url = (path: string) => () => ({ url: `https://s3.test${path}`, expiresAt: '2999-01-01' })

let blobs = 0
const openWindow = vi.fn()
/** What the API answers when it refuses; an error without `response` never got an answer. */
const refused = (message: string) =>
  Object.assign(new Error(message), { response: { status: 403 } })

beforeEach(async () => {
  await loadCatalog('uk')
  screenState.device = 'desktop'
  screenState.wide = false
  blobs = 0
  api.get.mockClear()
  api.post.mockReset().mockResolvedValue({ data: {} })
  api.delete.mockReset().mockResolvedValue({ data: undefined })
  toast.success.mockClear()
  toast.error.mockClear()
  toast.warning.mockClear()
  toast.info.mockClear()
  openWindow.mockClear()
  server.get = {
    '/documents': () => [
      doc(CV, 'RESUME', 'Резюме.pdf', { projectId: 'p1' }),
      doc(SCAN, 'SCAN', 'Паспорт.jpg', {
        mimeType: 'image/jpeg',
        ownerId: 'u1',
        uploadedBy: 'u2',
        uploadedByDisplayName: 'Віктор Кравець',
      }),
      doc('contract-viewer', 'CONTRACT', 'contract', {
        source: 'employee_contract',
        nameKind: 'CONTRACT_SIGNED',
        contractNumber: '7',
        originalName: null,
        sizeBytes: 0,
        signedByName: 'Ірина Тест',
        signedAt: '2026-11-12T10:00:00.000Z',
        statusBadge: { kind: 'contract', state: 'signed' },
      }),
    ],
    '/users': () => [{ id: 'u1', displayName: 'Марта Демо', email: 'marta@example.com' }],
    '/projects/p1': () => ({ name: 'Платформа курсів' }),
    [`/documents/${CV}/download`]: url('/cv'),
    [`/documents/${SCAN}/download`]: url('/scan-file'),
    [`/documents/${SCAN}/preview`]: url('/scan-view'),
    '/users/viewer/contract/pdf': () => new Blob(['%PDF']),
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(new Blob(['%PDF']))),
  )
  vi.stubGlobal('open', openWindow)
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test/${++blobs}`)
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
})
afterEach(() => {
  act(() => clearSnackbars())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const openRow = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }))
const panel = () => screen.findByTestId('document-detail')

async function menu(name: string, item: string) {
  const user = userEvent.setup({ pointerEventsCheck: 0 })
  await user.click(await screen.findByRole('button', { name: `Дії: ${name}` }))
  const entry = await screen.findByRole('menuitem', { name: item })
  await user.click(entry)
}

const rowOf = (el: HTMLElement, label: string) => {
  const terms = within(el).getAllByRole('term')
  return within(el).getAllByRole('definition')[terms.findIndex((t) => t.textContent === label)]
}

describe.each(['mobile', 'tablet', 'desktop'] as const)('preview on %s', (device) => {
  beforeEach(() => {
    screenState.device = device
  })

  it('opens from the row with the facts of the file, and puts it into the address', async () => {
    const { seen } = renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    const body = await panel()
    expect(screen.getByRole('heading', { name: 'Резюме.pdf' })).toBeInTheDocument()
    expect(rowOf(body, 'Категорія')).toHaveTextContent('Резюме')
    expect(rowOf(body, 'Власник')).toHaveTextContent('Олексій Коваленко')
    expect(rowOf(body, 'Додав')).toHaveTextContent('Олексій Коваленко')
    // Only receipts and invoices say why they cannot be deleted; here nothing holds an empty line.
    for (const line of within(body).queryAllByRole('paragraph'))
      expect(line).not.toBeEmptyDOMElement()
    expect(rowOf(body, 'Дата')!.textContent).toMatch(new RegExp(`^17 січ. ${year} р., \\d\\d:00$`))
    expect(rowOf(body, 'Розмір')).toHaveTextContent('2,0')
    await waitFor(() => expect(rowOf(body, 'Проєкт')).toHaveTextContent('Платформа курсів'))
    expect(within(body).getByRole('link', { name: 'Платформа курсів' })).toHaveAttribute(
      'href',
      '/projects/$projectId?{"projectId":"p1"}',
    )
    expect(within(body).queryByText('Статус')).toBeNull()
    expect(within(body).queryByText('Підписант')).toBeNull()
    expect(seen.search.openDocId).toBe(CV)
    fireEvent.click(screen.getByRole('button', { name: 'Закрити' }))
    await waitFor(() => expect(screen.queryByTestId('document-detail')).toBeNull())
    expect(seen.search.openDocId).toBeUndefined()
  })

  it('reads a PDF once: the preview, «Завантажити» and «Відкрити» share it', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    expect(await screen.findByTestId('document-detail-download')).toHaveAttribute('aria-disabled')
    const openTab = await screen.findByRole('link', { name: 'Відкрити' })
    expect(openTab).toHaveAttribute('href', 'blob:test/1')
    expect(openTab).toHaveAttribute('target', '_blank')
    fireEvent.click(screen.getByTestId('document-detail-download'))
    const link = click.mock.contexts[0] as HTMLAnchorElement
    expect([link.href, link.download]).toEqual(['blob:test/1', 'Резюме.pdf'])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(requests(`/documents/${CV}/download`)).toHaveLength(1)
  })
})

describe('preview', () => {
  it('a link that is asked for again does not hold back the file that is already here', async () => {
    const { client } = renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    await screen.findByRole('link', { name: 'Відкрити' })
    server.get[`/documents/${CV}/download`] = () => new Promise(() => {})
    act(() => void client.resetQueries({ queryKey: documentUrlQueryKey(CV) }))
    await waitFor(() => expect(requests(`/documents/${CV}/download`)).toHaveLength(2))
    // The page hears of the new request a moment after it is sent.
    await act(() => new Promise((done) => setTimeout(done, 30)))
    expect(screen.getByTestId('document-detail-download')).not.toHaveAttribute('aria-disabled')
  })

  it('draws an image from its view link and asks for the file only on «Завантажити»', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Паспорт.jpg')
    const image = await screen.findByRole('img', { name: 'Попередній перегляд: Паспорт.jpg' })
    expect(image).toHaveAttribute('src', 'https://s3.test/scan-view')
    // Without it the service worker cannot read `no-store` and would keep a passport on the device.
    expect(image).toHaveAttribute('crossorigin', 'anonymous')
    fireEvent.click(screen.getByRole('button', { name: 'Відкрити' }))
    expect(openWindow.mock.calls).toEqual([
      ['https://s3.test/scan-view', '_blank', 'noopener,noreferrer'],
    ])
    expect(requests(`/documents/${SCAN}/preview`)).toHaveLength(1)
    expect(requests(`/documents/${SCAN}/download`)).toHaveLength(0)
    fireEvent.click(screen.getByTestId('document-detail-download'))
    await waitFor(() =>
      expect(openWindow).toHaveBeenCalledWith(
        'https://s3.test/scan-file',
        '_blank',
        'noopener,noreferrer',
      ),
    )
  })

  it('names the signer of a contract, reads it by its owner and cannot delete it', async () => {
    const { seen } = renderPage(DocumentsPage, 'ADMIN')
    await openRow('Контракт співробітника 7')
    const body = await panel()
    expect(rowOf(body, 'Статус')).toHaveTextContent('Підписано')
    expect(rowOf(body, 'Підписант')).toHaveTextContent('Ірина Тест')
    expect(rowOf(body, 'Дата підписання')!.textContent).toBe('12.11.2026')
    expect(within(body).queryByText('Розмір')).toBeNull()
    expect(await screen.findByRole('link', { name: 'Відкрити' })).toHaveAttribute(
      'href',
      'blob:test/1',
    )
    expect(requests('/users/viewer/contract/pdf')).toHaveLength(1)
    expect(screen.queryByTestId('document-detail-delete')).toBeNull()
    expect(screen.queryByTestId('document-detail-hard-delete')).toBeNull()
    expect(seen.search.openDocId).toBeUndefined()
  })

  it('titles the sheet of a phone with the category and puts the long name under it', async () => {
    screenState.device = 'mobile'
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    await panel()
    expect(screen.getByRole('dialog', { name: 'Резюме' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3, name: 'Резюме.pdf' })).toBeInTheDocument()
  })

  it('titles the side panel with the name alone', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    await panel()
    expect(screen.getByRole('dialog', { name: 'Резюме.pdf' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 3 })).toBeNull()
  })

  it.each([
    ['over the list', false],
    ['beside the list', true],
  ])('opens %s with a quiet start: its «Видалити» asks nothing', async (_where, wide) => {
    screenState.wide = wide
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    await panel()
    const box = screen.getByRole('dialog', { name: 'Резюме.pdf' })
    expect(box).toHaveClass('quiet-start')
    // A held Enter of the row must not press the first control of the panel.
    const close = within(box).getByRole('button', { name: 'Закрити' })
    expect(fireEvent.keyDown(close, { key: 'Enter' })).toBe(false)
    expect(fireEvent.keyDown(close, { key: 'Enter', repeat: true })).toBe(false)
    // The list takes a press from the first moment when it stands beside the panel, not under it.
    const row = screen.getByRole('button', { name: 'Паспорт.jpg', hidden: true })
    expect(fireEvent.mouseDown(row)).toBe(wide)
  })

  it('reads the project once and never asks for a view link of a PDF', async () => {
    server.get['/projects/p1'] = () => {
      throw new Error('404')
    }
    const { client } = renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    const link = await screen.findByRole('link', { name: 'Відкрити проєкт' })
    expect(link).toBeInTheDocument()
    await screen.findByRole('link', { name: 'Відкрити' })
    const project = client.getQueryCache().find({ queryKey: ['projects', 'p1'] })
    expect(project?.options.retry).toBe(false)
    expect(requests(`/documents/${CV}/preview`)).toHaveLength(0)
  })

  it('reads a virtual contract as a PDF whatever its type says', async () => {
    server.get['/documents'] = () => [
      doc('contract-viewer', 'CONTRACT', 'Договір', {
        source: 'employee_contract',
        mimeType: 'application/octet-stream',
      }),
    ]
    renderPage(DocumentsPage, 'ADMIN')
    fireEvent.click(await screen.findByTestId('document-row-title'))
    expect(await screen.findByRole('link', { name: 'Відкрити' })).toHaveAttribute(
      'href',
      'blob:test/1',
    )
    expect(screen.queryByText('Попередній перегляд недоступний')).toBeNull()
  })

  it('says so when a type has no preview, and when the person who added it is gone', async () => {
    server.get['/documents'] = () => [
      doc(SCAN, 'SCAN', 'Архів.zip', {
        mimeType: 'application/zip',
        uploadedByDisplayName: null,
      }),
    ]
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Архів.zip')
    expect(await screen.findByText('Попередній перегляд недоступний')).toBeInTheDocument()
    expect(rowOf(await panel(), 'Додав')).toHaveTextContent('Видалений користувач')
  })

  it.each([
    ['INVOICE', 'Видалити не можна: рахунок видаляється разом із транзакцією'],
    ['RECEIPT', 'Видалити не можна: чек видаляється разом із транзакцією'],
    ['CONTRACT', null],
  ] as const)(
    '%s without a transaction opens as a file; says why it stays',
    async (category, why) => {
      server.get['/documents'] = () => [doc(CV, category, 'Рахунок.pdf')]
      renderPage(DocumentsPage, 'ADMIN')
      await openRow('Рахунок.pdf')
      const body = await panel()
      expect(
        within(body)
          .queryAllByText(/^Видалити не можна/)
          .map((el) => el.textContent),
      ).toEqual(why ? [why] : [])
    },
  )

  it.each([
    ['SENIOR', false],
    ['DROP', false],
    ['ADMIN', true],
  ] as const)(
    '%s reads who added it, as a link only when it leads somewhere',
    async (role, link) => {
      renderPage(DocumentsPage, role)
      await openRow('Паспорт.jpg')
      const added = rowOf(await panel(), 'Додав')!
      expect(added).toHaveTextContent('Віктор Кравець')
      expect(within(added).queryAllByRole('link')).toHaveLength(link ? 1 : 0)
    },
  )

  it('an image that does not draw is a failure with another try', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Паспорт.jpg')
    fireEvent.error(await screen.findByRole('img', { name: 'Попередній перегляд: Паспорт.jpg' }))
    const failure = screen.getByTestId('document-preview-failed')
    expect(failure).toHaveTextContent('Не вдалося завантажити файл')
    fireEvent.click(within(failure).getByRole('button', { name: 'Повторити' }))
    expect(
      await screen.findByRole('img', { name: 'Попередній перегляд: Паспорт.jpg' }),
    ).toBeInTheDocument()
    // The link itself may be what failed.
    expect(requests(`/documents/${SCAN}/preview`)).toHaveLength(2)
  })

  it.each([
    ['Паспорт.jpg', `/documents/${SCAN}/preview`, 'document-preview-url'],
    ['Резюме.pdf', `/documents/${CV}/download`, 'document-url'],
  ])('%s stays on the screen when its link cannot be read again', async (name, path) => {
    const { client } = renderPage(DocumentsPage, 'ADMIN')
    await openRow(name)
    await waitFor(() => expect(requests(path)).toHaveLength(1))
    await waitFor(() =>
      expect(screen.getByTestId('document-detail-download')).not.toHaveAttribute('aria-disabled'),
    )
    server.get[path] = () => {
      throw new Error('500')
    }
    const links = {
      predicate: (q: { queryKey: readonly unknown[] }) =>
        q.queryKey.length > 1 && JSON.stringify(q.queryKey).includes(path.split('/')[2]!),
    }
    await act(() => client.refetchQueries(links))
    expect(requests(path).length).toBeGreaterThan(1)
    expect(screen.queryByTestId('document-preview-failed')).toBeNull()
  })

  it('leaves the owner out when nobody can name them', async () => {
    renderPage(DocumentsPage, 'SENIOR')
    await openRow('Паспорт.jpg')
    const body = await panel()
    expect(within(body).queryByText('Власник')).toBeNull()
    expect(rowOf(body, 'Додав')).toHaveTextContent('Віктор Кравець')
    expect(screen.queryByTestId('document-detail-delete')).toBeNull()
  })

  it('opens from a link in the address once the list has the document', async () => {
    renderPage(DocumentsPage, 'ADMIN', { openDocId: SCAN })
    await panel()
    expect(screen.getByRole('heading', { name: 'Паспорт.jpg' })).toBeInTheDocument()
  })

  it('says that a file could not be read and still lets the person try to download it', async () => {
    vi.mocked(fetch).mockRejectedValue(new Error('down'))
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    expect(await screen.findByTestId('document-preview-failed')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('document-detail-download'))
    await waitFor(() => expect(openWindow).toHaveBeenCalled())
  })

  it('stands beside the list from 1440 px: rows stay usable and the open one is marked', async () => {
    screenState.wide = true
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    expect(await panel()).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Резюме.pdf' })).toHaveAttribute(
      'aria-current',
      'true',
    )
    await openRow('Паспорт.jpg')
    expect(await screen.findByRole('heading', { name: 'Паспорт.jpg' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Резюме.pdf' })).not.toHaveAttribute('aria-current')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
  })

  it('beside the list, it closes with its button and not with a press on the page', async () => {
    screenState.wide = true
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    await panel()
    // The dialog starts to watch the page one tick after it opens.
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)))
    await user.click(screen.getByTestId('documents-search'))
    expect(screen.getByTestId('document-detail')).toBeInTheDocument()
    await act(() => new Promise((resolve) => setTimeout(resolve, QUIET_MS)))
    await user.click(screen.getByRole('button', { name: 'Закрити' }))
    await waitFor(() => expect(screen.queryByTestId('document-detail')).toBeNull())
    expect(screen.getByRole('button', { name: 'Резюме.pdf' })).not.toHaveAttribute('aria-current')
  })

  it('beside the list, it is no open dialog, and tells the corner how high its buttons stand', async () => {
    let report = () => {}
    const watch = vi.fn()
    const stop = vi.fn()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(told: () => void) {
          report = told
        }
        observe = watch
        disconnect = stop
      },
    )
    const tall = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(104)
    screenState.wide = true
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    await panel()
    expect(aDialogIsOpen()).toBe(false)
    const height = () => document.documentElement.style.getPropertyValue('--dock-footer')
    expect(watch).toHaveBeenCalledTimes(1)
    report()
    expect(height()).toBe('104px')
    fireEvent.click(screen.getByRole('button', { name: 'Закрити' }))
    await waitFor(() => expect(screen.queryByTestId('document-detail')).toBeNull())
    expect(height()).toBe('')
    expect(stop).toHaveBeenCalled()
    vi.unstubAllGlobals()
    tall.mockRestore()
  })

  it('over the list, it hides the list from a screen reader', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    await panel()
    expect(screen.queryByRole('button', { name: 'Паспорт.jpg' })).toBeNull()
  })

  it('never hands out the file of the previous row', async () => {
    screenState.wide = true
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    await screen.findByRole('link', { name: 'Відкрити' })
    server.get['/users/viewer/contract/pdf'] = () => new Promise(() => {})
    await openRow('Контракт співробітника 7')
    expect(screen.queryByRole('link', { name: 'Відкрити' })).toBeNull()
    expect(screen.getByTestId('document-detail-download')).toHaveAttribute('aria-disabled', 'true')
  })
})

describe('«Завантажити»', () => {
  const FAILED = 'Файл не завантажено. Спробуйте ще раз'
  const CONTRACT = 'Контракт співробітника 7'
  // A signed link is asked for twice, a second apart, before it is given up.
  const LATER = { timeout: 4000 }
  const down = () => {
    throw new Error('404')
  }
  const more = (name: string) => screen.getByRole('button', { name: `Дії: ${name}` })
  let saved: string[]

  beforeEach(() => {
    saved = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push(`${this.getAttribute('href')} ${this.download}`)
    })
  })

  it('in the menu of a row: a contract is saved, asked for by its owner', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await menu(CONTRACT, 'Завантажити')
    await waitFor(() => expect(saved).toEqual([`blob:test/1 ${CONTRACT}`]))
    expect(requests('/users/viewer/contract/pdf')).toHaveLength(1)
    expect(requests('/documents/contract-viewer/download')).toHaveLength(0)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it.each([
    [CONTRACT, '/users/viewer/contract/pdf'],
    ['Паспорт.jpg', `/documents/${SCAN}/download`],
  ])('in the menu of a row: a failure of %s says so, and another try works', async (name, path) => {
    const works = server.get[path]!
    server.get[path] = down
    renderPage(DocumentsPage, 'ADMIN')
    await menu(name, 'Завантажити')
    expect(more(name)).toHaveFocus()
    await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(FAILED), LATER)
    expect(openWindow).not.toHaveBeenCalled()
    expect(saved).toEqual([])
    expect(more(name)).toHaveFocus()
    server.get[path] = works
    await menu(name, 'Завантажити')
    await waitFor(() => expect(openWindow.mock.calls.length + saved.length).toBe(1))
    expect(toast.error).toHaveBeenCalledOnce()
  })

  it('in the menu of a row: a refusal after a success does not open the old link', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await menu('Паспорт.jpg', 'Завантажити')
    await waitFor(() =>
      expect(openWindow).toHaveBeenCalledExactlyOnceWith(
        'https://s3.test/scan-file',
        '_blank',
        'noopener,noreferrer',
      ),
    )
    server.get[`/documents/${SCAN}/download`] = down
    await menu('Паспорт.jpg', 'Завантажити')
    await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(FAILED), LATER)
    expect(openWindow).toHaveBeenCalledOnce()
  })

  it('in the menu of a row: nothing is asked for before the press, and one file at a time', async () => {
    server.get[`/documents/${SCAN}/download`] = () => new Promise(() => {})
    renderPage(DocumentsPage, 'ADMIN')
    await screen.findByRole('button', { name: 'Паспорт.jpg' })
    expect(requests(`/documents/${SCAN}/download`)).toHaveLength(0)
    await menu('Паспорт.jpg', 'Завантажити')
    await menu('Паспорт.jpg', 'Завантажити')
    expect(screen.getByRole('menuitem', { name: 'Завантажити' })).toHaveAttribute('aria-disabled')
    expect(requests(`/documents/${SCAN}/download`)).toHaveLength(1)
  })

  it('in the preview: it waits for the preview of a PDF, and can keep the focus meanwhile', async () => {
    vi.mocked(fetch).mockReturnValue(new Promise(() => {}))
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    const button = await screen.findByTestId('document-detail-download')
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce())
    button.focus()
    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toBeEnabled()
    expect(button).toHaveFocus()
    expect(requests(`/documents/${CV}/download`)).toHaveLength(1)
    expect(saved).toEqual([])
  })

  it('in the preview: one request for two presses, the focus stays, and a failure says so', async () => {
    let fail = (_: Error) => {}
    server.get[`/documents/${SCAN}/download`] = () =>
      new Promise((_, reject) => {
        fail = reject
      })
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Паспорт.jpg')
    const button = await screen.findByTestId('document-detail-download')
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
    button.focus()
    fireEvent.click(button)
    fireEvent.click(button)
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
    expect(button).toBeEnabled()
    expect(requests(`/documents/${SCAN}/download`)).toHaveLength(1)
    server.get[`/documents/${SCAN}/download`] = down
    await act(async () => fail(new Error('500')))
    await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(FAILED), LATER)
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
    expect(button).toHaveFocus()
    expect(openWindow).not.toHaveBeenCalled()
  })

  describe('without a network', () => {
    const lost = () => {
      if (!onlineManager.isOnline()) throw new Error('Network Error')
      return { url: 'https://s3.test/late', expiresAt: '2999-01-01' }
    }
    afterEach(() => onlineManager.setOnline(true))

    async function toldOnceAndNothingLater() {
      await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(FAILED))
      await act(async () => onlineManager.setOnline(true))
      expect(openWindow).not.toHaveBeenCalled()
      expect(saved).toEqual([])
      expect(toast.error).toHaveBeenCalledOnce()
    }

    it('in the menu of a row: says so at once, and nothing opens later', async () => {
      server.get[`/documents/${SCAN}/download`] = lost
      renderPage(DocumentsPage, 'ADMIN')
      await screen.findByRole('button', { name: 'Паспорт.jpg' })
      onlineManager.setOnline(false)
      await menu('Паспорт.jpg', 'Завантажити')
      await toldOnceAndNothingLater()
      expect(requests(`/documents/${SCAN}/download`)).toHaveLength(1)
    })

    it.each([
      ['Резюме.pdf', CV],
      ['Паспорт.jpg', SCAN],
    ])('in the preview of %s, opened offline: the same', async (name, id) => {
      server.get[`/documents/${id}/download`] = lost
      server.get[`/documents/${id}/preview`] = lost
      renderPage(DocumentsPage, 'ADMIN')
      await screen.findByRole('button', { name })
      onlineManager.setOnline(false)
      await openRow(name)
      const button = await screen.findByTestId('document-detail-download')
      await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
      fireEvent.click(button)
      await toldOnceAndNothingLater()
    })
  })

  it('in the preview: a download after a failed preview loads the preview again', async () => {
    const works = server.get[`/documents/${CV}/download`]!
    server.get[`/documents/${CV}/download`] = down
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    await screen.findByTestId('document-preview-failed', undefined, LATER)
    server.get[`/documents/${CV}/download`] = works
    fireEvent.click(screen.getByTestId('document-detail-download'))
    await waitFor(() => expect(openWindow).toHaveBeenCalledOnce())
    expect(await screen.findByRole('link', { name: 'Відкрити' })).toBeInTheDocument()
    expect(screen.queryByTestId('document-preview-failed')).toBeNull()
  })

  describe('of an archived document', () => {
    const list = (deletedAt: string | null) => () => [
      doc(CV, 'RESUME', 'Резюме.pdf', { deletedAt }),
      doc('contract-viewer', 'CONTRACT', 'Договір.pdf', { source: 'employee_contract', deletedAt }),
    ]
    const AWAY = '2026-01-02T00:00:00.000Z'
    const archive = async () => fireEvent.click(await screen.findByTestId('documents-archive'))

    it.each(['mobile', 'desktop'] as const)(
      'is not offered in its row or its preview, and is back after a restore (%s)',
      async (device) => {
        screenState.device = device
        server.get['/documents'] = list(AWAY)
        renderPage(DocumentsPage, 'ADMIN')
        await archive()
        await userEvent.click(await screen.findByRole('button', { name: 'Дії: Резюме.pdf' }))
        await screen.findByRole('menuitem', { name: 'Відновити' })
        expect(screen.queryByRole('menuitem', { name: 'Завантажити' })).toBeNull()
        await userEvent.keyboard('{Escape}')

        await openRow('Резюме.pdf')
        const restore = await screen.findByTestId('document-detail-restore')
        expect(screen.queryByTestId('document-detail-download')).toBeNull()

        server.get['/documents'] = list(null)
        fireEvent.click(restore)
        await waitFor(() => expect(requests('/documents').length).toBeGreaterThan(1))
        await waitFor(() => expect(screen.queryByTestId('document-detail')).toBeNull())
        await archive()
        await openRow('Резюме.pdf')
        expect(await screen.findByTestId('document-detail-download')).toBeInTheDocument()
      },
    )

    it('a contract offers no restore either: the API does not know its id', async () => {
      server.get['/documents'] = list(AWAY)
      renderPage(DocumentsPage, 'ADMIN')
      await archive()
      await openRow('Договір.pdf')
      expect(await screen.findByTestId('document-detail')).toBeInTheDocument()
      expect(screen.queryByTestId('document-detail-restore')).toBeNull()
      expect(screen.queryByTestId('document-detail-download')).toBeNull()
    })
  })
})

describe('a link that has run out', () => {
  const MINUTE = 60_000
  const EXPIRED = 'https://s3.test/scan-view'
  /** The view link lives 30 minutes; each new one gets a number. */
  const issue = () => {
    let count = 0
    server.get[`/documents/${SCAN}/preview`] = () => ({
      url: `${EXPIRED}${count++ || ''}`,
      expiresAt: new Date(Date.now() + 30 * MINUTE).toISOString(),
    })
  }
  const tab = () => ({ opener: window as unknown, location: { replace: vi.fn() }, close: vi.fn() })
  const openLater = async (minutes: number) => {
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Паспорт.jpg')
    await screen.findByRole('img')
    const later = Date.now() + minutes * MINUTE
    vi.spyOn(Date, 'now').mockReturnValue(later)
    fireEvent.click(screen.getByRole('button', { name: 'Відкрити' }))
  }

  it('opens as it is while it is valid', async () => {
    issue()
    await openLater(28)
    expect(openWindow.mock.calls).toEqual([[EXPIRED, '_blank', 'noopener,noreferrer']])
    expect(requests(`/documents/${SCAN}/preview`)).toHaveLength(1)
  })

  it('is replaced at the press: the tab opens at once and then gets the new link', async () => {
    issue()
    const opened = tab()
    openWindow.mockReturnValueOnce(opened)
    await openLater(29.5)
    // Inside the press, before any answer: a later `window.open` is what a popup blocker stops.
    expect(openWindow.mock.calls).toEqual([['', '_blank']])
    await waitFor(() => expect(opened.location.replace).toHaveBeenCalledWith(`${EXPIRED}1`))
    expect(opened.opener).toBeNull()
    expect(opened.close).not.toHaveBeenCalled()
    expect(requests(`/documents/${SCAN}/preview`)).toHaveLength(2)
  })

  it('offline: a failure at once, and the tab gets no file later', async () => {
    issue()
    const opened = tab()
    openWindow.mockReturnValueOnce(opened)
    const { client } = renderPage(DocumentsPage, 'ADMIN')
    // The app asks a failed read once more; without a network that must not wait for one.
    client.setDefaultOptions({ queries: { retry: 1, retryDelay: 1 } })
    await openRow('Паспорт.jpg')
    await screen.findByRole('img')
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 29.5 * MINUTE)
    server.get[`/documents/${SCAN}/preview`] = () => {
      throw new Error('Network Error')
    }
    onlineManager.setOnline(false)
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Відкрити' }))
      await waitFor(() => expect(opened.close).toHaveBeenCalledOnce())
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        'Не вдалося відкрити файл. Спробуйте ще раз',
      )
      expect(opened.location.replace).not.toHaveBeenCalled()
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('a failure closes the empty tab and is shown', async () => {
    issue()
    const opened = tab()
    openWindow.mockReturnValueOnce(opened)
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Паспорт.jpg')
    await screen.findByRole('img')
    server.get[`/documents/${SCAN}/preview`] = () => {
      throw new Error('')
    }
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 40 * MINUTE)
    fireEvent.click(screen.getByRole('button', { name: 'Відкрити' }))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося відкрити файл. Спробуйте ще раз'),
    )
    expect(opened.close).toHaveBeenCalledTimes(1)
    expect(opened.location.replace).not.toHaveBeenCalled()
  })

  it('a failure with a blocked tab is shown too', async () => {
    issue()
    openWindow.mockReturnValueOnce(null)
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Паспорт.jpg')
    await screen.findByRole('img')
    server.get[`/documents/${SCAN}/preview`] = () => {
      throw new Error('')
    }
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 40 * MINUTE)
    fireEvent.click(screen.getByRole('button', { name: 'Відкрити' }))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося відкрити файл. Спробуйте ще раз'),
    )
  })

  it('a blocked tab is said aloud, and the next press needs no request', async () => {
    issue()
    openWindow.mockReturnValueOnce(null)
    await openLater(40)
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Браузер заблокував нову вкладку. Натисніть «Відкрити» ще раз',
      ),
    )
    openWindow.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Відкрити' }))
    expect(openWindow.mock.calls).toEqual([[`${EXPIRED}1`, '_blank', 'noopener,noreferrer']])
  })
})

describe('a file that could not be read', () => {
  const failing = () => {
    throw refused('')
  }

  it.each([
    ['a stored PDF', 'Резюме.pdf', `/documents/${CV}/download`],
    ['an image', 'Паспорт.jpg', `/documents/${SCAN}/preview`],
    ['a virtual contract', 'Контракт співробітника 7', '/users/viewer/contract/pdf'],
  ])('%s: a failed request ends the wait, and a retry reads it again', async (_n, name, path) => {
    const answer = server.get[path]!
    server.get[path] = failing
    renderPage(DocumentsPage, 'ADMIN')
    await openRow(name)
    const failed = await screen.findByTestId('document-preview-failed', {}, { timeout: 3000 })
    expect(failed).toHaveAttribute('role', 'alert')
    expect(failed).toHaveTextContent('Не вдалося завантажити файл')
    expect(screen.getByTestId('document-detail-download')).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Відкрити' })).toBeDisabled()

    let release = () => {}
    server.get[path] = async () => {
      await new Promise<void>((resolve) => (release = resolve))
      return answer()
    }
    const before = requests(path).length
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    // The failure stays while the new try runs, so neither the text nor the focus jumps.
    await waitFor(() => expect(requests(path)).toHaveLength(before + 1))
    const busy = screen.getByRole('button', { name: 'Повторити' })
    expect(busy).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(busy)
    expect(requests(path)).toHaveLength(before + 1)
    await act(async () => release())
    await waitFor(() => expect(screen.queryByTestId('document-preview-failed')).toBeNull())
    await waitFor(() =>
      expect(screen.getByTestId('document-detail-download')).not.toHaveAttribute('aria-disabled'),
    )
  })

  it.each([
    ['a stored PDF', 'Резюме.pdf', `/documents/${CV}/download`],
    ['a virtual contract', 'Контракт співробітника 7', '/users/viewer/contract/pdf'],
  ])('%s opened offline says so, and loads when the network is back', async (_n, name, path) => {
    const answer = server.get[path]!
    server.get[path] = failing
    renderPage(DocumentsPage, 'ADMIN')
    await screen.findByRole('button', { name })
    act(() => onlineManager.setOnline(false))
    try {
      await openRow(name)
      expect(await screen.findByTestId('document-preview-failed')).toBeInTheDocument()
      server.get[path] = answer
    } finally {
      act(() => onlineManager.setOnline(true))
    }
    act(() => void window.dispatchEvent(new Event('online')))
    expect(await screen.findByTitle(`Попередній перегляд: ${name}`)).toBeInTheDocument()
    expect(screen.queryByTestId('document-preview-failed')).toBeNull()
  })

  describe('a retry belongs to one opening of one document', () => {
    const path = '/users/viewer/contract/pdf'
    const NAME = 'Контракт співробітника 7'
    const close = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Закрити' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    }
    /** The file fails once; the next reads wait for `release`. */
    const failOnce = async () => {
      const answer = server.get[path]!
      const waiting: (() => void)[] = []
      server.get[path] = failing
      renderPage(DocumentsPage, 'ADMIN')
      await openRow(NAME)
      await screen.findByTestId('document-preview-failed', {}, { timeout: 3000 })
      server.get[path] = async () => {
        await new Promise<void>((resolve) => waiting.push(resolve))
        return answer()
      }
      const before = requests(path).length
      fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
      const reads = (n: number) => waitFor(() => expect(requests(path)).toHaveLength(before + n))
      await reads(1)
      return { reads, release: () => act(async () => waiting.splice(0).forEach((run) => run())) }
    }
    const loadsQuietly = () => {
      expect(screen.getByTestId('document-detail-preview')).toBeInTheDocument()
      expect(screen.queryByTestId('document-preview-failed')).toBeNull()
      expect(screen.queryByText('Не вдалося завантажити файл')).toBeNull()
    }

    it('opened again after a good retry it only loads', async () => {
      const { reads, release } = await failOnce()
      await release()
      await waitFor(() => expect(screen.queryByTestId('document-preview-failed')).toBeNull())
      await close()
      await openRow(NAME)
      await reads(2)
      loadsQuietly()
      await release()
      expect(await screen.findByTitle(`Попередній перегляд: ${NAME}`)).toBeInTheDocument()
    })

    it('opened again after it was closed under a running retry it only loads', async () => {
      const { reads, release } = await failOnce()
      await close()
      await openRow(NAME)
      await reads(2)
      loadsQuietly()
      await release()
      expect(await screen.findByTitle(`Попередній перегляд: ${NAME}`)).toBeInTheDocument()
    })

    it('opened again it offers one try after another', async () => {
      const { reads } = await failOnce()
      await close()
      server.get[path] = failing
      await openRow(NAME)
      for (const n of [2, 3, 4]) {
        await reads(n)
        await waitFor(() =>
          expect(screen.getByRole('button', { name: 'Повторити' })).not.toHaveAttribute(
            'aria-busy',
          ),
        )
        fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
      }
      await reads(5)
      expect(screen.getByTestId('document-preview-failed')).toBeInTheDocument()
    })

    it('opened again after another document it only loads', async () => {
      screenState.wide = true
      const { reads, release } = await failOnce()
      await release()
      await openRow('Паспорт.jpg')
      await openRow(NAME)
      await reads(2)
      loadsQuietly()
      await release()
      expect(await screen.findByTitle(`Попередній перегляд: ${NAME}`)).toBeInTheDocument()
    })
  })

  it('a retry that fails again offers another one', async () => {
    server.get['/users/viewer/contract/pdf'] = failing
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Контракт співробітника 7')
    fireEvent.click(await screen.findByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(requests('/users/viewer/contract/pdf')).toHaveLength(2))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Повторити' })).not.toHaveAttribute('aria-busy'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(requests('/users/viewer/contract/pdf')).toHaveLength(3))
  })

  it('a signed link the storage refused is not used again', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 403 }))
    const { client } = renderPage(DocumentsPage, 'ADMIN')
    client.setQueryData(['other'], 'kept')
    await openRow('Резюме.pdf')
    fireEvent.click(await screen.findByRole('button', { name: 'Повторити' }))
    expect(await screen.findByRole('link', { name: 'Відкрити' })).toBeInTheDocument()
    expect(screen.getByTitle('Попередній перегляд: Резюме.pdf')).toBeInTheDocument()
    expect(requests(`/documents/${CV}/download`)).toHaveLength(2)
    expect(client.getQueryData(['other'])).toBe('kept')
  })

  it('the failure of one document is not shown for the next', async () => {
    screenState.wide = true
    server.get['/users/viewer/contract/pdf'] = failing
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Контракт співробітника 7')
    await screen.findByTestId('document-preview-failed')
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    server.get[`/documents/${SCAN}/preview`] = () => new Promise(() => {})
    await openRow('Паспорт.jpg')
    expect(screen.queryByTestId('document-preview-failed')).toBeNull()
  })
})

/** The shell's content: a dialog whose opener is gone hands the focus to it. */
let shell: HTMLElement | undefined
const shellContent = () => {
  shell = document.createElement('main')
  shell.id = SHELL_CONTENT_ID
  shell.tabIndex = -1
  document.body.append(shell)
}
afterEach(() => shell?.remove())

describe('the list changes under an open preview', () => {
  const without = (id: string) => {
    const before = server.get['/documents']!
    server.get['/documents'] = () => (before() as Array<{ id: string }>).filter((d) => d.id !== id)
  }
  const reread = (client: { refetchQueries: (filter: object) => Promise<void> }) =>
    act(() => client.refetchQueries({ queryKey: ['documents'] }))

  it.each([true, false])('closes when its document is gone (beside the list: %s)', async (wide) => {
    screenState.wide = wide
    const { client, seen } = renderPage(DocumentsPage, 'ADMIN')
    const row = await screen.findByRole('button', { name: 'Резюме.pdf' })
    act(() => row.focus())
    fireEvent.click(row)
    await panel()
    without(CV)
    await reread(client)
    await waitFor(() => expect(screen.queryByTestId('document-detail')).toBeNull())
    expect(seen.search.openDocId).toBeUndefined()
    expect(toast.info).toHaveBeenCalledTimes(1)
    expect(toast.info).toHaveBeenCalledWith('Цей документ уже недоступний. Перегляд закрито')
    await waitFor(() => expect(screen.getByTestId('documents-search')).toHaveFocus())
  })

  it.each([true, false])(
    'takes the focus back from the empty shell to the search (beside the list: %s)',
    async (wide) => {
      screenState.wide = wide
      shellContent()
      const { client } = renderPage(DocumentsPage, 'ADMIN')
      const row = await screen.findByRole('button', { name: 'Резюме.pdf' })
      act(() => row.focus())
      fireEvent.click(row)
      await panel()
      without(CV)
      await reread(client)
      await waitFor(() => expect(screen.getByTestId('documents-search')).toHaveFocus())
    },
  )

  it('only the removal takes the focus to the search, not the next closing', async () => {
    screenState.wide = true
    const { client } = renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    await panel()
    without(CV)
    await reread(client)
    const search = screen.getByTestId('documents-search')
    await waitFor(() => expect(search).toHaveFocus())
    act(() => search.blur())
    await openRow('Паспорт.jpg')
    await panel()
    fireEvent.click(screen.getByRole('button', { name: 'Закрити' }))
    await waitFor(() => expect(screen.queryByTestId('document-detail')).toBeNull())
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)))
    expect(search).not.toHaveFocus()
  })

  it('leaves the focus where the person put it', async () => {
    screenState.wide = true
    const { client } = renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    await panel()
    const archive = screen.getByTestId('documents-archive')
    act(() => archive.focus())
    without(CV)
    await reread(client)
    await waitFor(() => expect(screen.queryByTestId('document-detail')).toBeNull())
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)))
    expect(archive).toHaveFocus()
  })

  it('stays open when the read fails, when another document goes, and under another filter', async () => {
    screenState.wide = true
    const { client } = renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    await panel()
    without(SCAN)
    await reread(client)
    const list = server.get['/documents']!
    server.get['/documents'] = () => {
      throw new Error('down')
    }
    await reread(client)
    expect(screen.getByTestId('document-detail')).toBeInTheDocument()
    // Another query, which never had it.
    server.get['/documents'] = (config) => (config?.params?.['category'] ? [] : list())
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    await user.click(screen.getByTestId('documents-category-filter'))
    await user.click(await screen.findByRole('option', { name: 'Аватари' }))
    await screen.findByTestId('documents-empty-avatars')
    expect(screen.getByTestId('document-detail')).toBeInTheDocument()
    expect(toast.info).not.toHaveBeenCalled()
  })

  it('a closed preview says nothing when its document goes', async () => {
    const { client } = renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    await panel()
    fireEvent.click(screen.getByRole('button', { name: 'Закрити' }))
    await waitFor(() => expect(screen.queryByTestId('document-detail')).toBeNull())
    without(CV)
    await reread(client)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Резюме.pdf' })).toBeNull())
    expect(toast.info).not.toHaveBeenCalled()
  })

  it('a link to a document that is not in the list yet waits for it', async () => {
    const list = server.get['/documents']!
    without(CV)
    const { client, seen } = renderPage(DocumentsPage, 'ADMIN', { openDocId: CV })
    await screen.findByRole('button', { name: 'Паспорт.jpg' })
    await reread(client)
    expect(seen.search.openDocId).toBe(CV)
    expect(toast.info).not.toHaveBeenCalled()
    server.get['/documents'] = list
    await reread(client)
    expect(await panel()).toBeInTheDocument()
  })

  it('draws a virtual contract as the list has it now', async () => {
    screenState.wide = true
    const contract = (contractNumber: string) => [
      doc('contract-viewer', 'CONTRACT', 'contract', {
        source: 'employee_contract',
        nameKind: 'CONTRACT_SIGNED',
        contractNumber,
      }),
    ]
    server.get['/documents'] = () => contract('7')
    const { client } = renderPage(DocumentsPage, 'ADMIN')
    await openRow('Контракт співробітника 7')
    await screen.findByRole('dialog', { name: 'Контракт співробітника 7' })
    server.get['/documents'] = () => contract('8')
    await reread(client)
    expect(
      await screen.findByRole('dialog', { name: 'Контракт співробітника 8' }),
    ).toBeInTheDocument()
  })
})

describe('a desktop row', () => {
  it('opens from any cell, and once from its name', async () => {
    const { seen } = renderPage(DocumentsPage, 'ADMIN')
    const cell = (await screen.findByText('17.01', { selector: '[data-doc-id^="1111"] td' }))!
    fireEvent.click(cell)
    expect(await screen.findByRole('dialog', { name: 'Резюме.pdf' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Закрити' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const before = seen.changes
    await openRow('Резюме.pdf')
    await panel()
    expect(seen.changes).toBe(before + 2)
  })
})

describe('row menu', () => {
  it('opens the preview', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await menu('Резюме.pdf', 'Переглянути')
    expect(await panel()).toBeInTheDocument()
  })

  it('downloads a stored file by its link', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await menu('Резюме.pdf', 'Завантажити')
    await waitFor(() =>
      expect(openWindow).toHaveBeenCalledWith(
        'https://s3.test/cv',
        '_blank',
        'noopener,noreferrer',
      ),
    )
  })

  it('downloads a virtual contract as a file', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    renderPage(DocumentsPage, 'ADMIN')
    await menu('Контракт співробітника 7', 'Завантажити')
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1))
    const link = click.mock.contexts[0] as HTMLAnchorElement
    expect([link.href, link.download]).toEqual(['blob:test/1', 'Контракт співробітника 7'])
    expect(openWindow).not.toHaveBeenCalled()
  })
})

describe('delete', () => {
  const withoutCv = () => {
    const before = server.get['/documents']!
    api.delete.mockImplementation(async () => {
      server.get['/documents'] = () =>
        (before() as Array<{ id: string }>).filter((d) => d.id !== CV)
      return { data: undefined }
    })
  }

  it('ADMIN deletes at once, can undo it, and the focus stays on the page', async () => {
    withoutCv()
    const { client } = renderPage(DocumentsPage, 'ADMIN')
    await screen.findByRole('button', { name: 'Резюме.pdf' })
    expect(document.body).toHaveFocus()
    await menu('Резюме.pdf', 'Видалити')
    expect(api.delete).toHaveBeenCalledWith(`/documents/${CV}`)
    const note = await screen.findByTestId('undo-toast')
    expect(note).toHaveTextContent('Документ видалено')
    // All tabs share the session: the undo belongs to the account that deleted.
    for (const now of [{ id: 'someone-else' }, null]) {
      client.setQueryData(['auth', 'me'], now)
      fireEvent.click(within(note).getByRole('button', { name: 'Undo' }))
      await act(async () => {})
      expect(api.post).not.toHaveBeenCalled()
    }
    // Refused in silence, not by a failure.
    expect(reportCaughtError).not.toHaveBeenCalled()
    client.setQueryData(['auth', 'me'], { id: 'viewer' })
    expect(toast.success).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Резюме.pdf' })).toBeNull())
    await waitFor(() => expect(screen.getByTestId('documents-search')).toHaveFocus())
    // Once: the next read of the list leaves the focus where it is.
    act(() => screen.getByTestId('documents-search').blur())
    server.get['/documents'] = () => [doc('later', 'SCAN', 'Новий.pdf')]
    await act(() => client.refetchQueries({ queryKey: ['documents'] }))
    expect(await screen.findByRole('button', { name: 'Новий.pdf' })).toBeInTheDocument()
    expect(document.body).toHaveFocus()
    fireEvent.click(within(note).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(`/documents/${CV}/restore`))
  })

  it('deleted from its preview, the row hands the focus to the search, not to the shell', async () => {
    let done = () => {}
    withoutCv()
    const remove = api.delete.getMockImplementation()!
    api.delete.mockImplementation(async (path) => {
      await new Promise<void>((resolve) => (done = resolve))
      return remove(path)
    })
    shellContent()
    renderPage(DocumentsPage, 'ADMIN')
    const row = await screen.findByRole('button', { name: 'Резюме.pdf' })
    act(() => row.focus())
    fireEvent.click(row)
    fireEvent.click(await screen.findByTestId('document-detail-delete'))
    await waitFor(() => expect(row).toHaveFocus())
    await act(async () => done())
    await waitFor(() => expect(row).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('documents-search')).toHaveFocus())
  })

  it('does not take the focus from the place the person went to', async () => {
    let done = () => {}
    withoutCv()
    const remove = api.delete.getMockImplementation()!
    api.delete.mockImplementation(async (path) => {
      await new Promise<void>((resolve) => (done = resolve))
      return remove(path)
    })
    renderPage(DocumentsPage, 'ADMIN')
    await menu('Резюме.pdf', 'Видалити')
    const archive = screen.getByTestId('documents-archive')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    act(() => archive.focus())
    await act(async () => done())
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Резюме.pdf' })).toBeNull())
    expect(archive).toHaveFocus()
  })

  it('closes the preview it was started from', async () => {
    withoutCv()
    const { seen } = renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    fireEvent.click(await screen.findByTestId('document-detail-delete'))
    await waitFor(() => expect(screen.queryByTestId('document-detail')).toBeNull())
    expect(seen.search.openDocId).toBeUndefined()
    expect(api.delete).toHaveBeenCalledTimes(1)
  })

  it('another role confirms first, because only an ADMIN can bring it back', async () => {
    renderPage(DocumentsPage, 'JUNIOR')
    await menu('Резюме.pdf', 'Видалити')
    const confirm = await screen.findByRole('alertdialog', { name: 'Перенести в архів?' })
    expect(confirm).toHaveTextContent('Документ піде в архів. Повернути його може адмін.')
    expect(rowOf(confirm, 'Файл')).toHaveTextContent('Резюме.pdf')
    expect(rowOf(confirm, 'Категорія')).toHaveTextContent('Резюме')
    const cancel = within(confirm).getByRole('button', { name: 'Скасувати' })
    await waitFor(() => expect(cancel).toHaveFocus())
    fireEvent.click(cancel)
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(api.delete).not.toHaveBeenCalled()

    await menu('Резюме.pdf', 'Видалити')
    fireEvent.click(await screen.findByRole('button', { name: 'Перенести в архів' }))
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith(`/documents/${CV}`))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Документ перенесено в архів'))
    expect(screen.queryByTestId('undo-toast')).toBeNull()
  })

  it('keeps the row and reports a refused delete', async () => {
    api.delete.mockRejectedValue(refused('Документ заблоковано'))
    renderPage(DocumentsPage, 'ADMIN')
    await menu('Резюме.pdf', 'Видалити')
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Документ заблоковано'))
    expect(screen.queryByTestId('undo-toast')).toBeNull()
    expect(screen.getByRole('button', { name: 'Резюме.pdf' })).toBeInTheDocument()
  })
})

describe('archive', () => {
  beforeEach(() => {
    server.get['/documents'] = () => [
      doc(SCAN, 'SCAN', 'Скан.jpg', {
        ownerId: 'u1',
        mimeType: 'image/jpeg',
        deletedAt: `${year}-01-18T10:00:00.000Z`,
      }),
    ]
  })
  const openArchive = async () =>
    fireEvent.click(await screen.findByRole('button', { name: 'Архів' }))

  it('restores from the menu', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await openArchive()
    await menu('Скан.jpg', 'Відновити')
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(`/documents/${SCAN}/restore`))
  })

  it.each(['menu', 'preview'])(
    'restored from its %s, the focus stays on the page',
    async (from) => {
      api.post.mockImplementation(async () => {
        server.get['/documents'] = () => []
        return { data: undefined }
      })
      shellContent()
      renderPage(DocumentsPage, 'ADMIN')
      await openArchive()
      if (from === 'menu') await menu('Скан.jpg', 'Відновити')
      else {
        await openRow('Скан.jpg')
        const restore = await screen.findByTestId('document-detail-restore')
        act(() => restore.focus())
        fireEvent.click(restore)
      }
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Скан.jpg' })).toBeNull())
      await waitFor(() => expect(screen.getByTestId('documents-search')).toHaveFocus())
    },
  )

  it('offers only the restore of a file a transaction holds, in the preview and in the menu', async () => {
    const rows = server.get['/documents']!() as object[]
    server.get['/documents'] = () => rows.map((row) => ({ ...row, heldByTransaction: true }))
    renderPage(DocumentsPage, 'ADMIN')
    await openArchive()
    await openRow('Скан.jpg')
    expect(await screen.findByTestId('document-detail-restore')).toBeEnabled()
    expect(screen.queryByTestId('document-detail-hard-delete')).toBeNull()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Закрити' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    await user.click(await screen.findByRole('button', { name: 'Дії: Скан.jpg' }))
    expect(await screen.findByRole('menuitem', { name: 'Відновити' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Видалити назавжди' })).toBeNull()
  })

  it('deletes forever only after a confirmation that starts on «Скасувати»', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await openArchive()
    await menu('Скан.jpg', 'Видалити назавжди')
    const confirm = await screen.findByRole('alertdialog', { name: 'Видалити файл назавжди?' })
    expect(confirm).toHaveTextContent('Файл зникне зі сховища. Відновити його не вийде.')
    expect(rowOf(confirm, 'Файл')).toHaveTextContent('Скан.jpg')
    expect(rowOf(confirm, 'Власник')).toHaveTextContent('Марта Демо')
    expect(rowOf(confirm, 'Видалено')!.textContent).toBe(`18.01.${year}`)
    await waitFor(() =>
      expect(within(confirm).getByRole('button', { name: 'Скасувати' })).toHaveFocus(),
    )
    expect(api.delete).not.toHaveBeenCalled()
    fireEvent.click(within(confirm).getByRole('button', { name: 'Видалити назавжди' }))
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith(`/documents/${SCAN}/hard`))
  })

  it.each(['image/jpeg', 'application/pdf'])(
    'does not ask for a file (%s) the API holds back',
    async (mimeType) => {
      const [first] = server.get['/documents']!() as Array<ReturnType<typeof doc>>
      server.get['/documents'] = () => [{ ...first!, mimeType, category: 'INVOICE' }]
      renderPage(DocumentsPage, 'ADMIN')
      await openArchive()
      await openRow('Скан.jpg')
      expect(screen.getByTestId('document-detail-preview')).toHaveTextContent(
        /^Документ в архіві. Файл можна переглянути після відновлення$/,
      )
      expect(screen.queryByRole('button', { name: 'Відкрити' })).toBeNull()
      expect(screen.queryByText(/^Видалити не можна/)).toBeNull()
      await act(async () => {})
      expect(requests(`/documents/${SCAN}/preview`)).toHaveLength(0)
      expect(requests(`/documents/${SCAN}/download`)).toHaveLength(0)
    },
  )

  it('offers both in the preview, and no download', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await openArchive()
    await openRow('Скан.jpg')
    expect(rowOf(await panel(), 'Статус')).toHaveTextContent('Видалено')
    expect(screen.queryByTestId('document-detail-delete')).toBeNull()
    fireEvent.click(screen.getByTestId('document-detail-hard-delete'))
    const question = await screen.findByRole('alertdialog')
    // Both answers are big enough for a finger.
    for (const name of ['Скасувати', 'Видалити назавжди'])
      expect(within(question).getByRole('button', { name })).toHaveClass('h-11')
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    const restore = await screen.findByTestId('document-detail-restore')
    expect(restore).not.toHaveAttribute('aria-busy')
    fireEvent.click(restore)
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(`/documents/${SCAN}/restore`))
  })
})

describe('one action at a time per document', () => {
  let answers: Array<{ ok: () => void; fail: (error: unknown) => void }> = []
  const pending = () =>
    new Promise<{ data: unknown }>((resolve, reject) => {
      answers.push({ ok: () => resolve({ data: {} }), fail: reject })
    })
  beforeEach(() => {
    answers = []
    api.delete.mockImplementation(pending)
    api.post.mockImplementation(pending)
  })

  it('a second press on the same button sends nothing', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    const button = await screen.findByTestId('document-detail-delete')
    act(() => {
      button.click()
      button.click()
    })
    await waitFor(() => expect(answers.length).toBeGreaterThan(0))
    expect(api.delete).toHaveBeenCalledTimes(1)
    await act(async () => answers.forEach((answer) => answer.ok()))
    expect(await screen.findAllByTestId('undo-toast')).toHaveLength(1)
  })

  it('the menu and the preview wait for the answer, and the button keeps its label', async () => {
    screenState.wide = true
    renderPage(DocumentsPage, 'ADMIN')
    await menu('Резюме.pdf', 'Видалити')
    expect(api.delete).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    const user = userEvent.setup({ pointerEventsCheck: 0 })
    await user.click(screen.getByRole('button', { name: 'Дії: Резюме.pdf' }))
    const item = await screen.findByRole('menuitem', { name: 'Видалити' })
    expect(item).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('menuitem', { name: 'Завантажити' })).not.toHaveAttribute(
      'aria-disabled',
    )
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    await openRow('Резюме.pdf')
    const button = await screen.findByTestId('document-detail-delete')
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button).toHaveTextContent('Видалити')

    // Another document is free.
    await openRow('Паспорт.jpg')
    await waitFor(() => expect(screen.getByTestId('document-detail-delete')).toBeEnabled())
    expect(screen.getByTestId('document-detail-delete')).not.toHaveAttribute('aria-busy')
    await act(async () => answers[0]!.fail(refused('ні')))
    await openRow('Резюме.pdf')
    await waitFor(() => expect(screen.getByTestId('document-detail-delete')).toBeEnabled())
  })

  it('the confirm of another role sends one request, however often it is pressed', async () => {
    renderPage(DocumentsPage, 'JUNIOR')
    await menu('Резюме.pdf', 'Видалити')
    const button = await screen.findByRole('button', { name: 'Перенести в архів' })
    act(() => {
      button.click()
      button.click()
    })
    await waitFor(() => expect(answers.length).toBeGreaterThan(0))
    expect(api.delete).toHaveBeenCalledTimes(1)
  })

  it('a restore holds back everything else for the same file, the open question included', async () => {
    screenState.wide = true
    server.get['/documents'] = () => [
      doc(SCAN, 'SCAN', 'Скан.jpg', {
        mimeType: 'image/jpeg',
        deletedAt: `${year}-01-18T10:00:00.000Z`,
      }),
    ]
    renderPage(DocumentsPage, 'ADMIN')
    fireEvent.click(await screen.findByRole('button', { name: 'Архів' }))
    await openRow('Скан.jpg')
    const restore = await screen.findByTestId('document-detail-restore')
    fireEvent.click(screen.getByTestId('document-detail-hard-delete'))
    const erase = within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Видалити назавжди',
    })
    expect(erase).toBeEnabled()
    expect(erase).not.toHaveAttribute('aria-busy')
    fireEvent.click(restore)
    await waitFor(() => expect(erase).toBeDisabled())
    expect(erase).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(erase)
    expect(api.delete).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await openRow('Скан.jpg')
    expect(await screen.findByTestId('document-detail-restore')).toBeDisabled()
    expect(screen.getByTestId('document-detail-restore')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByTestId('document-detail-hard-delete')).toBeDisabled()
    await act(async () => answers[0]!.ok())
    await waitFor(() => expect(screen.getByTestId('document-detail-restore')).toBeEnabled())
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('a delete that is done is not sent again while the list still shows the row', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await menu('Резюме.pdf', 'Видалити')
    await act(async () => answers[0]!.ok())
    await menu('Резюме.pdf', 'Видалити')
    expect(api.delete).toHaveBeenCalledTimes(1)

    fireEvent.click(within(await screen.findByTestId('undo-toast')).getByRole('button'))
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    await act(async () => answers[1]!.ok())
    await menu('Резюме.pdf', 'Видалити')
    expect(api.delete).toHaveBeenCalledTimes(2)
  })

  it('a restore that is done is not sent again while the list still shows the row', async () => {
    server.get['/documents'] = () => [
      doc(SCAN, 'SCAN', 'Скан.jpg', {
        mimeType: 'image/jpeg',
        deletedAt: `${year}-01-18T10:00:00.000Z`,
      }),
    ]
    renderPage(DocumentsPage, 'ADMIN')
    fireEvent.click(await screen.findByRole('button', { name: 'Архів' }))
    await menu('Скан.jpg', 'Відновити')
    // A refusal is no restore: the next press sends it again.
    await act(async () => answers[0]!.fail(refused('ні')))
    await menu('Скан.jpg', 'Відновити')
    expect(api.post).toHaveBeenCalledTimes(2)
    await act(async () => answers[1]!.ok())
    await menu('Скан.jpg', 'Відновити')
    expect(api.post).toHaveBeenCalledTimes(2)
  })

  it('an undo pressed twice sends one restore', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await menu('Резюме.pdf', 'Видалити')
    await act(async () => answers[0]!.ok())
    const undo = within(await screen.findByTestId('undo-toast')).getByRole('button')
    act(() => {
      undo.click()
      undo.click()
    })
    await waitFor(() => expect(answers.length).toBeGreaterThan(1))
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['no answer', new Error('Network Error')],
    ['a server failure', Object.assign(new Error(''), { response: { status: 502 } })],
  ])('%s is neither a success nor a failure, and the list is read again', async (_name, error) => {
    renderPage(DocumentsPage, 'ADMIN')
    await menu('Резюме.pdf', 'Видалити')
    const before = requests('/documents').length
    await act(async () => answers[0]!.fail(error))
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Невідомо, чи зміну збережено. Перевірте документ у списку',
      ),
    )
    expect(toast.error).not.toHaveBeenCalled()
    expect(screen.queryByTestId('undo-toast')).toBeNull()
    await waitFor(() => expect(requests('/documents')).toHaveLength(before + 1))
  })
})
