/** The published terms of use and their history. The router and the query client are real. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { useSearch } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog } from '@/test/i18n'
import { expectRoutePendingPhases } from '@/test/route-pending'
import { noAnswer, refused, renderRoutes, setOnline } from './contracts-harness'
import { api, asked, resetServer, server, terms } from './tos-harness'

vi.mock('@/lib/axios', async () => ({ api: (await import('./tos-harness')).api }))

import { Route } from '../tos.index'

const show = (path = '/admin/tos', width = 1024) =>
  renderRoutes([path], width, {
    '/admin/tos': Route.options.component!,
    '/admin/tos/new': () => <p>new version page</p>,
  })
const text = () => screen.findByRole('article', { name: 'Текст умов' })
const history = () => screen.getByRole('navigation', { name: 'Історія версій' })
const item = (version: number) => screen.getByTestId(`tos-history-item-v${version}`)
const BANNER = 'Ви переглядаєте архівну версію'

beforeEach(async () => {
  vi.clearAllMocks()
  resetServer()
  Element.prototype.scrollIntoView = vi.fn()
  vi.spyOn(Route, 'useSearch').mockImplementation((() =>
    (Route.options.validateSearch as (search: unknown) => unknown)(
      useSearch({ strict: false } as never),
    )) as never)
  await loadCatalog('uk')
})
afterEach(() => setOnline(true))

describe('reading', () => {
  it('shows the active version as a formatted text, not as source, and asks once', async () => {
    await show()
    expect(await text()).toHaveTextContent('Terms Text of version 3.')
    expect(screen.getByRole('heading', { level: 2, name: 'Умови використання' })).toBeVisible()
    expect(within(await text()).getByRole('heading', { name: 'Terms' })).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()

    const meta = screen.getByTestId('tos-meta')
    expect(meta).toHaveTextContent('Версія 3АктивнаОпубліковано 12.11.2026')
    expect(screen.queryByText(BANNER)).not.toBeInTheDocument()
    expect(screen.getByTestId('publish-new-tos-button')).toHaveAttribute('href', '/admin/tos/new')
    expect(screen.getByTestId('publish-new-tos-button')).toHaveClass('h-11')
    expect(asked('/tos/versions')).toBe(1)
    expect(document.body).not.toHaveTextContent(/[·—…]/)
  })

  it('lists every version, the newest first, with its date and status; the shown one is marked', async () => {
    server.versions.reverse()
    await show()
    await text()
    const rows = within(history()).getAllByRole('link')
    expect(rows.map((row) => row.textContent)).toEqual([
      'Версія 312.11.2026Активна',
      'Версія 204.08.2026Архів',
      'Версія 120.05.2026Архів',
    ])
    expect(rows.map((row) => row.getAttribute('aria-current'))).toEqual(['page', null, null])
    const status = (row: HTMLElement) => within(row).getByText(/^(Активна|Архів)$/)
    expect(rows.map((row) => status(row).classList.contains('text-emerald-400'))).toEqual([
      true,
      false,
      false,
    ])
    expect(rows.map((row) => status(row).classList.contains('border-border'))).toEqual([
      false,
      true,
      true,
    ])
    // a narrow row takes the room from the date, never from the status
    for (const row of rows) expect(status(row)).toHaveClass('shrink-0', 'whitespace-nowrap')
  })

  it('an archived version opens by its link, is named as archived, and leads back', async () => {
    const { router } = await show()
    await text()
    const title = screen.getByRole('heading', { level: 2 })
    // The bar of the shell shows the section on a phone.
    expect(title).toHaveClass('max-sm:sr-only')
    fireEvent.click(item(2))

    expect(await screen.findByText('Text of version 2.')).toBeInTheDocument()
    expect(router.state.location.href).toBe('/admin/tos?v=2')
    expect(screen.getByRole('status')).toHaveTextContent(BANNER)
    expect(screen.getByTestId('tos-meta')).toHaveTextContent('Версія 2АрхівОпубліковано 04.08.2026')
    expect(item(2)).toHaveAttribute('aria-current', 'page')
    expect(item(3)).not.toHaveAttribute('aria-current')
    // A row at the end of a long text on a phone: the text it opened starts at the top.
    expect(vi.mocked(title.scrollIntoView)).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' })

    fireEvent.click(screen.getByTestId('back-to-active-tos'))
    expect(await screen.findByText('Text of version 3.')).toBeInTheDocument()
    expect(router.state.location.href).toBe('/admin/tos')
    expect(screen.queryByText(BANNER)).not.toBeInTheDocument()
    expect(title).toHaveFocus()
    // the page puts the focus on it, the Tab key does not stop there
    expect(title).toHaveAttribute('tabindex', '-1')
    expect(asked('/tos/versions')).toBe(1)
  })

  it('a link to an archived version opens it at once', async () => {
    await show('/admin/tos?v=1')
    expect(await text()).toHaveTextContent('Text of version 1.')
  })

  it.each(['?v=3', '?v=99', '?v=bogus'])(
    '%s is no archived version: the active one, no banner',
    async (search) => {
      await show(`/admin/tos${search}`)
      expect(await text()).toHaveTextContent('Text of version 3.')
      expect(screen.queryByText(BANNER)).not.toBeInTheDocument()
      expect(item(3)).toHaveAttribute('aria-current', 'page')
    },
  )

  it.each([
    [1024, 'after'],
    [768, 'before'],
    [375, 'after'],
  ])('at %i px the history is read %s the text', async (width, place) => {
    await show('/admin/tos', width)
    const article = await text()
    const follows = article.compareDocumentPosition(history()) & Node.DOCUMENT_POSITION_FOLLOWING
    expect(follows ? 'after' : 'before').toBe(place)
  })

  it.each([
    [375, true],
    [768, false],
  ])('at %i px the new version stands in the line of the shown one: %s', async (width, inLine) => {
    await show('/admin/tos', width)
    await text()
    const line = within(screen.getByTestId('tos-line'))
    expect(line.queryAllByTestId('publish-new-tos-button')).toHaveLength(inLine ? 1 : 0)
    expect(screen.getAllByTestId('publish-new-tos-button')).toHaveLength(1)
  })

  it('on a phone the new version is a named icon button', async () => {
    await show('/admin/tos', 375)
    await text()
    const add = screen.getByRole('link', { name: 'Нова версія умов' })
    expect(add).toHaveAttribute('href', '/admin/tos/new')
    expect(add).toHaveTextContent('')
    expect(add).toHaveClass('h-11', 'w-11')
  })
})

describe('without the versions', () => {
  it('shows no skeleton before the pending delay, then the skeleton; the title stays', async () => {
    api.get.mockReturnValue(new Promise(() => {}))
    await show()
    await expectRoutePendingPhases()
    expect(screen.getByRole('heading', { level: 2, name: 'Умови використання' })).toBeVisible()
  })

  it('before the first version offers to create it, once', async () => {
    server.versions = []
    await show()
    expect(await screen.findByText('Активної версії ще немає')).toBeInTheDocument()
    expect(screen.getByText('Створіть першу версію умов використання.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Створити першу версію' })).toHaveAttribute(
      'href',
      '/admin/tos/new',
    )
    expect(screen.queryByTestId('publish-new-tos-button')).not.toBeInTheDocument()
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
  })

  it('archived versions stay readable when none is active', async () => {
    server.versions = [terms({ isActive: false })]
    await show()
    expect(await screen.findByText('Активної версії ще немає')).toBeInTheDocument()
    fireEvent.click(item(3))
    expect(await text()).toHaveTextContent('Text of version 3.')
  })

  it.each([
    [1024, 1],
    [375, 0],
  ])('a failed load is no empty page and loads again on request (%i px)', async (width, links) => {
    api.get.mockRejectedValueOnce(refused(500))
    await show('/admin/tos', width)
    const failed = await screen.findByTestId('load-failed')
    expect(failed).toHaveTextContent('Не вдалося завантажити умови')
    expect(screen.queryByText('Активної версії ще немає')).not.toBeInTheDocument()
    expect(screen.queryAllByTestId('publish-new-tos-button')).toHaveLength(links)
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(await text()).toHaveTextContent('Text of version 3.')
  })

  it('another try keeps the failure and the focus on the screen until there is an answer', async () => {
    api.get.mockRejectedValueOnce(refused(500))
    await show()
    await screen.findByTestId('load-failed')
    let answer = (_: unknown) => {}
    api.get.mockReturnValue(new Promise((done) => (answer = done)))
    const retry = screen.getByRole('button', { name: 'Повторити' })
    retry.focus()
    fireEvent.click(retry)
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
    expect(screen.getByTestId('load-failed')).toBeInTheDocument()
    expect(retry).toHaveFocus()
    await act(async () => answer({ data: server.versions }))
    expect(await text()).toHaveTextContent('Text of version 3.')
  })

  it('opened offline says so at once, and loads when the connection returns', async () => {
    setOnline(false)
    api.get.mockRejectedValue(noAnswer())
    await show()
    expect(await screen.findByTestId('load-failed')).toBeInTheDocument()
    api.get.mockResolvedValue({ data: server.versions })
    act(() => setOnline(true))
    expect(await text()).toHaveTextContent('Text of version 3.')
  })

  it('a failed refresh keeps the text and says that it may be old', async () => {
    const { client } = await show()
    await text()
    api.get.mockRejectedValueOnce(refused(500))
    await act(() => client.refetchQueries({ queryKey: ['tos-versions-all'] }))
    expect(await screen.findByTestId('stale-notice')).toBeInTheDocument()
    expect(await text()).toHaveTextContent('Text of version 3.')
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(screen.queryByTestId('stale-notice')).not.toBeInTheDocument())
  })
})

it('speaks English', async () => {
  await loadCatalog('en')
  await show('/admin/tos?v=2')
  expect(await screen.findByRole('article', { name: 'Terms text' })).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('You are viewing an archived version')
  expect(screen.getByTestId('back-to-active-tos')).toHaveTextContent('Back to the active version')
  expect(screen.getByRole('navigation', { name: 'Version history' })).toHaveTextContent('Archived')
})
