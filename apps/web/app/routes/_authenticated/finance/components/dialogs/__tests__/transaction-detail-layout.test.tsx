/**
 * The detail as the frames draw it (finance-list.md §3): the other side above the signed amount, the
 * facts as rows of one card, «Редагувати» and «…» in the header, the money action in the footer. On
 * phone and tablet it is a screen of its own with an arrow back.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render as rtlRender, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement, ReactNode } from 'react'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import type { RowActionHandlers } from '../../RowActionButtons'
import { TransactionDetailDialog, TransactionDetailPane } from '../TransactionDetailDialog'

const env = vi.hoisted(() => ({
  device: 'mobile' as 'mobile' | 'tablet' | 'desktop',
  role: 'ADMIN',
  detail: (): Promise<unknown> => new Promise(() => {}),
  rates: (): Promise<unknown> => Promise.resolve({}),
}))

vi.mock('@/hooks/use-leave-guard', () => ({ useLeaveGuard: () => ({ status: 'idle' }) }))
vi.mock('@/hooks/use-device-class', async (orig) => ({
  ...(await orig<object>()),
  useDeviceClass: () => env.device,
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'me', role: env.role, displayName: 'Я' } }),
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
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) => (url.includes('exchange-rate') ? env.rates() : env.detail())),
  },
}))

const TX = {
  id: 'tx-1',
  type: 'SALARY',
  status: 'PENDING',
  amount: '2150.00',
  currency: 'USD',
  senderId: null,
  senderLabel: 'COMPANY',
  senderName: null,
  receiverId: 'dev-4',
  receiverLabel: null,
  receiverName: 'Розробник Четвертий',
  projectId: 'p-1',
  projectName: 'Альфа',
  payoutRequestId: null,
  seniorSharePercent: null,
  receiptDocumentId: null,
  receiptExternalUrl: null,
  txHash: null,
  validatedAt: null,
  rejectionReason: null,
  notes: null,
  salaryMonth: '2026-11',
  txDate: '2026-11-16T00:00:00.000Z',
  createdBy: 'me',
  createdAt: '2026-11-16T00:00:00.000Z',
} as unknown as TransactionDto

const handlers = () =>
  ({
    onPaySalary: vi.fn(),
    onAddSalaryPart: vi.fn(),
    onAdminEdit: vi.fn(),
    onDelete: vi.fn(),
    onRestore: vi.fn(),
    onAttachReceipt: vi.fn(),
    onValidate: vi.fn(),
  }) satisfies RowActionHandlers

const show = (ui: ReactElement) =>
  rtlRender(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {ui}
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
const page = (over: object = {}, h: RowActionHandlers = handlers(), onClose = vi.fn()) => {
  show(<TransactionDetailDialog tx={{ ...TX, ...over } as never} onClose={onClose} actions={h} />)
  return { h, onClose }
}
/** The rows of the card, as «label|value», with plain spaces. */
const facts = () =>
  within(screen.getByTestId('detail-facts'))
    .getAllByTestId('detail-fact')
    .map((row) =>
      within(row)
        .getAllByTestId(/^(detail-fact-(label|value)|tx-detail-.+)$/)
        .map((el) => el.textContent)
        .join('|')
        .replace(/\s/g, ' '),
    )

beforeEach(async () => {
  await loadCatalog('uk')
  env.device = 'mobile'
  env.role = 'ADMIN'
  env.detail = () => new Promise(() => {})
  env.rates = () => Promise.resolve({ data: { usdUah: '40', usdtUah: '40', eurUah: '44' } })
})

describe('the head', () => {
  it('names the other side, then the signed amount, then the status', () => {
    page()
    const parts = screen.getAllByTestId(/^detail-(title|amount|status)$/)
    expect(parts.map((el) => el.textContent?.replace(/\s/g, ' '))).toEqual([
      'Розробник Четвертий',
      '−2 150,00 USD',
      'Очікує оплати',
    ])
  })

  it('a person reads the month above their own salary, as in their list', () => {
    env.role = 'JUNIOR'
    page({ receiverId: 'me' }, {})
    expect(screen.getByTestId('detail-title')).toHaveTextContent('листопад 2026')
    expect(facts().some((f) => f.startsWith('Платник'))).toBe(false)
  })

  it('keeps the place of the original amount and of the rate while the rate is on its way', () => {
    env.rates = () => new Promise(() => {})
    page({ currency: 'EUR' })
    expect(screen.getByTestId('detail-original')).toBeInTheDocument()
    expect(facts()).toContain('Курс (USD)|')
  })
})

