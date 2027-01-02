/** Where a profile shows the payout details, who may change what on the overview, and the admin note. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UserProfileDto, ViewPermissions } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { OverviewTab } from '../OverviewTab'
import { RequisitesTab } from '../RequisitesTab'

const { auth } = vi.hoisted(() => ({
  auth: { user: null as { id: string; role: string } | null },
}))
vi.mock('@/context/auth', () => ({ useAuth: () => auth }))
vi.mock('@/lib/axios', () => ({
  api: { get: () => new Promise(() => {}), patch: vi.fn() },
}))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useBlocker: () => ({ status: 'idle' }),
}))
vi.mock('../../SectionEdit', () => ({
  SectionEdit: ({ group, self }: { group: string; self?: boolean }) => (
    <button data-testid={`edit-${group}`}>{self ? 'own' : 'other'}</button>
  ),
}))

const WALLET = `0x${'a'.repeat(40)}`
const NONE = {
  id: 'u1',
  email: 'oleh@example.com',
  displayName: 'Олег Ткач',
  role: 'JUNIOR',
  telegram: null,
  phone: null,
  techStack: [],
  technicalRoles: [],
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  paymentMethod: null,
  walletUsdtErc20: null,
  walletUsdtLabel: null,
  bankUahRecipient: null,
  bankUahIban: null,
  bankUahRnokpp: null,
  bankUahBankName: null,
} as unknown as UserProfileDto
// What the other method left stored must not show.
const BOTH = {
  walletUsdtErc20: WALLET,
  walletUsdtLabel: 'основний',
  bankUahRecipient: 'Ткач Олег',
  bankUahIban: 'UA1',
  bankUahRnokpp: '1234567890',
  bankUahBankName: 'Банк',
}
const permits = (actions: string[] = [], fields: object = {}) =>
  ({ tabs: ['overview'], actions, fields }) as unknown as ViewPermissions

const show = (ui: React.ReactElement) =>
  render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={new QueryClient()}>
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    ),
  })

/** «label» → what stands beside it. */
const rows = () => {
  const values = screen.getAllByRole('definition')
  return Object.fromEntries(
    screen.getAllByRole('term').map((term, i) => [term.textContent, values[i]?.textContent]),
  )
}

