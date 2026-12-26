/**
 * Field parity (Task 1.3, AC 1): for every kind and role the request body is what the old create
 * dialog sent for the same input. `KEY` stands for the idempotency key of the attempt.
 *
 * The bodies were captured from the old form: this file, copied into a detached checkout of
 * b88303ba2, passes there unchanged (`npx vitest run <this file> --project default`). The order of
 * the JSON keys is not compared. Neither form offers an ADMIN the PROJECT scope of an expense, nor
 * a MANAGER a file upload here, so those two cannot be driven; `create-request.test.ts` pins the
 * ADMIN project body. The key of the manager payout came with #1779.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { me, post } = vi.hoisted(() => ({
  me: { id: '', role: '', displayName: 'Тест' },
  post: vi.fn((url: string, _body: object) =>
    Promise.resolve({ data: url === '/documents' ? { id: 'doc-9' } : {} }),
  ),
}))
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<object>()),
  useBlocker: () => ({ status: 'idle' }),
}))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { ...me } }) }))
vi.mock('@/lib/axios', () => ({
  api: {
    post,
    get: (url: string) =>
      Promise.resolve({
        data: url.startsWith('/projects')
          ? [
              project('Альфа', {
                seniorId: '11111111-1111-4111-8111-111111111111',
                managerId: 'mgr',
              }),
              project('Бета', { seniorId: 'sen', paymentType: 'USDT', managerId: 'mgr' }),
              project('Гамма', { seniorId: 'sen' }),
              project('Дельта', { seniorId: 'sen', dropId: 'drp' }),
              project('Епсилон', { seniorId: 'mgr', managerId: 'mgr' }),
            ]
          : url.startsWith('/users')
            ? [
                {
                  id: '11111111-1111-4111-8111-111111111111',
                  displayName: 'Адміністратор 1',
                  role: 'ADMIN',
                },
                {
                  id: '22222222-2222-4222-8222-222222222222',
                  displayName: 'Адміністратор 2',
                  role: 'ADMIN',
                },
                { id: 'mgr', displayName: 'Менеджер 1', role: 'MANAGER' },
                { id: 'jun', displayName: 'Розробник 1', role: 'JUNIOR' },
              ]
            : url.startsWith('/finance/salary-recipients')
              ? [
                  {
                    id: '33333333-3333-4333-8333-333333333333',
                    displayName: 'Розробник 1',
                    role: 'JUNIOR',
                  },
                ]
              : url.startsWith('/finance/cash-parties')
                ? [
                    { id: '11111111-1111-4111-8111-111111111111', displayName: 'Адміністратор 1' },
                    { id: '22222222-2222-4222-8222-222222222222', displayName: 'Адміністратор 2' },
                  ]
                : url.startsWith('/finance/exchange-rate')
                  ? { usdUah: '40', usdtUah: '40', eurUah: '44', date: '20261220' }
                  : [],
      }),
  },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/telemetry', () => ({ trackFeatureClick: vi.fn() }))

function project(name: string, over: object) {
  return { id: `p-${name}`, name, paymentType: 'FOP', status: 'ACTIVE', ...over }
}

import { CreateTransactionDialog } from '../CreateTransactionDialog'
import type { SalaryPrefill } from '../create-transaction/shared'

const CARD = 'https://drive.google.com/receipt'
const HASH = `https://etherscan.io/tx/0x${'ab'.repeat(32)}`

async function choose(trigger: HTMLElement, option: string | RegExp) {
  fireEvent.click(trigger)
  fireEvent.click(await within(screen.getByRole('listbox')).findByText(option))
}
const kind = (type: string) => async () => {
  const trigger = screen.queryByTestId('create-transaction-kind-trigger')
  if (trigger) fireEvent.click(trigger)
  fireEvent.click(await screen.findByTestId(`create-transaction-type-${type}`))
}
const select = (testId: string, option: string | RegExp) => async () =>
  choose(await screen.findByTestId(testId), option)
const type = (testId: string, value: string) => () =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } })

const projectIs = (name: string) => select('create-transaction-project-trigger', name)
const receiverIs = (name: string) => select('admin-income-receiver-trigger', name)
const amount = (value: string) => type('amount-currency-amount-input', value)
const currency = (code: string) => () => choose(screen.getByText(/^(USD|USDT)$/), code)
const notes = (value: string) => () =>
  fireEvent.change(
    screen.getAllByRole('textbox').find((field) => field instanceof HTMLTextAreaElement)!,
    { target: { value } },
  )
const link = (value: string) => () => {
  const tab = screen.queryByTestId('receipt-input-mode-url')
  if (tab) fireEvent.click(tab)
  type('receipt-input-url-field', value)()
}

const file = () => async () => {
  fireEvent.change(await screen.findByTestId('receipt-input-file'), {
    target: { files: [new File(['%PDF-'], 'receipt.pdf', { type: 'application/pdf' })] },
  })
  await screen.findByText('receipt.pdf')
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith('/documents', expect.anything(), expect.anything()),
  )
}

type Step = () => unknown
type Case = [string, string, string, Step[], SalaryPrefill?]
const CASES: Case[] = [
  [
    'ADMIN: income',
    '11111111-1111-4111-8111-111111111111',
    'ADMIN',
    [
      kind('admin_income'),
      projectIs('Альфа'),
      receiverIs('Адміністратор 2'),
      amount('1250,50'),
      currency('EUR'),
      link(CARD),
      notes('Опис'),
    ],
  ],
  [
    'ADMIN: income of a USDT project',
    '11111111-1111-4111-8111-111111111111',
    'ADMIN',
    [
      kind('admin_income'),
      projectIs('Бета'),
      receiverIs('Адміністратор 1'),
      amount('100'),
      link(HASH),
    ],
  ],
  [
    'ADMIN: company expense',
    '11111111-1111-4111-8111-111111111111',
    'ADMIN',
    [
      kind('expense'),
      amount('42.15'),
      link(CARD),
      type('create-transaction-expense-category-input', 'Оренда'),
    ],
  ],
  [
    'ADMIN: income with an uploaded receipt',
    '11111111-1111-4111-8111-111111111111',
    'ADMIN',
    [kind('admin_income'), projectIs('Альфа'), receiverIs('Адміністратор 2'), amount('75'), file()],
  ],
  [
    'ADMIN: company expense with an uploaded receipt',
    '11111111-1111-4111-8111-111111111111',
    'ADMIN',
    [
      kind('expense'),
      amount('42.15'),
      file(),
      type('create-transaction-expense-category-input', 'Оренда'),
    ],
  ],
  [
    'ADMIN: payout to a manager with an uploaded receipt',
    '11111111-1111-4111-8111-111111111111',
    'ADMIN',
    [
      kind('manager_payout'),
      select('manager-payout-receiver-trigger', 'Менеджер 1'),
      amount('700'),
      file(),
    ],
  ],
  [
    'ADMIN: expense shared with a manager',
    '11111111-1111-4111-8111-111111111111',
    'ADMIN',
    [
      kind('expense'),
      select('create-transaction-expense-scope-trigger', 'Спільно з менеджером'),
      select('manager-payout-receiver-trigger', 'Менеджер 1'),
      select('create-transaction-expense-kind-trigger', 'Податок'),
      amount('300'),
      currency('UAH'),
      link(CARD),
      type('create-transaction-expense-category-input', 'Податки'),
      notes('Квартал'),
    ],
  ],
  [
    'ADMIN: salary',
    '11111111-1111-4111-8111-111111111111',
    'ADMIN',
    [
      kind('salary'),
      select('create-transaction-receiver-trigger', /Розробник 1/),
      amount('1000'),
      notes('Перша частина'),
    ],
  ],
  [
    'ADMIN: salary part from a row',
    '11111111-1111-4111-8111-111111111111',
    'ADMIN',
    [amount('500')],
    { receiverId: 'jun', salaryMonth: '2026-10', currency: 'UAH' },
  ],
  [
    'ADMIN: payout to a manager',
    '11111111-1111-4111-8111-111111111111',
    'ADMIN',
    [
      kind('manager_payout'),
      select('manager-payout-receiver-trigger', 'Менеджер 1'),
      amount('700'),
      currency('USDT'),
      link(HASH),
    ],
  ],
  ['SENIOR: income', 'sen', 'SENIOR', [projectIs('Гамма'), amount('2400'), link(CARD)]],
  [
    'DROP: income',
    'drp',
    'DROP',
    [projectIs('Дельта'), amount('90.5'), currency('USDT'), link(HASH), notes('За листопад')],
  ],
  [
    'MANAGER: income, himself by default',
    'mgr',
    'MANAGER',
    [kind('admin_income'), projectIs('Епсилон'), amount('800'), link(CARD)],
  ],
  [
    'MANAGER: income received by an ADMIN',
    'mgr',
    'MANAGER',
    [
      kind('admin_income'),
      projectIs('Епсилон'),
      receiverIs('Адміністратор 2'),
      amount('800'),
      link(CARD),
    ],
  ],
  [
    'MANAGER: income of a USDT project',
    'mgr',
    'MANAGER',
    [kind('admin_income'), projectIs('Бета'), amount('60'), link(HASH)],
  ],
  [
    'MANAGER: project expense',
    'mgr',
    'MANAGER',
    [
      kind('expense'),
      projectIs('Епсилон'),
      amount('15'),
      link(CARD),
      type('create-transaction-expense-category-input', 'Сервіс'),
    ],
  ],
  [
    'MANAGER: expense without a project, paid by an ADMIN',
    'mgr',
    'MANAGER',
    [
      kind('expense'),
      select('create-transaction-expense-scope-trigger', 'Без проєкту'),
      select('create-transaction-expense-payer-trigger', 'Адміністратор 1'),
      amount('15'),
      link(CARD),
      type('create-transaction-expense-category-input', 'Сервіс'),
    ],
  ],
  [
    'MANAGER: salary',
    'mgr',
    'MANAGER',
    [
      kind('salary'),
      select('create-transaction-receiver-trigger', /Розробник 1/),
      amount('650'),
      currency('USDT'),
    ],
  ],
]

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-12-20T10:00:00Z'), toFake: ['Date'] })
  await loadCatalog('uk')
  localStorage.clear()
  post.mockClear()
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  vi.useRealTimers()
})

it.each(CASES)('%s', async (_name, id, role, steps, salaryPrefill) => {
  Object.assign(me, { id, role })
  render(
    <I18nTestProvider>
      <QueryClientProvider client={new QueryClient()}>
        <CreateTransactionDialog
          open
          onClose={() => {}}
          {...(salaryPrefill ? { salaryPrefill } : {})}
        />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  for (const step of steps) await step()
  fireEvent.click(screen.getByTestId('create-transaction-submit'))
  const creates = () => post.mock.calls.filter(([url]) => url !== '/documents')
  await waitFor(() => expect(creates()).toHaveLength(1))
  const [url, body] = creates()[0]!
  const sent = JSON.stringify(body).replace(/("idempotencyKey":)"[0-9a-f-]{36}"/, '$1"KEY"')
  const expected = EXPECTED[_name]!
  const space = expected.indexOf(' ')
  expect([url, JSON.parse(sent)]).toEqual([
    expected.slice(0, space),
    JSON.parse(expected.slice(space + 1)),
  ])
})

const EXPECTED: Record<string, string> = {
  'ADMIN: income':
    '/transactions/admin-income {"projectId":"p-Альфа","amount":1250.5,"notes":"Опис","txDate":"2026-12-20","currency":"EUR","receiptDocumentId":null,"receiptExternalUrl":"https://drive.google.com/receipt","receiverId":"22222222-2222-4222-8222-222222222222","idempotencyKey":"KEY"}',
  'ADMIN: income of a USDT project':
    '/finance/usdt-income {"projectId":"p-Бета","amount":100,"notes":null,"txDate":"2026-12-20","currency":"USDT","receiverId":"11111111-1111-4111-8111-111111111111","receiptDocumentId":null,"receiptExternalUrl":"https://etherscan.io/tx/0xabababababababababababababababababababababababababababababababab","idempotencyKey":"KEY"}',
  'ADMIN: company expense':
    '/transactions/expense {"amount":42.15,"notes":null,"txDate":"2026-12-20","currency":"USD","category":"Оренда","receiptDocumentId":null,"receiptExternalUrl":"https://drive.google.com/receipt","fundingSource":"ADMIN_PERSONAL","expenseScope":"GENERAL","idempotencyKey":"KEY"}',
  'ADMIN: expense shared with a manager':
    '/transactions/expense {"amount":300,"notes":"Квартал","txDate":"2026-12-20","currency":"UAH","category":"Податки","receiptDocumentId":null,"receiptExternalUrl":"https://drive.google.com/receipt","fundingSource":"ADMIN_PERSONAL","expenseScope":"MANAGER_SETTLEMENT","managerId":"mgr","expenseCategory":"TAX","idempotencyKey":"KEY"}',
  'ADMIN: salary':
    '/transactions/salary {"receiverId":"jun","amount":1000,"notes":"Перша частина","txDate":"2026-12-20","currency":"USD","salaryMonth":"2026-11","idempotencyKey":"KEY"}',
  'ADMIN: salary part from a row':
    '/transactions/salary {"receiverId":"jun","amount":500,"notes":null,"txDate":"2026-12-20","currency":"UAH","salaryMonth":"2026-10","idempotencyKey":"KEY"}',
  'ADMIN: payout to a manager':
    '/transactions/manager-payout {"receiverId":"mgr","amount":700,"notes":null,"txDate":"2026-12-20","currency":"USDT","receiptDocumentId":null,"receiptExternalUrl":"https://etherscan.io/tx/0xabababababababababababababababababababababababababababababababab","idempotencyKey":"KEY"}',
  'SENIOR: income':
    '/transactions/senior-income {"projectId":"p-Гамма","amount":2400,"notes":null,"txDate":"2026-12-20","currency":"USD","receiptDocumentId":null,"receiptExternalUrl":"https://drive.google.com/receipt","idempotencyKey":"KEY"}',
  'DROP: income':
    '/transactions/drop-income {"projectId":"p-Дельта","amount":90.5,"notes":"За листопад","txDate":"2026-12-20","currency":"USDT","receiptDocumentId":null,"receiptExternalUrl":"https://etherscan.io/tx/0xabababababababababababababababababababababababababababababababab","idempotencyKey":"KEY"}',
  'MANAGER: income, himself by default':
    '/transactions/admin-income {"projectId":"p-Епсилон","amount":800,"notes":null,"txDate":"2026-12-20","currency":"USD","receiptDocumentId":null,"receiptExternalUrl":"https://drive.google.com/receipt","idempotencyKey":"KEY"}',
  'MANAGER: income received by an ADMIN':
    '/transactions/admin-income {"projectId":"p-Епсилон","amount":800,"notes":null,"txDate":"2026-12-20","currency":"USD","receiptDocumentId":null,"receiptExternalUrl":"https://drive.google.com/receipt","receiverId":"22222222-2222-4222-8222-222222222222","idempotencyKey":"KEY"}',
  'MANAGER: income of a USDT project':
    '/finance/usdt-income {"projectId":"p-Бета","amount":60,"notes":null,"txDate":"2026-12-20","currency":"USDT","receiverId":"mgr","receiptDocumentId":null,"receiptExternalUrl":"https://etherscan.io/tx/0xabababababababababababababababababababababababababababababababab","idempotencyKey":"KEY"}',
  'MANAGER: project expense':
    '/transactions/expense {"amount":15,"notes":null,"txDate":"2026-12-20","currency":"USD","category":"Сервіс","receiptDocumentId":null,"receiptExternalUrl":"https://drive.google.com/receipt","fundingSource":"ADMIN_PERSONAL","expenseScope":"PROJECT","projectId":"p-Епсилон","idempotencyKey":"KEY"}',
  'MANAGER: expense without a project, paid by an ADMIN':
    '/transactions/expense {"amount":15,"notes":null,"txDate":"2026-12-20","currency":"USD","category":"Сервіс","receiptDocumentId":null,"receiptExternalUrl":"https://drive.google.com/receipt","fundingSource":"ADMIN_PERSONAL","expenseScope":"MANAGER_SETTLEMENT","managerId":"mgr","expenseCategory":"OTHER","payerAdminId":"11111111-1111-4111-8111-111111111111","idempotencyKey":"KEY"}',
  'MANAGER: salary':
    '/transactions/salary {"receiverId":"33333333-3333-4333-8333-333333333333","amount":650,"notes":null,"txDate":"2026-12-20","currency":"USDT","salaryMonth":"2026-12","idempotencyKey":"KEY"}',
  'ADMIN: income with an uploaded receipt':
    '/transactions/admin-income {"projectId":"p-Альфа","amount":75,"notes":null,"txDate":"2026-12-20","currency":"USD","receiptDocumentId":"doc-9","receiptExternalUrl":null,"receiverId":"22222222-2222-4222-8222-222222222222","idempotencyKey":"KEY"}',
  'ADMIN: company expense with an uploaded receipt':
    '/transactions/expense {"amount":42.15,"notes":null,"txDate":"2026-12-20","currency":"USD","category":"Оренда","receiptDocumentId":"doc-9","receiptExternalUrl":null,"fundingSource":"ADMIN_PERSONAL","expenseScope":"GENERAL","idempotencyKey":"KEY"}',
  'ADMIN: payout to a manager with an uploaded receipt':
    '/transactions/manager-payout {"receiverId":"mgr","amount":700,"notes":null,"txDate":"2026-12-20","currency":"USD","receiptDocumentId":"doc-9","receiptExternalUrl":null,"idempotencyKey":"KEY"}',
}
