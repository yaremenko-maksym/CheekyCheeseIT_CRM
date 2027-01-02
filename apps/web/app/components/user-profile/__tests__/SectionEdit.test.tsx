/** «Змінити» of a profile section: which form it opens, and where the user form starts. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UserProfileDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { SectionEdit } from '../SectionEdit'

const { http } = vi.hoisted(() => ({ http: { get: vi.fn(), patch: vi.fn() } }))
vi.mock('@/lib/axios', () => ({ api: http }))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'admin-1', role: 'ADMIN' } }),
  isStillSignedInAs: vi.fn(),
}))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useBlocker: () => ({ status: 'idle' }),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children?: React.ReactNode }) => <a href="#link">{children}</a>,
}))

const setWidth = (width: number) =>
  (
    window as unknown as { happyDOM: { setViewport(v: { width: number }): void } }
  ).happyDOM.setViewport({ width })

const OLEH = {
  id: 'u1',
  email: 'oleh@example.com',
  displayName: 'Олег Ткач',
  role: 'JUNIOR',
  telegram: null,
  phone: null,
  techStack: [],
  technicalRoles: [],
  seniorSharePercent: 26,
  archivedAt: null,
  paymentMethod: 'USDT_ERC20',
  walletUsdtErc20: `0x${'a'.repeat(40)}`,
  monthlySalary: 900,
  salaryCurrency: 'USD',
} as unknown as UserProfileDto

const show = (ui: React.ReactElement) =>
  render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    ),
  })

const scrolled = vi.fn()
/** The first control of a group. */
const first = (group: 'work' | 'money' | 'requisites') =>
  ({
    work: () => screen.getByPlaceholderText('Почніть вводити: React, Node.js'),
    money: () => screen.getByLabelText(/^Сума/),
    requisites: () => screen.getByRole('radio', { name: 'USDT ERC-20' }),
  })[group]()

beforeEach(async () => {
  setWidth(1280)
  scrolled.mockReset()
  Element.prototype.scrollIntoView = function (how) {
    scrolled((this as HTMLElement).dataset.group, how)
  }
  http.get.mockReset().mockImplementation((url: string) =>
    url === '/users/u1'
      ? Promise.resolve({ data: { user: OLEH } })
      : url === '/finance/exchange-rate'
        ? Promise.resolve({
            data: { usdUah: '40', usdtUah: '40', eurUah: '44', date: '20261222' },
          })
        : Promise.resolve({ data: [] }),
  )
  await loadCatalog('uk')
})

describe('SectionEdit', () => {
  it.each([
    ['contacts', 'Змінити контакти', 'Контакти'],
    ['work', 'Змінити дані про роботу', 'Робота'],
    ['requisites', 'Змінити реквізити', 'Реквізити для виплат'],
  ] as const)('the owner edits %s alone', async (group, name, title) => {
    show(<SectionEdit user={OLEH} group={group as 'contacts'} self />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name }))
    expect(screen.getByRole('dialog', { name: /Редагувати свій профіль/ })).toHaveTextContent(title)
    expect(screen.getByTestId('section-edit-save')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole('button', { name })).toHaveFocus())
  })

  it.each([
    ['work', 'Змінити дані про роботу'],
    ['money', 'Змінити умови оплати'],
    ['requisites', 'Змінити реквізити'],
  ] as const)('an ADMIN gets the user form at %s', async (group, name) => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    show(<SectionEdit user={OLEH} group={group} />)
    await userEvent.click(screen.getByRole('button', { name }))
    await waitFor(() => expect(scrolled).toHaveBeenLastCalledWith(group, { block: 'start' }))
    // Once, with the whole profile there: before that the groups still move.
    expect(scrolled).toHaveBeenCalledTimes(1)
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true })
    focus.mockRestore()
    expect(screen.getByRole('dialog', { name: /Редагувати користувача/ })).toBeInTheDocument()
    expect(first(group)).toHaveFocus()
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('somebody else’s name is not offered by the browser', async () => {
    show(<SectionEdit user={OLEH} group="work" />)
    await userEvent.click(screen.getByRole('button', { name: 'Змінити дані про роботу' }))
    expect(await screen.findByTestId('user-dialog-name')).toHaveAttribute('autocomplete', 'off')
  })

  it.each([1280, 375])('a form closed before it scrolled breaks nothing (%s)', async (width) => {
    setWidth(width)
    const later: FrameRequestCallback[] = []
    const frame = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((run) => later.push(run))
    const view = show(<SectionEdit user={OLEH} group="money" />)
    fireEvent.click(screen.getByRole('button', { name: 'Змінити умови оплати' }))
    await waitFor(() => expect(later).not.toHaveLength(0))
    await screen.findByLabelText(/^Сума/)
    view.unmount()
    frame.mockRestore()
    expect(() => later.forEach((run) => run(0))).not.toThrow()
    expect(scrolled).not.toHaveBeenCalled()
  })

  it('typed before the whole profile came: the form stays where the person types', async () => {
    let answer!: (value: unknown) => void
    const soon = http.get.getMockImplementation() as (url: string) => Promise<unknown>
    http.get.mockImplementation((url: string) =>
      url === '/users/u1' ? new Promise((resolve) => (answer = resolve)) : soon(url),
    )
    show(<SectionEdit user={OLEH} group="money" />)
    await userEvent.click(screen.getByRole('button', { name: 'Змінити умови оплати' }))
    const name = await screen.findByTestId('user-dialog-name')
    await userEvent.type(name, 'енко')
    await act(async () => answer({ data: { user: OLEH } }))
    await screen.findByLabelText(/^Сума/)
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(scrolled).not.toHaveBeenCalled()
    expect(name).toHaveFocus()
    expect(name).toHaveValue('Олег Ткаченко')
  })

  it('on a phone the form scrolls there and opens no keyboard', async () => {
    setWidth(375)
    show(<SectionEdit user={OLEH} group="money" />)
    await userEvent.click(screen.getByRole('button', { name: 'Змінити умови оплати' }))
    await waitFor(() => expect(scrolled).toHaveBeenLastCalledWith('money', { block: 'start' }))
    expect(first('money')).not.toHaveFocus()
  })
})
