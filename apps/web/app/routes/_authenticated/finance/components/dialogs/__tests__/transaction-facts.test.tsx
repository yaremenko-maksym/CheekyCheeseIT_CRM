/**
 * What a person reads in the card of a record, line by line and in this order, for each kind of
 * record, each state of it and each viewer whose lines differ.
 */
import type { ReactNode } from 'react'
import { render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { COMPANY_ACCOUNT_LABEL, type TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { TransactionFacts, type TransactionFactsProps } from '../detail-facts'

const viewer = vi.hoisted(() => ({ role: 'ADMIN' }))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'me', role: viewer.role, displayName: 'Я' } }),
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    params,
    ...rest
  }: {
    children: ReactNode
    to: string
    params: Record<string, string>
  }) => (
    <a href={to.replace(/\$\w+/, Object.values(params)[0]!)} {...rest}>
      {children}
    </a>
  ),
}))

const ROW = {
  id: 'tx-1',
  type: 'ADMIN_TRANSFER',
  status: 'PAID',
  amount: '1000.00',
  currency: 'USDT',
  senderId: null,
  senderName: null,
  senderLabel: null,
  receiverId: null,
  receiverName: null,
  receiverLabel: null,
  projectId: null,
  projectName: null,
  payoutRequestId: null,
  receiptDocumentId: null,
  receiptExternalUrl: null,
  txHash: null,
  salaryMonth: null,
  validatedAt: null,
  rejectionReason: null,
  deletedAt: null,
  deletionReason: null,
  notes: null,
  txDate: '2026-12-05T00:00:00.000Z',
  createdAt: '2026-12-05T08:00:00.000Z',
} as unknown as TransactionDto

type Over = Partial<Record<keyof TransactionDto, unknown>>
type Shown = Partial<Omit<TransactionFactsProps, 'tx'>> & { role?: string }

/** «label: value», with « > address» when the line opens something and «[place]» for a value to come. */
function lines(over: Over, { role = 'ADMIN', ...props }: Shown = {}) {
  viewer.role = role
  render(
    <TransactionFacts
      tx={{ ...ROW, ...over } as TransactionDto}
      rates={undefined}
      isRatePending={false}
      isPending={false}
      privileged={role === 'ADMIN'}
      {...props}
    />,
    { wrapper: I18nTestProvider },
  )
  return screen.getAllByTestId('detail-fact').map((row) => {
    const label = within(row).getByTestId('detail-fact-label').textContent
    const value = within(row)
      .getByTestId(/^(detail-fact-value|tx-detail-.+)$/)
      .textContent!.replace(/\s/g, ' ')
    const href = row.getAttribute('href')
    return `${label}: ${value || '[place]'}${href ? ` > ${href}` : ''}`
  })
}

const FROM_OLEH = { senderId: 'oleh', senderName: 'Олег' }
const TO_ANNA = { receiverId: 'anna', receiverName: 'Анна' }
const FROM_COMPANY = { senderLabel: COMPANY_ACCOUNT_LABEL }
const PROJECT = { projectId: 'p1', projectName: 'Альфа' }
const DATE = 'Дата: 5 грудня 2026 р.'
const USDT = 'Валюта: USDT'
const ANNA = 'Отримувач: Анна > /profile/anna'
const OLEH = 'Платник: Олег > /profile/oleh'
const REQUEST = {
  incomeAmount: '2000.00',
  payableAmount: '900.00',
  seniorSharePercent: 55,
  seniorSharePercentSource: 'PROJECT',
}

beforeEach(() => loadCatalog('uk'))

