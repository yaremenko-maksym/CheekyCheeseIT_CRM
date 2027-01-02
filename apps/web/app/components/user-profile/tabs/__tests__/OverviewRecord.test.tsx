/** The read-only groups of the overview: what each row says, and what stands in for no value. */
import { render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UserProfileDto, ViewPermissions } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/components/pending-share/cancel-pending-share', () => ({
  CancelPendingShareButton: ({ pendingPercent }: { pendingPercent: number }) => (
    <button type="button">withdraw {pendingPercent}</button>
  ),
}))

import { AccountFields, ContactFields, MoneyFields, WorkFields } from '../OverviewRecord'

const OLEH = {
  id: 'u1',
  displayName: 'Олег Ткач',
  role: 'JUNIOR',
  email: 'oleh.tkach@example.com',
  personalEmail: null,
  phone: null,
  telegram: null,
  techStack: [],
  technicalRoles: [],
  paymentMethod: null,
  monthlySalary: null,
  salaryCurrency: 'USD',
  seniorSharePercent: 26,
  dropSharePercent: null,
  managerSharePercent: null,
  pendingSeniorShare: null,
  createdAt: new Date('2025-01-14T00:00:00Z'),
} as unknown as UserProfileDto

const user = (over: object = {}) => ({ ...OLEH, ...over }) as UserProfileDto
const can = (fields: ViewPermissions['fields'], actions: string[] = []) =>
  ({ tabs: ['overview'], actions, fields }) as unknown as ViewPermissions
const draw = (ui: React.ReactElement) => render(ui, { wrapper: I18nTestProvider })
/** What stands beside a key. */
const value = (key: string) =>
  // eslint-disable-next-line testing-library/no-node-access -- the pair of a definition list
  screen.getByText(key, { selector: 'dt' }).nextElementSibling as HTMLElement
const keys = () => screen.queryAllByRole('term').map((one) => one.textContent)

beforeEach(() => loadCatalog('uk'))

describe('contacts', () => {
  it('each is a link of its own kind', () => {
    draw(
      <ContactFields
        user={user({
          personalEmail: 'oleh@example.org',
          personalEmailCanLogin: true,
          phone: '+380670000011',
          telegram: '@oleh_tkach',
        })}
      />,
    )
    for (const link of screen.getAllByRole('link')) {
      expect(link).toHaveClass('pointer-coarse:inline-flex', 'pointer-coarse:min-h-11')
      expect(link).toHaveClass('focus-visible:ring-2')
    }
    const link = (name: string) => screen.getByRole('link', { name })
    expect(link('oleh.tkach@example.com')).toHaveAttribute('href', 'mailto:oleh.tkach@example.com')
    expect(link('oleh@example.org')).toHaveAttribute('href', 'mailto:oleh@example.org')
    expect(link('+380670000011')).toHaveAttribute('href', 'tel:+380670000011')
    expect(link('@oleh_ tkach')).toHaveAttribute('href', 'https://t.me/oleh_tkach')
    expect(screen.queryByText('не підтверджено')).toBeNull()
  })

  it('without a value: the personal address has no row, the others say so', () => {
    draw(<ContactFields user={user()} />)
    expect(keys()).toEqual(['Робоча пошта', 'Телефон', 'Telegram'])
    expect(value('Телефон')).toHaveTextContent('Не вказано')
    expect(value('Telegram')).toHaveTextContent('Не вказано')
  })

  it('a country code alone is no phone, and a name that is no handle is no link', () => {
    draw(<ContactFields user={user({ phone: '+380', telegram: 'not a handle!' })} />)
    expect(value('Телефон')).toHaveTextContent('Не вказано')
    expect(value('Telegram')).toHaveTextContent('not a handle!')
    expect(within(value('Telegram')).queryByRole('link')).toBeNull()
  })

  it.each([
    [false, true],
    [true, false],
  ])('a personal address that can sign in: %s; marked as not confirmed: %s', (canLogin, marked) => {
    draw(
      <ContactFields
        user={user({ personalEmail: 'oleh@example.org', personalEmailCanLogin: canLogin })}
      />,
    )
    expect(screen.queryAllByText('не підтверджено')).toHaveLength(marked ? 1 : 0)
  })
})

