import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const params = vi.hoisted(() => ({ id: '' }))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (opts: Record<string, unknown>) => ({ ...opts, useParams: () => params }),
}))

import { Route } from '../contract.v.$id'

const Page = (Route as unknown as { component: () => ReactNode }).component
const ID = '3f0f7c52-5d0a-4f0e-9a51-0d5f3f1f7a10'
const SIGNED = { signed: true, contractNumber: 'CHK-7F3A9C', signedOn: '2027-01-01' }

const fetchMock = vi.fn<typeof fetch>()
const answer = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status })

function show() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nTestProvider>
        <Page />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
}

beforeEach(async () => {
  params.id = ID
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  await loadCatalog('uk')
})
afterEach(() => vi.unstubAllGlobals())

describe('public contract check page', () => {
  it('announces the check while it runs, under one h1', () => {
    fetchMock.mockReturnValue(new Promise(() => {}))
    show()
    expect(screen.getByRole('status')).toHaveTextContent('Перевіряємо контракт')
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Перевірка контракту')
  })

  it.each([
    ['uk', 'Контракт підписано', '1 січня 2027'],
    ['en', 'Contract signed', '1 January 2027'],
  ] as const)('shows the number and the day of signing in %s', async (locale, title, day) => {
    await loadCatalog(locale)
    fetchMock.mockResolvedValue(answer(200, SIGNED))
    show()

    const signed = await screen.findByTestId('contract-verify-signed')
    expect(within(screen.getByRole('status')).getByRole('heading', { name: title })).toBeVisible()
    expect(within(signed).getByText('CHK-7F3A9C')).toBeVisible()
    expect(signed).toHaveTextContent(day)
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`/contracts/verify/${ID}$`)),
      { credentials: 'omit' },
    )
  })

  it.each([
    ['an unknown id', ID, 404],
    ['a malformed id', 'a b?c', 400],
  ])('shows the same neutral page for %s, with nothing to retry', async (_case, id, status) => {
    params.id = id
    fetchMock.mockResolvedValue(answer(status))
    show()

    await screen.findByTestId('contract-verify-not-found')
    expect(screen.getByRole('status')).toHaveTextContent(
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
    ['a lost connection', () => Promise.reject(new TypeError('Failed to fetch'))],
    [
      'an answer of another shape',
      () => Promise.resolve(answer(200, { ...SIGNED, signedTypedName: 'Test Person' })),
    ],
  ])('says that the check failed after %s, and retries', async (_case, respond) => {
    fetchMock.mockImplementationOnce(respond).mockResolvedValue(answer(200, SIGNED))
    show()

    const failed = await screen.findByTestId('contract-verify-failed')
    expect(failed).toHaveTextContent('Не вдалося перевірити контракт')
    expect(screen.queryByTestId('contract-verify-not-found')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Спробувати ще раз' }))
    expect(screen.getByRole('main')).toHaveFocus()
    expect(await screen.findByTestId('contract-verify-signed')).toBeVisible()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
