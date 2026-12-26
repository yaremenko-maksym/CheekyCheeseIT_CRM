/** The press that opened the question may be the first of a double one, on a phone too. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { UserProfileDto } from '@crm/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/lib/double-press', () => ({ DOUBLE_PRESS_MS: 500 }))
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(), delete: vi.fn() } }))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useBlocker: () => ({ status: 'idle' }),
}))

import { api } from '@/lib/axios'
import { dropWrite } from '@/lib/user-writes'
import { ArchiveUserConfirmDialog } from '../ArchiveUserConfirmDialog'

const HR = { id: 'u-1', role: 'HR', displayName: 'Ірина Мельник' } as UserProfileDto
const realMatchMedia = window.matchMedia
const submit = () => screen.getByTestId('archive-confirm-submit')
const PLAIN = { type: 'user', role: 'HR', teamsCount: 0, pendingTransactions: [] }
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nTestProvider>
        <ArchiveUserConfirmDialog
          user={HR}
          canRestore={() => true}
          onClose={onClose}
          onReopen={vi.fn()}
        />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
const onClose = vi.fn()
let now = 10_000

function press(target: Element) {
  fireEvent.pointerDown(target)
  fireEvent.click(target)
}

describe.each([
  ['a phone', false],
  ['a desktop', true],
])('the question on %s', (_name, wide) => {
  beforeEach(async () => {
    dropWrite('archive-u-1')
    now = 10_000
    onClose.mockClear()
    vi.mocked(api.get).mockReset()
    vi.mocked(api.get).mockResolvedValue({
      data: PLAIN,
    })
    vi.mocked(api.delete).mockReset()
    vi.mocked(api.delete).mockResolvedValue({ data: {} })
    window.matchMedia = ((media: string) => ({
      matches: wide && media.includes('min-width'),
      media,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia
    await loadCatalog('uk')
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    show()
    await screen.findByTestId('archive-plain-confirm')
  })
  afterEach(() => {
    window.matchMedia = realMatchMedia
    vi.restoreAllMocks()
  })

  it('archives nobody in its first half second, then takes the press', async () => {
    now += 499
    press(submit())
    // The impact is asked for again before the request goes.
    await act(() => new Promise((done) => setTimeout(done, 30)))
    expect(api.delete).not.toHaveBeenCalled()
    now += 1
    press(submit())
    await waitFor(() => expect(api.delete).toHaveBeenCalledOnce())
  })

  it('a second press beside the question leaves the next one to its button', async () => {
    // eslint-disable-next-line testing-library/no-node-access -- what lies beside the sheet has no role
    const beside = screen.getByRole('alertdialog').parentElement!
    now += 250
    press(beside)
    await act(() => new Promise((done) => setTimeout(done, 30)))
    expect(onClose).not.toHaveBeenCalled()
    now += 600
    press(submit())
    expect(onClose).not.toHaveBeenCalled()
    await waitFor(() => expect(api.delete).toHaveBeenCalledOnce())
  })

  it('counts the half second from the consequences when they come late', async () => {
    let late!: (answer: unknown) => void
    vi.mocked(api.get).mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
    dropWrite('archive-u-1')
    cleanup()
    show()
    await screen.findByTestId('archive-impact-loading')
    now += 2_000
    await act(async () => late({ data: PLAIN }))
    await screen.findByTestId('archive-plain-confirm')
    now += 499
    press(submit())
    await act(() => new Promise((done) => setTimeout(done, 30)))
    expect(api.delete).not.toHaveBeenCalled()
    now += 1
    press(submit())
    await waitFor(() => expect(api.delete).toHaveBeenCalledOnce())
  })
})
