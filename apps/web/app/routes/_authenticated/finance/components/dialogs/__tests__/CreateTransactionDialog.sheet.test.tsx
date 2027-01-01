/**
 * The add-transaction sheet itself (Task 1.3, slice 1a): what is prefilled, when a close asks first,
 * what a submit does with wrong fields, and the state while the request is on its way.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeviceClass } from '@/hooks/use-device-class'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const env = vi.hoisted(() => ({
  me: { id: 'adm', role: 'ADMIN', displayName: 'Тест' },
  device: 'desktop' as DeviceClass,
  fine: true,
  projects: [] as object[] | Promise<never>,
  users: [] as object[] | Promise<never>,
  recipients: [] as object[] | Promise<never>,
  answers: [] as { ok: (v: unknown) => void; fail: (e: unknown) => void }[],
}))
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<object>()),
  useBlocker: () => ({ status: 'idle' }),
}))
vi.mock('@/hooks/use-device-class', async (original) => ({
  ...(await original<object>()),
  useDeviceClass: () => env.device,
}))
vi.mock('@/hooks/use-media-query', async (orig) => ({
  ...(await orig<object>()),
  useMediaQuery: () => env.fine,
}))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: env.me }) }))
vi.mock('@/lib/axios', () => ({
  api: {
    get: (url: string) =>
      url.startsWith('/projects')
        ? Promise.resolve(env.projects).then((data) => ({ data }))
        : url.startsWith('/users')
          ? Promise.resolve(env.users).then((data) => ({ data }))
          : Promise.resolve({
              data: url.startsWith('/finance/exchange-rate')
                ? { usdUah: '40', usdtUah: '40', eurUah: '44', date: '20261220' }
                : [],
            }),
  },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/telemetry', () => ({ trackFeatureClick: vi.fn() }))
const { write } = vi.hoisted(() => ({ write: vi.fn() }))
vi.mock('../../../api', () => ({
  PARTNER_ACCOUNTS_QUERY_KEY: ['partner-accounts'],
  partnerAccountsApi: { list: () => new Promise(() => {}) },
  financeApi: {
    createSalary: write,
    createAdminIncome: write,
    createManagerPayout: write,
    getSalaryRecipients: () => Promise.resolve(env.recipients),
  },
}))

import { CreateTransactionDialog } from '../CreateTransactionDialog'
import type { SalaryPrefill } from '../create-transaction/shared'
import { resetCreateDrafts } from '../../../create-drafts'
import { cancelForm, pickKind } from './pick-kind'

const KEY = 'crm:new-transaction:adm'
const PROJECTS = [
  { id: 'p-own', name: 'Альфа', seniorId: 'adm', paymentType: 'FOP', status: 'ACTIVE' },
  { id: 'p-usdt', name: 'Бета', seniorId: 'sen', paymentType: 'USDT', status: 'ACTIVE' },
]
const USERS = [
  { id: 'adm', displayName: 'Віктор', role: 'ADMIN' },
  { id: 'jun', displayName: 'Олег', role: 'JUNIOR' },
  { id: 'mgr', displayName: 'Ірина', role: 'MANAGER' },
]
const byId = (id: string) => screen.getByTestId(`create-transaction-${id}`)
const queryId = (id: string) => screen.queryByTestId(`create-transaction-${id}`)
const amount = () => screen.getByTestId('amount-currency-amount-input')
const type = (value: string) => fireEvent.change(amount(), { target: { value } })
const submit = () => fireEvent.click(byId('submit'))
const pill = () => byId('kind-trigger')

const onClose = vi.fn()
let reopen: () => void
function open(salaryPrefill?: SalaryPrefill) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = (isOpen: boolean) => (
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <CreateTransactionDialog
          open={isOpen}
          onClose={onClose}
          {...(salaryPrefill && { salaryPrefill })}
        />
      </QueryClientProvider>
    </I18nTestProvider>
  )
  const view = render(tree(true))
  onClose.mockImplementation(() => view.rerender(tree(false)))
  reopen = () => view.rerender(tree(true))
}
async function fillSalary(value = '100') {
  pickKind('salary')
  fireEvent.click(byId('receiver-trigger'))
  fireEvent.click(await within(screen.getByRole('listbox')).findByText(/Олег/))
  type(value)
}
async function sendSalary() {
  await fillSalary()
  submit()
  await waitFor(() => expect(env.answers).toHaveLength(1))
}
const remember = (choice: object) => localStorage.setItem(KEY, JSON.stringify(choice))

beforeEach(async () => {
  await loadCatalog('uk')
  localStorage.clear()
  resetCreateDrafts()
  vi.clearAllMocks()
  Object.assign(env, {
    me: { id: 'adm', role: 'ADMIN', displayName: 'Тест' },
    device: 'desktop',
    fine: true,
    projects: PROJECTS,
    users: USERS,
    recipients: [{ id: 'out', displayName: 'Олег', role: 'HR' }],
    answers: [],
  })
  write.mockImplementation(() => new Promise((ok, fail) => void env.answers.push({ ok, fail })))
})

describe('prefill', () => {
  it('a first form opens on the first kind, in USD, with today and no project', () => {
    open()
    expect(pill()).toHaveTextContent('Дохід з проєкту')
    expect(screen.getByText('USD')).toBeInTheDocument()
    expect(byId('project-trigger')).toHaveTextContent('Виберіть проєкт')
    expect(byId('date')).toHaveTextContent(/^Сьогодні, \d\d\.\d\d\.\d{4}$/)
  })

  it('the kind, currency and project saved last come back; the amount does not', async () => {
    remember({ type: 'ADMIN_INCOME', currency: 'EUR', projectId: 'p-own' })
    open()
    await waitFor(() => expect(byId('project-trigger')).toHaveTextContent('Альфа'))
    expect(screen.getByText('EUR')).toBeInTheDocument()
    expect(amount()).toHaveValue('')
  })

  it('a saved form is what the next one starts from', async () => {
    open()
    await sendSalary()
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({
      type: 'SALARY',
      currency: 'USD',
      projectId: '',
    })
    expect(onClose).toHaveBeenCalledTimes(1)
    reopen()
    expect(pill()).toHaveTextContent('Зарплата')
    expect(amount()).toHaveValue('')
  })

  it('a remembered project that is gone is dropped', async () => {
    remember({ type: 'ADMIN_INCOME', currency: 'USD', projectId: 'p-archived' })
    open()
    await waitFor(() => {
      submit()
      expect(byId('error-project')).toHaveTextContent('Виберіть проєкт')
    })
  })

  it.each([
    ['ADMIN', 'ADMIN_INCOME', { seniorId: 'sen', paymentType: 'FOP' }],
    ['SENIOR', 'SENIOR_INCOME', { seniorId: 'adm', paymentType: 'USDT' }],
    ['DROP', 'DROP_INCOME', { seniorId: 'sen', dropId: 'other', paymentType: 'FOP' }],
  ])('%s: a remembered project he can no longer use is dropped', async (role, kind, over) => {
    env.me = { id: 'adm', role, displayName: 'Тест' }
    env.projects = [{ id: 'p-was', name: 'Колишній', status: 'ACTIVE', ...over }]
    remember({ type: kind, currency: 'USD', projectId: 'p-was' })
    open()
    await waitFor(() => {
      submit()
      expect(byId('error-project')).toHaveTextContent('Виберіть проєкт')
    })
  })

  it('a remembered project does not pass while the list is still loading', () => {
    env.projects = new Promise<never>(() => {})
    remember({ type: 'ADMIN_INCOME', currency: 'USD', projectId: 'p-own' })
    open()
    submit()
    expect(byId('error-project')).toHaveTextContent('Список ще завантажується')
  })

  it.each([
    ['a kind this role cannot create', { type: 'SENIOR_INCOME', currency: 'EUR', projectId: '' }],
    ['an unknown currency', { type: 'SALARY', currency: 'XXX', projectId: '' }],
    ['something else', 'nonsense'],
  ])('%s in the storage is ignored', (_name, stored) => {
    remember(stored as object)
    open()
    expect(pill()).toHaveTextContent('Дохід з проєкту')
    expect(screen.getByText('USD')).toBeInTheDocument()
  })

  it('a MANAGER keeps the defaults of his form, and nothing is remembered for him', async () => {
    env.me = { id: 'adm', role: 'MANAGER', displayName: 'Тест' }
    remember({ type: 'EXPENSE', currency: 'EUR', projectId: '' })
    open()
    expect(pill()).toHaveTextContent('Дохід з проєкту')
    await sendSalary()
    expect(JSON.parse(localStorage.getItem(KEY)!)).toMatchObject({ type: 'EXPENSE' })
  })

  it('a salary part comes from its row, not from the last form, and is not remembered', async () => {
    remember({ type: 'EXPENSE', currency: 'EUR', projectId: '' })
    open({ receiverId: 'jun', salaryMonth: '2026-04', currency: 'USD' })
    expect(screen.getByRole('heading', { name: 'Частина зарплати' })).toBeInTheDocument()
    expect(pill()).toHaveTextContent('Зарплата')
    await waitFor(() => expect(byId('receiver-trigger')).toHaveTextContent('Олег'))
    type('50')
    submit()
    await waitFor(() => expect(env.answers).toHaveLength(1))
    expect(JSON.parse(localStorage.getItem(KEY)!)).toMatchObject({ type: 'EXPENSE' })
  })
})

describe('closing', () => {
  it('a form without input closes at once', () => {
    open()
    fireEvent.click(byId('cancel'))
    expect(queryId('dirty-close')).not.toBeInTheDocument()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('another kind alone is not input', () => {
    open()
    pickKind('expense')
    fireEvent.click(byId('cancel'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a typed amount asks first; «Залишитися» keeps the form', () => {
    open()
    type('1250.5')
    fireEvent.click(byId('cancel'))
    expect(onClose).not.toHaveBeenCalled()
    const ask = screen.getByRole('alertdialog', { name: 'Вийти без збереження?' })
    expect(ask).toHaveTextContent(/Сума \+1\s250,50\sUSD не збережеться\./)
    fireEvent.click(byId('dirty-close-safe'))
    expect(queryId('dirty-close')).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect((amount() as HTMLInputElement).value).toMatch(/^1\s250,50$/)
  })

  it('«Вийти» closes once and the next form is empty', () => {
    open()
    type('12')
    cancelForm()
    expect(onClose).toHaveBeenCalledTimes(1)
    reopen()
    expect(queryId('dirty-close')).not.toBeInTheDocument()
    expect(amount()).toHaveValue('')
  })

  it('an expense is named with a minus', () => {
    open()
    pickKind('expense')
    type('12')
    fireEvent.click(byId('cancel'))
    expect(byId('dirty-close')).toHaveTextContent(/Сума −12,00\sUSD не збережеться\./)
  })

  it('a receipt link counts as input, with and without an amount', () => {
    open()
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    expect(screen.getByTestId('receipt-input-url-field')).toHaveAttribute('placeholder', 'https://')
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://drive.google.com/receipt' },
    })
    fireEvent.click(byId('cancel'))
    expect(byId('dirty-close')).toHaveTextContent('Введені дані не збережуться.')
    fireEvent.click(byId('dirty-close-safe'))
    type('12')
    fireEvent.click(byId('cancel'))
    expect(byId('dirty-close')).toHaveTextContent(/Сума \+12,00\sUSD і чек не збережуться\./)
  })

  it('a description alone and a category alone are input', () => {
    open()
    fireEvent.change(screen.getByLabelText('Опис'), { target: { value: 'Хостинг' } })
    fireEvent.click(byId('cancel'))
    expect(byId('dirty-close')).toBeInTheDocument()
    fireEvent.click(byId('dirty-close-safe'))
    fireEvent.change(screen.getByLabelText('Опис'), { target: { value: '' } })
    pickKind('expense')
    fireEvent.change(byId('expense-category-input'), { target: { value: 'Хостинг' } })
    fireEvent.click(byId('cancel'))
    expect(byId('dirty-close')).toBeInTheDocument()
  })

  it('Escape asks too', () => {
    open()
    type('12')
    fireEvent.keyDown(amount(), { key: 'Escape' })
    expect(byId('dirty-close')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  describe('input is what differs from the values the form opened with (M-5)', () => {
    const part = { receiverId: 'jun', salaryMonth: '2026-04', currency: 'EUR' } as const
    const asks = () => {
      fireEvent.click(byId('cancel'))
      return queryId('dirty-close') !== null
    }
    const pick = async (trigger: HTMLElement, option: RegExp) => {
      fireEvent.click(trigger)
      fireEvent.click(await within(screen.getByRole('listbox')).findByText(option))
    }
    const currency = () => screen.getByRole('combobox', { name: /^Валюта/ })

    it('a salary part as its row filled it closes at once', () => {
      open(part)
      expect(asks()).toBe(false)
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('the last choice, prefilled, closes at once', async () => {
      remember({ type: 'ADMIN_INCOME', currency: 'EUR', projectId: 'p-own' })
      open()
      await waitFor(() => expect(byId('project-trigger')).toHaveTextContent('Альфа'))
      expect(asks()).toBe(false)
    })

    it('another month in the salary part asks', async () => {
      open(part)
      fireEvent.click(byId('salary-month-select'))
      fireEvent.click(await screen.findByTestId('salary-month-option-05'))
      expect(asks()).toBe(true)
    })

    it('a picked project alone asks', async () => {
      open()
      await pick(byId('project-trigger'), /Альфа/)
      expect(asks()).toBe(true)
    })

    it('a picked currency asks, and picked back it does not', async () => {
      open(part)
      await pick(currency(), /^USD$/)
      expect(asks()).toBe(true)
      fireEvent.click(byId('dirty-close-safe'))
      await pick(currency(), /^EUR$/)
      expect(asks()).toBe(false)
    })
  })

  it('a single-kind role has no picker and its own title', () => {
    env.me = { id: 'sen', role: 'SENIOR', displayName: 'Тест' }
    open()
    expect(screen.getByRole('heading', { name: 'Новий дохід' })).toBeInTheDocument()
    expect(queryId('kind-trigger')).not.toBeInTheDocument()
  })
})

describe('wrong fields', () => {
  it('nothing is wrong before a submit; the submit marks them and focuses the first', async () => {
    open()
    pickKind('salary')
    expect(queryId('error-amount')).not.toBeInTheDocument()
    expect(queryId('field-error-summary')).not.toBeInTheDocument()
    submit()
    expect(byId('error-amount')).toHaveTextContent('Вкажіть коректну суму')
    expect(byId('field-error-summary')).toHaveTextContent('Заповніть виділені поля')
    await waitFor(() => expect(amount()).toHaveFocus())
    expect(write).not.toHaveBeenCalled()
  })

  it('a second failed submit brings the focus back again', async () => {
    open()
    submit()
    await waitFor(() => expect(amount()).toHaveFocus())
    byId('submit').focus()
    submit()
    await waitFor(() => expect(amount()).toHaveFocus())
  })

  it('the message goes the moment the field is valid', () => {
    open()
    submit()
    type('5')
    expect(queryId('error-amount')).not.toBeInTheDocument()
  })

  it('leaving a wrong amount shows its message; leaving an empty one does not', () => {
    open()
    fireEvent.blur(amount())
    expect(queryId('error-amount')).not.toBeInTheDocument()
    type('0')
    fireEvent.blur(amount())
    expect(byId('error-amount')).toHaveTextContent('Вкажіть коректну суму')
  })

  it('another kind starts without the old messages', () => {
    open()
    submit()
    pickKind('expense')
    expect(queryId('error-amount')).not.toBeInTheDocument()
  })

  it('a list that is still loading is not called a missing choice', async () => {
    env.projects = new Promise<never>(() => {})
    open()
    submit()
    expect(byId('error-project')).toHaveTextContent('Список ще завантажується')
    expect(screen.queryByTestId('create-lists-load-error')).not.toBeInTheDocument()
  })

  it('the same for the people', () => {
    env.users = new Promise<never>(() => {})
    open()
    submit()
    expect(screen.getByTestId('admin-income-error-receiver')).toHaveTextContent(
      'Список ще завантажується',
    )
  })

  it.each([
    ['still loading', () => new Promise<never>(() => {}), 'Список ще завантажується'],
    ['failed', () => Promise.reject(new Error('x')), 'Виберіть співробітника'],
    ['loaded', () => [], 'Виберіть співробітника'],
  ])('a MANAGER whose salary recipients are %s', async (_name, recipients, message) => {
    env.me = { id: 'adm', role: 'MANAGER', displayName: 'Тест' }
    // His own `/users` never answers here: the salary form does not wait for it.
    env.users = new Promise<never>(() => {})
    env.recipients = recipients()
    open()
    pickKind('salary')
    await act(async () => {})
    submit()
    await waitFor(() => expect(byId('error-receiver')).toHaveTextContent(message))
  })

  it.each([
    ['projects', 'create-transaction-projects-error', 'Не вдалося завантажити список проєктів.'],
    ['users', 'create-lists-load-error', 'Не вдалося завантажити списки для форми'],
  ] as const)(
    'a failed list of %s says so and loads again on a press',
    async (list, alert, text) => {
      const loaded = env[list]
      env[list] = Promise.reject(new Error('x'))
      open()
      const notice = await screen.findByTestId(alert)
      expect(notice).toHaveTextContent(text)
      submit()
      expect(screen.queryByText('Список ще завантажується')).toBeNull()
      env[list] = loaded
      fireEvent.click(within(notice).getByRole('button', { name: 'Повторити' }))
      await waitFor(() => expect(screen.queryByTestId(alert)).not.toBeInTheDocument())
    },
  )

  it('the next form does not show the failure of the last one while its people load', async () => {
    env.users = Promise.reject(new Error('x'))
    open()
    await screen.findByTestId('create-lists-load-error')
    cancelForm()
    env.users = new Promise<never>(() => {})
    reopen()
    expect(byId('dialog')).toBeInTheDocument()
    expect(screen.queryByTestId('create-lists-load-error')).not.toBeInTheDocument()
  })

  it('another project takes the message of the receiver away and leaves the others', async () => {
    open()
    submit()
    expect(screen.getByTestId('admin-income-error-receiver')).toBeInTheDocument()
    fireEvent.click(byId('project-trigger'))
    fireEvent.click(await within(screen.getByRole('listbox')).findByText('Альфа'))
    expect(screen.queryByTestId('admin-income-error-receiver')).not.toBeInTheDocument()
    expect(byId('error-amount')).toBeInTheDocument()
  })
})

describe('keyboard', () => {
  it('Enter in a field submits under a fine pointer', async () => {
    open()
    await fillSalary()
    fireEvent.keyDown(amount(), { key: 'Enter' })
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1))
  })

  it('Enter on a touch keyboard only puts it away', async () => {
    env.fine = false
    open()
    await fillSalary()
    amount().focus()
    await act(async () => void fireEvent.keyDown(amount(), { key: 'Enter' }))
    expect(amount()).not.toHaveFocus()
    expect(byId('submit')).toHaveAttribute('aria-disabled', 'false')
    expect(write).not.toHaveBeenCalled()
  })

  it.each(['metaKey', 'ctrlKey'])('Enter with %s submits from the description', async (key) => {
    open()
    await fillSalary()
    const notes = screen.getByLabelText('Опис')
    await act(async () => void fireEvent.keyDown(notes, { key: 'Enter' }))
    expect(byId('submit')).toHaveAttribute('aria-disabled', 'false')
    fireEvent.keyDown(notes, { key: 'Enter', [key]: true })
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1))
  })

  it('⌘Enter submits from the header and the footer of the sheet too', async () => {
    open()
    await fillSalary()
    expect(fireEvent.keyDown(byId('cancel'), { key: 'Enter', metaKey: true })).toBe(false)
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1))
  })

  it('a plain Enter on a button stays the press of that button', async () => {
    open()
    await fillSalary()
    expect(fireEvent.keyDown(byId('cancel'), { key: 'Enter' })).toBe(true)
    expect(write).not.toHaveBeenCalled()
  })

  it('⌘Enter inside an open picker belongs to the picker', async () => {
    open()
    await fillSalary()
    fireEvent.click(byId('receiver-trigger'))
    const list = screen.getByRole('listbox')
    fireEvent.keyDown(within(list).getByText(/Олег/), { key: 'Enter', metaKey: true })
    fireEvent.keyDown(byId('receiver-trigger'), { key: 'Enter', metaKey: true })
    expect(write).not.toHaveBeenCalled()
  })

  it('⌘Enter in the question about leaving sends nothing', async () => {
    open()
    await fillSalary()
    fireEvent.click(byId('cancel'))
    fireEvent.keyDown(byId('dirty-close-safe'), { key: 'Enter', metaKey: true })
    expect(write).not.toHaveBeenCalled()
  })

  it('Enter on a touch keyboard moves on to the next field that is still needed', () => {
    env.fine = false
    open()
    pickKind('salary')
    type('100')
    amount().focus()
    fireEvent.keyDown(amount(), { key: 'Enter' })
    expect(byId('receiver-trigger')).toHaveFocus()
    expect(write).not.toHaveBeenCalled()
  })

  it('Enter that confirms an input-method word does not submit', async () => {
    open()
    await fillSalary()
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    Object.defineProperty(event, 'isComposing', { value: true })
    await act(async () => void amount().dispatchEvent(event))
    expect(byId('submit')).toHaveAttribute('aria-disabled', 'false')
    expect(write).not.toHaveBeenCalled()
  })

  it('any other key submits nothing', async () => {
    open()
    await fillSalary()
    await act(async () => void fireEvent.keyDown(amount(), { key: '5' }))
    expect(write).not.toHaveBeenCalled()
  })

  it('the key hints stand only under a fine pointer', () => {
    open()
    expect(screen.getByText('Esc')).toBeInTheDocument()
    expect(screen.getByText('⌘↵')).toBeInTheDocument()
  })

  it('no key hints under a finger', () => {
    env.fine = false
    open()
    expect(screen.queryByText('Esc')).not.toBeInTheDocument()
    expect(screen.queryByText('⌘↵')).not.toBeInTheDocument()
  })
})

describe('first focus', () => {
  it('desktop starts at the amount', async () => {
    open()
    await waitFor(() => expect(amount()).toHaveFocus())
  })

  it.each(['mobile', 'tablet'] as const)(
    '%s starts at the receipt, so the keyboard stays closed',
    async (device) => {
      Object.assign(env, { device, fine: false })
      open()
      await waitFor(() => expect(screen.getByRole('button', { name: /^Додати чек/ })).toHaveFocus())
    },
  )

  it('a phone form that takes a link only does not open the keyboard', async () => {
    Object.assign(env, { device: 'mobile', fine: false })
    remember({ type: 'ADMIN_INCOME', currency: 'USDT', projectId: '' })
    open()
    await waitFor(() => expect(byId('cancel')).toHaveFocus())
    expect(amount()).not.toHaveFocus()
  })

  it('a phone form without a receipt starts at the amount', async () => {
    Object.assign(env, { device: 'mobile', fine: false })
    remember({ type: 'SALARY', currency: 'USD', projectId: '' })
    open({ receiverId: 'jun', salaryMonth: '2026-04', currency: 'USD' })
    await waitFor(() => expect(amount()).toHaveFocus())
  })
})

describe('the income of a drop', () => {
  it('says that it waits for validation; the income of a senior does not', () => {
    env.me = { id: 'drp', role: 'DROP', displayName: 'Тест' }
    open()
    expect(screen.getByText('Дохід очікуватиме валідації')).toBeInTheDocument()
  })

  it('no such line for a SENIOR', () => {
    env.me = { id: 'sen', role: 'SENIOR', displayName: 'Тест' }
    open()
    expect(screen.queryByText('Дохід очікуватиме валідації')).not.toBeInTheDocument()
  })
})
