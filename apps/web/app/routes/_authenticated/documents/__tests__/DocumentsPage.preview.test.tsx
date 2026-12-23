import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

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
    expect(rowOf(body, 'Дата')!.textContent).toBe(`17.01.${year}`)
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

  it('reads a PDF once: the preview, «Скачати» and «Відкрити» share it', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Резюме.pdf')
    expect(await screen.findByTestId('document-detail-download')).toBeDisabled()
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
  it('draws an image from its view link and asks for the file only on «Скачати»', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Паспорт.jpg')
    const image = await screen.findByRole('img', { name: 'Попередній перегляд: Паспорт.jpg' })
    expect(image).toHaveAttribute('src', 'https://s3.test/scan-view')
    // Without it the service worker cannot read `no-store` and would keep a passport on the device.
    expect(image).toHaveAttribute('crossorigin', 'anonymous')
    expect(screen.getByRole('link', { name: 'Відкрити' })).toHaveAttribute(
      'href',
      'https://s3.test/scan-view',
    )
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
    await openRow('Трудовий договір 7')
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

  it('opens an invoice without a transaction as an ordinary file', async () => {
    server.get['/documents'] = () => [doc(CV, 'INVOICE', 'Рахунок.pdf')]
    renderPage(DocumentsPage, 'ADMIN')
    await openRow('Рахунок.pdf')
    expect(await panel()).toBeInTheDocument()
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
    expect(await screen.findByTestId('document-pdf-preview-error')).toBeInTheDocument()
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
    await user.click(screen.getByRole('button', { name: 'Закрити' }))
    await waitFor(() => expect(screen.queryByTestId('document-detail')).toBeNull())
    expect(screen.getByRole('button', { name: 'Резюме.pdf' })).not.toHaveAttribute('aria-current')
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
    await openRow('Трудовий договір 7')
    expect(screen.queryByRole('link', { name: 'Відкрити' })).toBeNull()
    expect(screen.getByTestId('document-detail-download')).toBeDisabled()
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
    await menu('Резюме.pdf', 'Скачати')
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
    await menu('Трудовий договір 7', 'Скачати')
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1))
    const link = click.mock.contexts[0] as HTMLAnchorElement
    expect([link.href, link.download]).toEqual(['blob:test/1', 'Трудовий договір 7'])
    expect(openWindow).not.toHaveBeenCalled()
  })

  it('reports a failed download', async () => {
    server.get[`/documents/${CV}/download`] = () => {
      throw new Error('')
    }
    renderPage(DocumentsPage, 'ADMIN')
    await menu('Резюме.pdf', 'Скачати')
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося скачати файл. Спробуйте ще раз'),
    )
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
    api.delete.mockRejectedValue(new Error('Документ заблоковано'))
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

  it('offers both in the preview, and no download', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await openArchive()
    await openRow('Скан.jpg')
    expect(rowOf(await panel(), 'Статус')).toHaveTextContent('Видалено')
    expect(screen.queryByTestId('document-detail-delete')).toBeNull()
    fireEvent.click(screen.getByTestId('document-detail-hard-delete'))
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    fireEvent.click(await screen.findByTestId('document-detail-restore'))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(`/documents/${SCAN}/restore`))
  })
})
