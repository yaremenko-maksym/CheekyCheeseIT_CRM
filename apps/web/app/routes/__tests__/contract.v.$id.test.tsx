import type { ReactNode } from 'react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const params = vi.hoisted(() => ({ id: '' }))
const registered = vi.hoisted(() => ({ path: '' }))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: (path: string) => (opts: Record<string, unknown>) => {
    registered.path = path
    return { ...opts, useParams: () => params }
  },
}))

import { Route } from '../contract.v.$id'

const Page = (Route as unknown as { component: () => ReactNode }).component
const ID = '3f0f7c52-5d0a-4f0e-9a51-0d5f3f1f7a10'
const SIGNED = { signed: true, contractNumber: 'CHK-7F3A9C', signedOn: '2026-12-31' }

const fetchMock = vi.fn<typeof fetch>()
const answer = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status })

function show() {
  const client = new QueryClient()
  const page = () => (
    <QueryClientProvider client={client}>
      <I18nTestProvider>
        <Page />
      </I18nTestProvider>
    </QueryClientProvider>
  )
  const view = render(page())
  return { client, unmount: view.unmount, rerender: () => view.rerender(page()) }
}

beforeEach(async () => {
  params.id = ID
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  await loadCatalog('uk')
})
afterEach(() => {
  vi.useRealTimers()
  onlineManager.setOnline(true)
  vi.unstubAllGlobals()
})