describe('money', () => {
  it('is not there at all for a viewer who may see none of it', () => {
    draw(<MoneyFields user={user()} permissions={can({})} showsPendingBanner={false} />)
    expect(screen.queryByTestId('profile-money')).toBeNull()
  })

  it.each([
    ['salary', 'Зарплата'],
    ['share', 'Частка'],
    ['managerShare', 'Частка чистого прибутку'],
    ['paymentMethodKpi', 'Спосіб виплати'],
  ])('the right to %s shows «%s» alone', (field, key) => {
    draw(
      <MoneyFields user={user()} permissions={can({ [field]: true })} showsPendingBanner={false} />,
    )
    expect(keys()).toEqual([key])
  })

  it.each([
    [{ monthlySalary: '1200', salaryCurrency: 'EUR' }, '1 200,00 EUR'],
    [{ monthlySalary: '1200', salaryCurrency: null }, '1 200,00 USD'],
    [{ monthlySalary: null }, 'Не вказано'],
  ])('a salary of %o reads «%s»', (over, text) => {
    draw(
      <MoneyFields
        user={user(over)}
        permissions={can({ salary: true })}
        showsPendingBanner={false}
      />,
    )
    expect(value('Зарплата')).toHaveTextContent(text)
  })

  it.each([
    ['USDT_ERC20', 'USDT (ERC-20)'],
    ['BANK_UAH_FOP', 'ФОП (UAH)'],
    [null, 'Не вказано'],
  ])('the payout method %s reads «%s»', (paymentMethod, text) => {
    draw(
      <MoneyFields
        user={user({ paymentMethod })}
        permissions={can({ paymentMethodKpi: true })}
        showsPendingBanner={false}
      />,
    )
    expect(value('Спосіб виплати')).toHaveTextContent(text)
  })

  it.each([
    [55, 55],
    [null, 26],
  ])('a proposal of %s names %s, whom it waits for and what is in force', (percent, named) => {
    const pendingSeniorShare = {
      percent,
      effectivePercentAfterApproval: 26,
      approverName: 'Олег Ткач',
    }
    const one = user({ role: 'SENIOR', seniorSharePercent: 30, pendingSeniorShare })
    const { rerender } = draw(
      <MoneyFields
        user={one}
        permissions={can({ share: true }, ['set-note'])}
        showsPendingBanner={false}
      />,
    )
    expect(value('Частка')).toHaveTextContent(
      `30%Запропоновано ${named}%Чекає підтвердження від Олег Ткач. Поки діє 30%withdraw ${named}`,
    )
    // Only an ADMIN withdraws it.
    rerender(
      <MoneyFields user={one} permissions={can({ share: true })} showsPendingBanner={false} />,
    )
    expect(screen.queryByRole('button')).toBeNull()
    // Under the banner that says the same it is not said twice.
    rerender(<MoneyFields user={one} permissions={can({ share: true })} showsPendingBanner />)
    expect(value('Частка')).toHaveTextContent(/^30%$/)
  })
})

describe('work', () => {
  it('the technologies in one line, or that there are none', () => {
    const { rerender } = draw(
      <WorkFields user={user({ techStack: ['React', 'TypeScript'] })} permissions={can({})} />,
    )
    expect(value('Технології')).toHaveTextContent(/^React, TypeScript$/)
    rerender(<WorkFields user={user({ techStack: null })} permissions={can({})} />)
    expect(value('Технології')).toHaveTextContent('Не вказано')
  })
})

describe('account', () => {
  it('is not there when neither row is', () => {
    draw(<AccountFields user={user()} showCreatedAt={false} />)
    expect(screen.queryByTestId('profile-account')).toBeNull()
  })

  it('says when the person came and which terms he accepted', () => {
    const { rerender } = draw(
      <AccountFields
        user={user()}
        showCreatedAt
        tos={{ acceptedAt: '2026-03-02T10:00:00.000Z', version: null }}
      />,
    )
    expect(value('Дата реєстрації')).toHaveTextContent('14 січня 2025')
    expect(value('Умови використання')).toHaveTextContent(
      /^Прийнято 2 березня 2026 р\.$|^Прийнято 2 березня 2026$/,
    )
    rerender(
      <AccountFields
        user={user()}
        showCreatedAt={false}
        tos={{ acceptedAt: null, version: null }}
      />,
    )
    expect(keys()).toEqual(['Умови використання'])
    expect(value('Умови використання')).toHaveTextContent('Не прийнято')
  })
})
