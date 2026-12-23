/** «Змінити» of a profile section: which form it opens, and where the user form starts. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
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
  Element.prototype.scrollIntoView = function () {
    scrolled((this as HTMLElement).dataset.group)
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
    ['work', 'Змінити роботу', 'Робота'],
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
    ['work', 'Змінити роботу'],
    ['money', 'Змінити гроші'],
    ['requisites', 'Змінити реквізити'],
  ] as const)('an ADMIN gets the user form at %s', async (group, name) => {
    show(<SectionEdit user={OLEH} group={group} />)
    await userEvent.click(screen.getByRole('button', { name }))
    await waitFor(() => expect(scrolled).toHaveBeenLastCalledWith(group))
    expect(screen.getByRole('dialog', { name: /Редагувати користувача/ })).toBeInTheDocument()
    expect(first(group)).toHaveFocus()
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('on a phone the form scrolls there and opens no keyboard', async () => {
    setWidth(375)
    show(<SectionEdit user={OLEH} group="money" />)
    await userEvent.click(screen.getByRole('button', { name: 'Змінити гроші' }))
    await waitFor(() => expect(scrolled).toHaveBeenLastCalledWith('money'))
    expect(first('money')).not.toHaveFocus()
  })
})