describe('the card', () => {
  it('lists the facts label first, in the order of the frame', () => {
    page()
    expect(facts()).toEqual([
      'Тип|Зарплата',
      'Період|листопад 2026 р.',
      'Платник|Рахунок компанії',
      'Отримувач|Розробник Четвертий',
      'Валюта|USD',
      'Дата|16 листопада 2026 р.',
      'Проєкт|Альфа',
    ])
  })

  it('a row that opens something is one link with an arrow, any other row has none', () => {
    page()
    const rows = within(screen.getByTestId('detail-facts')).getAllByTestId('detail-fact')
    const links = rows.filter((r) => r.tagName === 'A')
    expect(links.map((r) => r.getAttribute('href'))).toEqual(['/profile/dev-4', '/projects/p-1'])
    expect(rows.filter((r) => within(r).queryByTestId('detail-fact-arrow'))).toEqual(links)
  })

  it('a long value stands under its label', () => {
    page({ receiverName: 'Олександра-Вікторія Перехрестенко-Заболотна' })
    expect(screen.getByRole('link', { name: /Перехрестенко/ })).toHaveAttribute(
      'data-stacked',
      'true',
    )
    expect(screen.getByRole('link', { name: /Альфа/ })).toHaveAttribute('data-stacked', 'false')
  })

  it('paid and due are two rows', () => {
    page({ settledAmount: '1000.00', settledCurrency: 'USD' })
    expect(facts()).toEqual(
      expect.arrayContaining(['Сплачено|1 000,00 USD', 'До сплати|1 150,00 USD']),
    )
  })

  it('a senior income names the share of the senior and the share of the company apart', () => {
    page({
      type: 'SENIOR_INCOME',
      amount: '1000.00',
      seniorSharePercent: 26,
      seniorSharePercentSource: 'PROJECT',
      salaryMonth: null,
    })
    expect(facts()).toContain('Частка сеньйора|26% за проєктом')
    expect(facts()).toContain('Частка компанії|740,00 USD')
    expect(screen.queryByText(/до отримання/)).not.toBeInTheDocument()
  })

  it.each(['PENDING_PAYMENT', 'PAID'])(
    'the amounts of a payout in %s do not say that the money was paid: the status does',
    async (status) => {
      const tx = {
        type: 'PAYOUT',
        status,
        senderId: 's-1',
        senderName: 'Олег Демо',
        receiverId: null,
        receiverName: null,
        payoutRequestId: 'pr-1',
      }
      const payoutRequest = {
        incomeAmount: '1000',
        payableAmount: '900',
        seniorSharePercent: 10,
        seniorSharePercentSource: 'TEAM',
      }
      env.detail = () => Promise.resolve({ data: { ...TX, ...tx, payoutRequest } })
      page(tx)
      expect(await screen.findByText(/^900,00/)).toBeInTheDocument()
      expect(facts().slice(-3)).toEqual([
        'Дохід сеньйора|1 000,00 USDT',
        'Частка компанії|900,00 USDT',
        'Частка сеньйора|10% за командою',
      ])
      expect(screen.queryByText(/виплачено/i)).not.toBeInTheDocument()
    },
  )

  it('a payout holds the places of its three amounts until they arrive', () => {
    page({ type: 'PAYOUT', status: 'PENDING_PAYMENT', payoutRequestId: 'pr-1', salaryMonth: null })
    expect(facts().slice(-3)).toEqual(['Дохід сеньйора|', 'Частка компанії|', 'Частка сеньйора|'])
  })

  it('says when an income was checked, not who did it', () => {
    page({ type: 'SENIOR_INCOME', validatedAt: '2026-11-17T10:00:00.000Z' })
    expect(facts()).toContain('Перевірено|17 листопада 2026 р.')
  })

  it.each([
    ['REJECTED', 'Reviewed'],
    ['VALIDATED', 'Verified'],
  ] as const)('in English a %s income is «%s» (RF-L-8)', async (status, label) => {
    await loadCatalog('en')
    try {
      page({ type: 'SENIOR_INCOME', status, validatedAt: '2026-11-17T10:00:00.000Z' })
      expect(facts().filter((fact) => fact.endsWith('17 November 2026'))).toEqual([
        `${label}|17 November 2026`,
      ])
    } finally {
      await loadCatalog('uk')
    }
  })
})