describe('the money of a record', () => {
  it.each<[string, Over, Shown, string[]]>([
    [
      'an income of a senior: both shares, by the source of the percent',
      { type: 'SENIOR_INCOME', seniorSharePercent: 55, seniorSharePercentSource: 'PROJECT' },
      {},
      ['Частка сеньйора: 55% за проєктом', 'Частка компанії: 450,00 USDT'],
    ],
    [
      'the percent of the team',
      { type: 'SENIOR_INCOME', seniorSharePercent: 60, seniorSharePercentSource: 'TEAM' },
      {},
      ['Частка сеньйора: 60% за командою', 'Частка компанії: 400,00 USDT'],
    ],
    [
      'the usual percent',
      { type: 'SENIOR_INCOME', seniorSharePercent: 50, seniorSharePercentSource: 'USER_DEFAULT' },
      {},
      ['Частка сеньйора: 50% за замовчуванням', 'Частка компанії: 500,00 USDT'],
    ],
    [
      'a percent whose source was not kept',
      { type: 'SENIOR_INCOME', seniorSharePercent: 50, seniorSharePercentSource: null },
      {},
      ['Частка сеньйора: 50%', 'Частка компанії: 500,00 USDT'],
    ],
    [
      'a percent on another kind of record',
      { type: 'DROP_INCOME', seniorSharePercent: 55 },
      {},
      [],
    ],
    [
      'a part is paid: what was paid and what is left',
      { settledAmount: '400.00', settledCurrency: 'USDT' },
      {},
      ['Сплачено: 400,00 USDT', 'До сплати: 600,00 USDT'],
    ],
    [
      'all is paid: nothing is left to pay',
      { settledAmount: '1000.00', settledCurrency: 'USDT' },
      {},
      ['Сплачено: 1 000,00 USDT'],
    ],
    [
      'paid in another currency: what is left is not known',
      { settledAmount: '400.00', settledCurrency: 'EUR' },
      {},
      ['Сплачено: 400,00 EUR'],
    ],
    [
      'what was owed and the rate of the payment, for an ADMIN',
      { originalAmount: '900.00', originalCurrency: 'USD', exchangeRate: '1.1111' },
      {},
      ['Нараховано: 900,00 USD', 'Курс розрахунку: 1 USD = 1,1111 USDT'],
    ],
    [
      'the same for anybody else',
      { originalAmount: '900.00', originalCurrency: 'USD', exchangeRate: '1.1111' },
      { role: 'SENIOR' },
      [],
    ],
    [
      'a rate that is on its way',
      { currency: 'EUR' },
      { isRatePending: true },
      ['Курс (USD): [place]'],
    ],
    ['a rate that did not come', { currency: 'EUR' }, {}, []],
    [
      'a payout of a senior',
      { type: 'PAYOUT', payoutRequest: REQUEST, payoutRequestId: 'r1' },
      {},
      [
        'Дохід сеньйора: 2 000,00 USDT',
        'Частка компанії: 900,00 USDT',
        'Частка сеньйора: 55% за проєктом',
      ],
    ],
    [
      'a payout whose percent was not kept',
      { type: 'PAYOUT', payoutRequest: { ...REQUEST, seniorSharePercent: null } },
      {},
      ['Дохід сеньйора: 2 000,00 USDT', 'Частка компанії: 900,00 USDT'],
    ],
    [
      'a payout on its way keeps the places',
      { type: 'PAYOUT', payoutRequestId: 'r1' },
      { isPending: true },
      ['Дохід сеньйора: [place]', 'Частка компанії: [place]', 'Частка сеньйора: [place]'],
    ],
    ['a payout read without its request', { type: 'PAYOUT', payoutRequestId: 'r1' }, {}, []],
    ['a payout that has no request', { type: 'PAYOUT' }, { isPending: true }, []],
    [
      'the share of a partner',
      { type: 'PAYOUT_ADMIN', payoutRequest: REQUEST },
      {},
      ['Загальний дохід: 900,00 USDT × 50%'],
    ],
    [
      'the share of a partner on its way',
      { type: 'PAYOUT_ADMIN', payoutRequestId: 'r1' },
      { isPending: true },
      ['Загальний дохід: [place]'],
    ],
    [
      'a request on another kind of record',
      { type: 'SENIOR_INCOME', payoutRequest: REQUEST },
      {},
      [],
    ],
  ])('%s', (_name, over, shown, money) => {
    const NOT_MONEY = /^(Тип|Платник|Отримувач|Валюта|Дата): /
    expect(lines(over, shown).filter((line) => !NOT_MONEY.test(line))).toEqual(money)
  })
})