describe('public contract check page', () => {
  it('lives at the path that is printed on the contracts', () => {
    expect(registered.path).toBe('/contract/v/$id')
  })

  it('announces the check while it runs, under one h1', () => {
    fetchMock.mockReturnValue(new Promise(() => {}))
    show()
    expect(screen.getByRole('status')).toHaveTextContent('Перевіряємо контракт')
    expect(screen.getByTestId('contract-verify-loading')).toBeVisible()
    // It takes the focus from the code only, never from the Tab key.
    expect(screen.getByRole('main')).toHaveAttribute('tabindex', '-1')
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Перевірка контракту')
  })

  it.each([
    ['uk', 'Контракт підписано', '31 грудня 2026'],
    ['en', 'Contract signed', '31 December 2026'],
  ] as const)('shows the number and the day of signing in %s', async (locale, title, day) => {
    await loadCatalog(locale)
    fetchMock.mockResolvedValue(answer(200, SIGNED))
    show()

    const signed = await screen.findByTestId('contract-verify-signed')
    expect(within(signed).getByRole('heading', { name: title })).toBeVisible()
    expect(screen.getByRole('status')).toHaveTextContent(title)
    expect(within(signed).getByText('CHK-7F3A9C')).toBeVisible()
    expect(signed).toHaveTextContent(day)
    expect(fetchMock).toHaveBeenCalledWith(`http://localhost:3001/api/contracts/verify/${ID}`, {
      credentials: 'omit',
    })
  })

  it.each([
    ['an unknown id', ID, 404],
    ['a malformed id', 'a b?c', 400],
  ])('shows the same neutral page for %s, with nothing to retry', async (_case, id, status) => {
    params.id = id
    fetchMock.mockResolvedValue(answer(status))
    show()

    const notFound = await screen.findByTestId('contract-verify-not-found')
    expect(screen.getByRole('status')).toHaveTextContent('Контракт не знайдено')
    expect(notFound).toHaveTextContent(
      'Контракт не знайденоПеревірте посилання або відскануйте QR-код ще раз.',
    )
    expect(screen.queryByRole('button')).toBeNull()
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(
      new RegExp(`/verify/${encodeURIComponent(id)}$`),
    )
  })

  it.each([
    ['the rate limit', () => Promise.resolve(answer(429))],
    ['a server error', () => Promise.resolve(answer(500))],
    ['an error whose body reads as a contract', () => Promise.resolve(answer(503, SIGNED))],
    ['a lost connection', () => Promise.reject(new TypeError('Failed to fetch'))],
    [
      'an answer of another shape',
      () => Promise.resolve(answer(200, { ...SIGNED, signedTypedName: 'Test Person' })),
    ],
    ['an empty object', () => Promise.resolve(answer(200))],
    ['an answer of null', () => Promise.resolve(answer(200, null))],
    ['an answer that is no JSON', () => Promise.resolve(new Response('<!doctype html>'))],
  ])('says that the check failed after %s, and retries', async (_case, respond) => {
    fetchMock.mockImplementationOnce(respond).mockResolvedValue(answer(200, SIGNED))
    show()

    const failed = await screen.findByTestId('contract-verify-failed')
    expect(failed).toHaveTextContent(
      'Не вдалося перевірити контрактСпробуйте ще раз трохи пізніше.',
    )
    expect(screen.getByRole('status')).toHaveTextContent('Не вдалося перевірити контракт')
    expect(screen.queryByTestId('contract-verify-not-found')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByTestId('contract-verify-signed')).toBeVisible()
    expect(screen.getByRole('main')).toHaveFocus()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('keeps the card, the button and its focus while a retry runs, and sends it once', async () => {
    let finish = (_response: Response) => {}
    fetchMock
      .mockResolvedValueOnce(answer(500))
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    show()
    const card = await screen.findByTestId('contract-verify-failed')
    const button = screen.getByRole('button', { name: 'Повторити' })
    button.focus()
    expect(within(button).queryByTestId('contract-verify-spinner')).toBeNull()

    fireEvent.click(button)
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
    expect(within(button).getByTestId('contract-verify-spinner')).toBeVisible()
    fireEvent.click(button)

    expect(screen.getByTestId('contract-verify-failed')).toBe(card)
    expect(screen.getByRole('button', { name: 'Повторити' })).toBe(button)
    expect(button).toHaveFocus()
    expect(screen.getByRole('status')).toHaveTextContent('Перевіряємо контракт')
    expect(screen.queryByTestId('contract-verify-loading')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(2)

    finish(answer(429))
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
    expect(within(button).queryByTestId('contract-verify-spinner')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('Не вдалося перевірити контракт')
    expect(button).toHaveFocus()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('asks again for another id and never shows the contract of the first one', async () => {
    const other = '9b1f6f7e-7a53-4c1e-8f43-0a6f5a0c2b11'
    fetchMock
      .mockResolvedValueOnce(answer(200, SIGNED))
      .mockResolvedValueOnce(answer(200, { ...SIGNED, contractNumber: 'CHK-0000BB' }))
    const { client, rerender } = show()
    await screen.findByText('CHK-7F3A9C')
    // Under a name of its own: the client is shared with every other query of the app.
    expect(client.getQueryData(['contract-verify', ID])).toEqual(SIGNED)

    params.id = other
    rerender()

    expect(screen.queryByText('CHK-7F3A9C')).toBeNull()
    expect(screen.getByTestId('contract-verify-loading')).toBeVisible()
    expect(await screen.findByText('CHK-0000BB')).toBeVisible()
    expect(String(fetchMock.mock.calls[1]![0])).toContain(other)
  })

  it('says offline that the check failed, and does not wait for the network', async () => {
    onlineManager.setOnline(false)
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    show()
    expect(await screen.findByTestId('contract-verify-failed')).toBeVisible()
  })

  it('sends a retry once also after an answer that was there before', async () => {
    fetchMock
      .mockResolvedValueOnce(answer(200, SIGNED))
      .mockResolvedValueOnce(answer(500))
      .mockReturnValue(new Promise(() => {}))
    const { client } = show()
    await screen.findByTestId('contract-verify-signed')
    void client.invalidateQueries()
    await screen.findByTestId('contract-verify-failed')

    const button = screen.getByRole('button', { name: 'Повторити' })
    fireEvent.click(button)
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
    fireEvent.click(button)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3))
  })

  it('takes an answer that comes after the page is closed', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    let finish = (_response: Response) => {}
    fetchMock
      .mockResolvedValueOnce(answer(500))
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    const { client, unmount } = show()
    fireEvent.click(await screen.findByRole('button', { name: 'Повторити' }))
    unmount()

    finish(answer(200, SIGNED))
    await waitFor(() => expect(client.getQueryData(['contract-verify', ID])).toEqual(SIGNED))
    await new Promise((resolve) => setTimeout(resolve, 0))
    process.off('unhandledRejection', unhandled)
    expect(unhandled).not.toHaveBeenCalled()
  })

  // Local parts of the date: the line shows the clock of the reader, whatever zone runs the test.
  it.each([
    ['uk', 'CheekyCheeseIT CRM31 груд. 2026 р., 23:40'],
    ['en', 'CheekyCheeseIT CRM31 Dec 2026, 23:40'],
  ] as const)(
    'ends with the product name and the time of the answer in %s',
    async (locale, line) => {
      await loadCatalog(locale)
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 31, 23, 39) })
      let finish = (_response: Response) => {}
      fetchMock.mockReturnValue(new Promise((resolve) => (finish = resolve)))
      const { rerender } = show()
      const foot = screen.getByRole('contentinfo')
      expect(foot).toHaveAttribute('data-pending')

      vi.setSystemTime(new Date(2026, 11, 31, 23, 40))
      finish(answer(200, SIGNED))
      await screen.findByTestId('contract-verify-signed')
      expect(foot).toHaveTextContent(line)
      expect(foot).not.toHaveAttribute('data-pending')

      // It is the time of the answer, not of the render.
      vi.setSystemTime(new Date(2027, 0, 1, 8, 15))
      rerender()
      expect(foot).toHaveTextContent(line)
    },
  )

  it('shows the time of a failed check until a retry is answered', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 31, 10, 0) })
    let finish = (_response: Response) => {}
    fetchMock
      .mockResolvedValueOnce(answer(500))
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      .mockResolvedValueOnce(answer(404))
    show()
    const foot = screen.getByRole('contentinfo')
    const button = await screen.findByRole('button', { name: 'Повторити' })
    expect(foot).toHaveTextContent('10:00')

    vi.setSystemTime(new Date(2026, 11, 31, 10, 5))
    fireEvent.click(button)
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
    expect(foot).toHaveTextContent('10:00')
    expect(foot).not.toHaveAttribute('data-pending')

    finish(answer(429))
    await waitFor(() => expect(foot).toHaveTextContent('10:05'))

    vi.setSystemTime(new Date(2026, 11, 31, 10, 7))
    fireEvent.click(button)
    await screen.findByTestId('contract-verify-not-found')
    expect(foot).toHaveTextContent('10:07')
  })
})
