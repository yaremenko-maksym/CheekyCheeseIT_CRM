/**
 * The classes that carry something: a held button, a target of 44 px, a long name that wraps, a text
 * that is hidden. No browser check sees each of them, so a lost one has to fail here.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { api, doc, renderPage, screenState, server } from './page-harness'

vi.mock('@/lib/axios', async () => ({ api: (await import('./page-harness')).api }))
vi.mock('@/hooks/use-device-class', async () => {
  const { screenState: state } = await import('./page-harness')
  return { useDeviceClass: () => state.device, useMediaQuery: () => false }
})
vi.mock('@tanstack/react-router', () => ({
  useBlocker: () => ({ status: 'idle' }),
  Link: ({ to, ...rest }: { to: string; className?: string }) => <a href={to} {...rest} />,
}))

import { DocumentsPager } from '../components/DocumentsPager'
import { MoreRowsLoading } from '../components/DocumentsTouchList'
import { DocumentsPage } from '../DocumentsPage'

const WRAPS = '[overflow-wrap:anywhere]'
const FINGER = 'pointer-coarse:min-h-11'

beforeEach(async () => {
  await loadCatalog('uk')
  screenState.device = 'desktop'
  api.get.mockClear()
  server.get = {
    '/documents': () => [
      doc('con', 'CONTRACT', 'Договір.pdf', {
        ownerId: 'u1',
        statusBadge: { kind: 'contract', state: 'signed' },
      }),
      doc('cv', 'RESUME', 'Резюме.pdf'),
    ],
    '/users': () => [{ id: 'u1', displayName: 'Марта Демо', email: 'marta@example.com' }],
    '/projects': () => [{ id: 'p1', name: 'Платформа курсів', domain: 'courses.example' }],
    '/documents/cv/download': () => new Promise(() => {}),
  }
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => {})),
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const row = async (name: string) => {
  const title = await screen.findByRole('button', { name })
  // eslint-disable-next-line testing-library/no-node-access -- the cells of the row of this name
  return { title, line: title.closest<HTMLElement>('[data-doc-id]')! }
}

it('desktop: names wrap, figures do not, the size gives way, the title is for a reader only', async () => {
  renderPage(DocumentsPage, 'ADMIN')
  const { title, line } = await row('Договір.pdf')
  expect(title).toHaveClass(WRAPS, 'focus-visible:ring-2')
  const cells = within(line).getAllByRole('cell')
  expect(cells[1]).toHaveTextContent('Марта Демо')
  expect(cells[1]).toHaveClass(WRAPS)
  expect(cells[2]).toHaveClass('whitespace-nowrap')
  expect(cells[3]).toHaveClass('hidden', '@min-[900px]:table-cell')
  expect(within(line).getByText('Підписано')).toHaveClass('whitespace-nowrap')
  expect(within(line).getByTestId('document-row-menu')).toHaveClass('focus-visible:ring-2')
  expect(screen.getByRole('heading', { level: 1 })).toHaveClass('sr-only')
})

it('touch: a row is 68 px high, its name wraps, the title is for a reader only', async () => {
  screenState.device = 'tablet'
  renderPage(DocumentsPage, 'ADMIN')
  const { title, line } = await row('Договір.pdf')
  expect(title).toHaveClass(WRAPS)
  expect(line).toHaveClass('min-h-17')
  expect(screen.getByRole('heading', { level: 1 })).toHaveClass('sr-only')
})

it('touch: the search and the filters have the outline of a field', async () => {
  screenState.device = 'tablet'
  renderPage(DocumentsPage, 'ADMIN')
  await row('Договір.pdf')
  for (const name of ['search', 'category-filter', 'archive', 'sort'])
    expect(screen.getByTestId(`documents-${name}`)).toHaveClass('border-input-border')
})

it('every item of the row menu is 44 px under a finger', async () => {
  renderPage(DocumentsPage, 'ADMIN')
  const { line } = await row('Резюме.pdf')
  const user = userEvent.setup({ pointerEventsCheck: 0 })
  await user.click(within(line).getByTestId('document-row-menu'))
  const items = await screen.findAllByRole('menuitem')
  expect(items.length).toBeGreaterThan(1)
  for (const item of items) expect(item).toHaveClass(FINGER)
})

it('the preview: every action is 44 px, and a held download looks held', async () => {
  renderPage(DocumentsPage, 'ADMIN')
  fireEvent.click((await row('Резюме.pdf')).title)
  const download = await screen.findByTestId('document-detail-download')
  expect(download).toHaveClass('aria-disabled:cursor-not-allowed', 'aria-disabled:opacity-50')
  expect(download).not.toHaveClass('aria-disabled:pointer-events-none')
  for (const button of [download, screen.getByRole('button', { name: 'Видалити' })])
    expect(button).toHaveClass('h-11')
})

it('the preview: the links to a person and a project are 44 px under a finger', async () => {
  server.get['/documents'] = () => [doc('cv', 'RESUME', 'Резюме.pdf', { projectId: 'p1' })]
  server.get['/projects/p1'] = () => ({ name: 'Платформа курсів' })
  renderPage(DocumentsPage, 'ADMIN')
  fireEvent.click(await screen.findByRole('button', { name: 'Резюме.pdf' }))
  for (const id of ['document-detail-uploader-link', 'document-detail-project-link'])
    expect(await screen.findByTestId(id)).toHaveClass(FINGER)
})

it('the pages left out keep a gap of 32 px, under a finger too', () => {
  render(<DocumentsPager page={5} pages={9} totalItems={450} onPage={vi.fn()} />, {
    wrapper: I18nTestProvider,
  })
  // eslint-disable-next-line testing-library/no-node-access -- a gap is hidden and has no role
  const gaps = [...document.querySelectorAll('span[aria-hidden]')]
  expect(gaps).toHaveLength(2)
  for (const gap of gaps) expect(gap).toHaveClass('min-w-8', 'pointer-coarse:min-w-8')
})

it('touch: the rows on their way are named for a reader', () => {
  // On its own: `act` never leaves the transition that shows it on the screen.
  render(<MoreRowsLoading />, { wrapper: I18nTestProvider })
  expect(screen.getByRole('status')).toHaveAccessibleName('Завантаження ще документів')
})

it('nothing to show: the way out is 44 px', async () => {
  server.get['/documents'] = () => []
  renderPage(DocumentsPage, 'ADMIN', { category: 'RECEIPT' })
  expect(await screen.findByRole('link', { name: 'Перейти до Фінансів' })).toHaveClass('min-h-11')
})

it('a failed load: another try is 44 px', async () => {
  server.get['/documents'] = () => Promise.reject(new Error('down'))
  renderPage(DocumentsPage, 'ADMIN')
  expect(await screen.findByRole('button', { name: 'Повторити' })).toHaveClass('h-11')
})

it('the form of a new file: its buttons, fields and options are big enough for a finger', async () => {
  renderPage(DocumentsPage, 'ADMIN')
  await row('Резюме.pdf')
  const file = new File(['%PDF'], 'Резюме.pdf', { type: 'application/pdf' })
  fireEvent.change(screen.getByTestId('upload-file-input'), { target: { files: [file] } })
  const form = await screen.findByRole('dialog', { name: 'Новий файл' })
  for (const name of ['Додати', 'Скасувати'])
    expect(within(form).getByRole('button', { name })).toHaveClass('h-11')
  fireEvent.click(within(form).getByRole('radio', { name: 'Договір' }))
  for (const [id, height] of [
    ['upload-project', 'h-12'],
    ['upload-owner', 'min-h-12'],
  ] as const) {
    const field = await screen.findByTestId(id)
    expect(field).toHaveClass(height)
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    await user.click(field)
    const options = await screen.findAllByRole('option')
    expect(options.at(-1)).toHaveClass(FINGER)
    await user.click(options.at(-1)!)
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull())
  }
})