describe('who paid and who received', () => {
  const CLIENT = { ...TO_ANNA, ...PROJECT, senderLabel: 'Клієнт' }
  it.each<[string, Over, string, string[]]>([
    ['ADMIN_INCOME', CLIENT, 'ADMIN', ['Платник: Клієнт', ANNA]],
    ['ADMIN_INCOME', CLIENT, 'MANAGER', [ANNA]],
    // The project has a line of its own.
    ['ADMIN_INCOME', { ...CLIENT, senderLabel: null }, 'ADMIN', [ANNA]],
    // The oldest ones name the admin who received as the sender.
    ['ADMIN_INCOME', FROM_OLEH, 'ADMIN', ['Отримувач: Олег > /profile/oleh']],
    ['SENIOR_INCOME', CLIENT, 'SENIOR', ['Платник: Клієнт', ANNA]],
    ['SENIOR_INCOME', CLIENT, 'MANAGER', [ANNA]],
    ['SENIOR_INCOME', FROM_OLEH, 'ADMIN', []],
    ['SENIOR_INCOME', { receiverLabel: 'Хтось' }, 'MANAGER', ['Отримувач: Хтось']],
    [
      'EXPENSE',
      { ...FROM_OLEH, receiverLabel: 'Оренда' },
      'MANAGER',
      ['Відправник: Олег > /profile/oleh', 'Категорія: Оренда'],
    ],
    [
      'EXPENSE',
      { senderLabel: 'Каса', receiverLabel: 'Оренда' },
      'ADMIN',
      ['Відправник: Каса', 'Категорія: Оренда'],
    ],
    ['ADMIN_TRANSFER', { ...FROM_OLEH, ...TO_ANNA }, 'MANAGER', [OLEH, ANNA]],
    ['PAYOUT', FROM_OLEH, 'MANAGER', [OLEH, 'Отримувач: CheekyCheeseIT']],
    ['PAYOUT_ADMIN', { ...FROM_OLEH, ...TO_ANNA }, 'MANAGER', [OLEH, ANNA]],
    [
      'PAYOUT_CONFIRMED',
      { senderLabel: 'PAYOUT_METHOD:ADMIN_USDT', ...TO_ANNA },
      'ADMIN',
      ['Спосіб виплати: Виплата в USDT (підтверджено вручну)', ANNA],
    ],
    // A payer without a profile is still a payer.
    ['PAYOUT_CONFIRMED', { senderName: 'Олег', ...TO_ANNA }, 'ADMIN', ['Платник: Олег', ANNA]],
    ['DROP_INCOME', { senderLabel: 'Клієнт', ...TO_ANNA }, 'MANAGER', [ANNA]],
    ['SALARY', { receiverLabel: 'Хтось' }, 'MANAGER', ['Отримувач: Хтось']],
  ])('%s %j for %s', (type, over, role, expected) => {
    const PARTY = /^(Платник|Отримувач|Відправник|Категорія|Спосіб виплати): /
    expect(lines({ ...over, type }, { role }).filter((line) => PARTY.test(line))).toEqual(expected)
  })

  it.each([
    ['ADMIN', ['Платник: Рахунок компанії', ANNA]],
    ['HR', [ANNA]],
    ['MANAGER', [ANNA]],
  ])('a salary, for %s', (role, expected) => {
    const salary = { type: 'SALARY', salaryMonth: '2026-11', ...FROM_COMPANY, ...TO_ANNA }
    expect(lines(salary, { role })).toEqual([
      'Тип: Зарплата',
      'Період: листопад 2026 р.',
      ...expected,
      USDT,
      DATE,
    ])
  })
})