describe('the actions', () => {
  const header = () => within(screen.getByTestId('detail-header'))
  const footer = () => within(screen.getByTestId('row-action-buttons'))
  const footerNames = () =>
    footer()
      .getAllByRole('button')
      .map((b) => b.textContent)

  it('edit and «…» stand in the header, the money actions alone in the footer', async () => {
    const h = handlers()
    page({}, h)
    expect(footerNames()).toEqual(['Розрахуватися', 'Додати частину зарплати'])
    fireEvent.click(header().getByRole('button', { name: 'Редагувати' }))
    expect(h.onAdminEdit).toHaveBeenCalledTimes(1)
    await userEvent.click(header().getByRole('button', { name: 'Інші дії' }))
    const items = screen.getAllByRole('menuitem')
    expect(items.map((i) => i.textContent)).toEqual(['Видалити'])
    expect(items[0]).toHaveClass('text-destructive')
  })

  it('the receipt is offered once, in its own section', () => {
    const h = handlers()
    page({}, h)
    fireEvent.click(screen.getByRole('button', { name: 'Прикріпити чек' }))
    expect(h.onAttachReceipt).toHaveBeenCalledTimes(1)
  })

  it('a deleted row offers only «Відновити»', () => {
    page({ deletedAt: '2026-11-20T00:00:00.000Z' })
    expect(footerNames()).toEqual(['Відновити'])
    expect(header().queryByRole('button', { name: 'Редагувати' })).not.toBeInTheDocument()
    expect(header().queryByRole('button', { name: 'Інші дії' })).not.toBeInTheDocument()
  })
})

describe('the container', () => {
  it.each(['mobile', 'tablet'] as const)('%s: a screen of its own, the arrow leaves it', (at) => {
    env.device = at
    const { onClose } = page()
    const own = within(screen.getByTestId('transaction-detail-page'))
    fireEvent.click(own.getByRole('button', { name: 'Назад' }))
    expect(onClose).toHaveBeenCalled()
    expect(own.queryByRole('button', { name: 'Закрити' })).not.toBeInTheDocument()
  })

  it('an address opened before the list came shows the rows of the card as a placeholder', () => {
    show(<TransactionDetailDialog tx={null} isPending onClose={() => {}} />)
    expect(facts()).toEqual(['Тип|', 'Платник|', 'Отримувач|', 'Валюта|', 'Дата|'])
  })

  it('desktop: a dialog', () => {
    env.device = 'desktop'
    page()
    expect(screen.queryByTestId('transaction-detail-page')).not.toBeInTheDocument()
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Деталі транзакції')
  })

  it('the panel shows the keys, and E inside it edits', () => {
    const h = handlers()
    show(<TransactionDetailPane tx={TX} actions={h} onClose={() => {}} />)
    const pane = screen.getByTestId('transaction-detail-pane')
    const close = within(pane).getByRole('button', { name: 'Закрити' })
    fireEvent.keyDown(close, { key: 'e' })
    expect(h.onAdminEdit).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(close, { key: 'e', metaKey: true })
    expect(h.onAdminEdit).toHaveBeenCalledTimes(1)
    expect(
      within(pane)
        .getAllByTestId('detail-key')
        .map((k) => k.textContent),
    ).toEqual(['E', 'Esc'])
  })
})