beforeEach(async () => {
  auth.user = { id: 'admin-1', role: 'ADMIN' }
  await loadCatalog('uk')
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('RequisitesTab', () => {
  const open = (
    over: Partial<UserProfileDto>,
    mode: 'self' | 'view' = 'view',
    actions: string[] = [],
  ) =>
    show(<RequisitesTab user={{ ...NONE, ...over }} mode={mode} permissions={permits(actions)} />)
  const HINT = 'Оберіть спосіб виплати і заповніть реквізити'

  it('USDT shows the wallet only', () => {
    open({ ...BOTH, paymentMethod: 'USDT_ERC20' }, 'self')
    expect(rows()).toEqual({
      'Спосіб виплати': 'USDT (ERC-20), мережа Ethereum',
      'Гаманець USDT': WALLET,
      Мітка: 'основний',
    })
    expect(screen.queryByText(HINT)).not.toBeInTheDocument()
  })

  it('a bank account shows the bank only', () => {
    open({ ...BOTH, paymentMethod: 'BANK_UAH_FOP' })
    expect(rows()).toEqual({
      'Спосіб виплати': 'ФОП (UAH), рахунок в українському банку',
      Отримувач: 'Ткач Олег',
      IBAN: 'UA1',
      РНОКПП: '1234567890',
      Банк: 'Банк',
    })
  })

  it('an address that is not there has no copy button, an optional field no row', () => {
    open({ paymentMethod: 'USDT_ERC20' })
    expect(rows()).toEqual({
      'Спосіб виплати': 'USDT (ERC-20), мережа Ethereum',
      'Гаманець USDT': 'Не вказано',
    })
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('nothing stored: only the owner is told to fill it', () => {
    const view = open({}, 'self')
    expect(screen.getByText(HINT)).toBeInTheDocument()
    expect(Object.keys(rows())).toEqual(['Спосіб виплати'])
    expect(rows()['Спосіб виплати']).not.toMatch(/USDT|ФОП/)
    view.unmount()
    open({})
    expect(screen.queryByText(HINT)).not.toBeInTheDocument()
  })

  it.each([
    ['self', [], 'own'],
    ['view', ['change-requisites'], 'other'],
    ['view', [], undefined],
  ] as const)('mode %s with %j edits as: %s', (mode, actions, who) => {
    open({}, mode, [...actions])
    expect(screen.queryByTestId('edit-requisites')?.textContent).toBe(who)
  })

  it('a value is copied whole, says so, and the button comes back', async () => {
    vi.useFakeTimers()
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    open({ paymentMethod: 'USDT_ERC20', walletUsdtErc20: WALLET })
    const button = screen.getByRole('button', { name: 'Скопіювати Гаманець USDT' })
    await act(async () => button.click())
    expect(write).toHaveBeenCalledExactlyOnceWith(WALLET)
    expect(button).toHaveAccessibleName('Скопійовано')
    act(() => vi.advanceTimersByTime(1500))
    expect(button).toHaveAccessibleName('Скопіювати Гаманець USDT')
  })

  it('a refused clipboard says so (DS-L-3), until a copy works', async () => {
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('no'))
    open({ paymentMethod: 'USDT_ERC20', walletUsdtErc20: WALLET })
    const button = screen.getByRole('button', { name: 'Скопіювати Гаманець USDT' })
    await act(async () => button.click())
    expect(screen.getByRole('alert')).toHaveTextContent('Не вдалося скопіювати. Скопіюйте вручну')
    expect(button).toHaveAccessibleName('Скопіювати Гаманець USDT')
    write.mockResolvedValue()
    await act(async () => button.click())
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('OverviewTab', () => {
  const onGoToTab = vi.fn()
  const open = (
    over: Partial<UserProfileDto>,
    mode: 'self' | 'view',
    {
      actions = [],
      fields = {},
      overview = {},
    }: { actions?: string[]; fields?: object; overview?: object } = {},
  ) => {
    const user = { ...NONE, ...over }
    if (mode === 'self') auth.user = { id: user.id, role: user.role }
    return show(
      <OverviewTab
        user={user}
        mode={mode}
        data={{ overview } as never}
        permissions={permits(actions, fields)}
        onGoToTab={onGoToTab}
      />,
    )
  }
  beforeEach(() => void onGoToTab.mockReset())

  it.each([
    ['DROP', 'self', null, 'missing'],
    ['DROP', 'self', 'USDT_ERC20', 'snippet'],
    ['DROP', 'view', null, null],
    ['DROP', 'view', 'USDT_ERC20', null],
    ['JUNIOR', 'self', null, null],
    ['JUNIOR', 'self', 'USDT_ERC20', null],
  ] as const)('%s, %s, stored %s: payout details as %s', async (role, mode, paymentMethod, as) => {
    open({ role, paymentMethod }, mode)
    const missing = screen.queryByTestId('drop-requisites-missing-cta')
    const edit = screen.queryByTestId('drop-requisites-snippet-edit-btn')
    expect([missing !== null, edit !== null]).toEqual([as === 'missing', as === 'snippet'])
    const button = missing ?? edit
    if (!button) return
    await userEvent.click(button)
    expect(onGoToTab).toHaveBeenCalledExactlyOnceWith('requisites')
  })

  it.each([
    ['USDT_ERC20', ['Гаманець USDT']],
    ['BANK_UAH_FOP', ['Отримувач', 'IBAN', 'РНОКПП', 'Банк']],
  ] as const)('a DROP reads his own %s', (paymentMethod, labels) => {
    open({ ...BOTH, role: 'DROP', paymentMethod }, 'self')
    const all = ['Гаманець USDT', 'Отримувач', 'IBAN', 'РНОКПП', 'Банк']
    expect(all.filter((label) => label in rows())).toEqual(labels)
    expect(screen.getByRole('button', { name: 'Змінити реквізити' })).toBeInTheDocument()
  })

  it.each([
    ['self', ['change-salary'], false],
    ['view', ['change-salary'], true],
    ['view', [], false],
  ] as const)('mode %s with %j edits the money: %s', (mode, actions, edits) => {
    open({}, mode, { actions: [...actions], fields: { salary: true } })
    expect(screen.queryByTestId('edit-money') !== null).toBe(edits)
  })

  it('without a signed-in person the terms stay hidden', () => {
    auth.user = null
    expect(() => open({}, 'view', { overview: { tosAcceptedAt: null } })).not.toThrow()
  })

  it('the registration date follows the permission, and an ADMIN has none of his own', () => {
    const seen = open({}, 'view')
    expect(rows()).toHaveProperty('Дата реєстрації')
    seen.unmount()
    const masked = open({}, 'view', { fields: { registrationDate: false } })
    expect(rows()).not.toHaveProperty('Дата реєстрації')
    masked.unmount()
    open({ role: 'ADMIN' }, 'self')
    expect(rows()).not.toHaveProperty('Дата реєстрації')
  })

  it.each([
    [null, 'Додати нотатку'],
    ['Дзвонити після обіду', 'Змінити нотатку'],
  ])('the admin note (%s) opens its form only when asked', async (adminNote, name) => {
    open({}, 'view', { actions: ['set-note'], overview: { adminNote } })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name }))
    expect(screen.getByRole('dialog', { name: /Нотатка адміністратора/ })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})