describe('the other lines', () => {
  it('stand in one order, the hash after the notes', () => {
    expect(
      lines({
        type: 'SALARY',
        status: 'REJECTED',
        currency: 'UAH',
        ...FROM_COMPANY,
        ...TO_ANNA,
        ...PROJECT,
        settledAmount: '400.00',
        settledCurrency: 'UAH',
        rejectionReason: 'Не той місяць',
        deletedAt: '2026-12-06T00:00:00.000Z',
        deletionReason: 'Помилка',
        notes: 'Аванс',
        txHash: '0xabc',
      }),
    ).toEqual([
      'Тип: Зарплата',
      'Період: Без місяця',
      'Платник: Рахунок компанії',
      ANNA,
      'Валюта: UAH',
      'Сплачено: 400,00 UAH',
      'До сплати: 600,00 UAH',
      'Причина відмови: Не той місяць',
      'Причина видалення: Помилка',
      DATE,
      'Проєкт: Альфа > /projects/p1',
      'Примітки: Аванс',
      'Хеш транзакції: 0xabc',
    ])
  })

  it.each<[string, Over, boolean]>([
    ['PAYOUT', {}, true],
    ['PAYOUT_ADMIN', { receiptDocumentId: 'd1' }, true],
    ['SALARY', {}, true],
    ['SALARY', { receiptDocumentId: 'd1' }, false],
    ['SALARY', { receiptExternalUrl: 'https://example.test/r' }, false],
    ['EXPENSE', {}, false],
  ])('%s %j: the hash is shown: %s', (type, over, isShown) => {
    lines({ ...over, type, txHash: '0xabc' })
    const links = screen.queryAllByRole('link', { name: '0xabc' })
    expect(links.map((link) => link.getAttribute('href'))).toEqual(
      isShown ? ['https://etherscan.io/tx/0xabc'] : [],
    )
  })

  it('the hash opens the link of the receipt that names it', () => {
    const txHash = `0x${'ab'.repeat(32)}`
    const receiptExternalUrl = `https://bscscan.com/tx/${txHash}`
    lines({ type: 'PAYOUT', txHash, receiptExternalUrl })
    expect(screen.getByRole('link', { name: txHash })).toHaveAttribute('href', receiptExternalUrl)
  })

  it.each<[string, Over, string[]]>([
    ['PAID', { type: 'SENIOR_INCOME' }, ['Перевірено: 6 грудня 2026 р.']],
    ['REJECTED', { type: 'SENIOR_INCOME' }, ['Перевірено: 6 грудня 2026 р.']],
    ['PAID', { type: 'DROP_INCOME' }, []],
  ])('the day of the check, %s %j', (status, over, expected) => {
    const checked = lines({ ...over, status, validatedAt: '2026-12-06T00:00:00.000Z' })
    expect(checked.filter((line) => line.startsWith('Перевірено'))).toEqual(expected)
  })

  it.each<[Over, string[]]>([
    [PROJECT, ['Проєкт: Альфа > /projects/p1']],
    [{ projectId: 'p1' }, []],
    [{ projectName: 'Альфа' }, []],
  ])('the project %j', (over, expected) => {
    expect(lines(over).filter((line) => line.startsWith('Проєкт'))).toEqual(expected)
  })
})

describe('how a line stands', () => {
  const shape = (label: string) => {
    const row = screen
      .getAllByTestId('detail-fact')
      .find((el) => within(el).getByTestId('detail-fact-label').textContent === label)!
    return ['stacked', 'figure', 'late'].filter((name) => row.dataset[name] === 'true')
  }

  it('a text goes under its label only when the two are longer than 36 signs', () => {
    // «Примітки» has 8.
    lines({ notes: 'н'.repeat(28), receiverName: 'о'.repeat(28) })
    expect(shape('Примітки')).toEqual([])
    // «Отримувач» has 9.
    expect(shape('Отримувач')).toEqual(['stacked'])
  })

  it('money is a figure at any length, and the money of a payout comes late', () => {
    lines({
      type: 'PAYOUT',
      amount: '1000000000000.00',
      settledAmount: '900000000000000000000000000000000000000.00',
      settledCurrency: 'USDT',
      payoutRequest: REQUEST,
      txHash: '0xabc',
    })
    expect(shape('Сплачено')).toEqual(['figure'])
    expect(shape('Дохід сеньйора')).toEqual(['figure', 'late'])
    expect(shape('Хеш транзакції')).toEqual(['stacked'])
  })
})
