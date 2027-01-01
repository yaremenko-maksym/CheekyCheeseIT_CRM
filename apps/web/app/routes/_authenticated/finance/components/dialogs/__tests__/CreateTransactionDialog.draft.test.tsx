/**
 * The add-transaction sheet and the draft it sends (Task 1.3, slice 1b): the sheet closes at once,
 * a kept draft opens again.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MessageDescriptor } from '@lingui/core'
import { i18n } from '@lingui/core'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const env = vi.hoisted(() => ({
  me: { id: 'adm', role: 'ADMIN', displayName: 'Віктор' },
  device: 'desktop',
  /** The payment type of «Бета», which its admin can change at any time. */
  paymentType: 'FOP',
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
  useMediaQuery: () => true,
}))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: env.me }) }))
vi.mock('@/lib/axios', () => ({
  api: {
    get: (url: string) =>
      Promise.resolve({
        headers: {},
        data: url.startsWith('/projects')
          ? [
              {
                id: 'p0',
                name: 'Бета',
                seniorId: 'adm',
                dropId: 'adm',
                managerId: 'mgr',
                paymentType: env.paymentType,
                status: 'ACTIVE',
              },
              {
                id: 'p1',
                name: 'Альфа',
                seniorId: 'adm',
                dropId: 'adm',
                paymentType: 'FOP',
                status: 'ACTIVE',
              },
            ]
          : url.startsWith('/users')
            ? [
                { id: 'adm', displayName: 'Віктор', role: 'ADMIN' },
                { id: 'jun', displayName: 'Олег', role: 'JUNIOR' },
                { id: 'mgr', displayName: 'Ірина', role: 'MANAGER' },
              ]
            : [],
      }),
  },
}))
vi.mock('../create-transaction/receipt-upload', async (original) => {
  const actual = await original<typeof import('../create-transaction/receipt-upload')>()
  return { ...actual, dropReceiptUpload: vi.fn(actual.dropReceiptUpload) }
})
vi.mock('@/lib/telemetry', () => ({ trackFeatureClick: vi.fn() }))
type Snack = { message: MessageDescriptor; action?: { label: MessageDescriptor; run: () => void } }
const { snackbar } = vi.hoisted(() => ({ snackbar: vi.fn() }))
vi.mock('@/lib/undo-toast', () => ({ snackbar }))
const { write, openSavedRow } = vi.hoisted(() => ({ write: vi.fn(), openSavedRow: vi.fn() }))
vi.mock('../../../open-saved-row', () => ({ openSavedRow }))
vi.mock('../../../api', () => ({
  PARTNER_ACCOUNTS_QUERY_KEY: ['partner-accounts'],
  partnerAccountsApi: { list: () => new Promise(() => {}) },
  financeApi: {
    createSalary: write,
    createExpense: write,
    createAdminIncome: (data: unknown) => write(data, 'plain'),
    declareUsdtProjectIncome: (data: unknown) => write(data, 'usdt'),
    createSeniorIncome: write,
    createDropIncome: write,
    createManagerPayout: write,
    getCashParties: () => Promise.resolve([{ id: 'boss', displayName: 'Максим' }]),
    getSalaryRecipients: () => Promise.resolve([{ id: 'out', displayName: 'Олег', role: 'HR' }]),
  },
}))

import {
  getCreateDraft,
  openDraft,
  openPrefilled,
  resetCreateDrafts,
  sendCreate,
} from '../../../create-drafts'
import { emptyReceiptState } from '../../ReceiptInput'
import { answers, content, http, noAnswer } from '../../../__tests__/draft-fixtures'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { setSessionCheck } from '@/lib/session-check'
import { CreateTransactionDialog } from '../CreateTransactionDialog'
import { dropReceiptUpload } from '../create-transaction/receipt-upload'
import { pickKind } from './pick-kind'

const byId = (id: string) => screen.getByTestId(`create-transaction-${id}`)
const queryId = (id: string) => screen.queryByTestId(`create-transaction-${id}`)
const amount = () => screen.getByTestId('amount-currency-amount-input')
const type = (value: string) => fireEvent.change(amount(), { target: { value } })
const submit = () => fireEvent.click(byId('submit'))
const body = (call: number) => write.mock.calls[call]![0] as { idempotencyKey: string }
const plain = (text: string | null) => (text ?? '').replace(/\s/g, ' ')
/** The draft of the only marker, so of the last create sent. */
const draftId = () =>
  Object.keys(
    JSON.parse(localStorage.getItem(`crm:new-transaction-sent:${env.me.id}`) ?? '{}') as object,
  ).at(-1)!
const reopenDraft = () => act(() => openDraft(draftId()))

const onClose = vi.fn()
let server: ReturnType<typeof answers>
let setOpen: (open: boolean) => void
let invalidated: unknown[]
function open() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const invalidate = qc.invalidateQueries.bind(qc)
  invalidated = []
  qc.invalidateQueries = (filters, options) => {
    invalidated.push(filters?.queryKey)
    return invalidate(filters, options)
  }
  const tree = (isOpen: boolean) => (
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <CreateTransactionDialog open={isOpen} onClose={onClose} />
      </QueryClientProvider>
    </I18nTestProvider>
  )
  const view = render(tree(true))
  setOpen = (isOpen) => view.rerender(tree(isOpen))
  onClose.mockImplementation(() => setOpen(false))
}
async function fillSalary(value = '100') {
  pickKind('salary')
  fireEvent.click(byId('receiver-trigger'))
  fireEvent.click(await within(screen.getByRole('listbox')).findByText(/Олег/))
  // The closed list hands the focus back a tick later, which would close a calendar opened before.
  await waitFor(() => expect(byId('receiver-trigger')).toHaveFocus())
  type(value)
}
async function sendSalary() {
  open()
  await fillSalary()
  submit()
}
function fillExpense(value: string) {
  pickKind('expense')
  fireEvent.change(byId('expense-category-input'), { target: { value: 'Хостинг' } })
  type(value)
  addLink()
}
const addLink = () => {
  fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
  fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
    target: { value: 'https://drive.google.com/receipt' },
  })
}

beforeEach(async () => {
  await loadCatalog('uk')
  localStorage.clear()
  delete document.documentElement.dataset['pressesHeld']
  resetCreateDrafts()
  vi.clearAllMocks()
  env.me = { id: 'adm', role: 'ADMIN', displayName: 'Віктор' }
  env.device = 'desktop'
  env.paymentType = 'FOP'
  server = answers()
  write.mockImplementation(server.send)
  setSessionCheck({ confirmUserId: () => Promise.resolve(env.me.id), knownUserId: () => env.me.id })
})
/** happy-dom runs no CSS animation; with one, Radix keeps what is closing on the screen until its end. */
function slideOut() {
  const real = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const style = real(el, pseudo)
    return new Proxy(style, {
      get: (_, key) =>
        key === 'animationName'
          ? (el as HTMLElement).dataset['state'] === 'closed'
            ? 'exit'
            : 'enter'
          : typeof Reflect.get(style, key) === 'function'
            ? (Reflect.get(style, key) as () => unknown).bind(style)
            : Reflect.get(style, key),
    })
  })
}
const isHeld = () => document.documentElement.hasAttribute('data-presses-held')
/** A resend asks the server who is signed in first. */
const checked = () => act(async () => {})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('a create', () => {
  it('closes the sheet at once, before any answer', async () => {
    await sendSalary()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(queryId('dialog')).not.toBeInTheDocument())
  })

  it('the page behind the closed sheet takes no press for the quiet time (R6-CR-L-1)', async () => {
    await sendSalary()
    expect(isHeld()).toBe(true)
  })

  it('a press that is refused closes nothing and holds nothing', async () => {
    open()
    submit()
    expect(onClose).not.toHaveBeenCalled()
    expect(isHeld()).toBe(false)
  })

  it('two activations before the next render send one request (H-1)', async () => {
    open()
    await fillSalary()
    const button = byId('submit')
    act(() => {
      button.click()
      button.click()
      fireEvent.keyDown(amount(), { key: 'Enter', metaKey: true })
    })
    expect(write).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('the sheet that is sliding out after the answer keeps its look and sends nothing', async () => {
    open()
    onClose.mockImplementation(() => {})
    await fillSalary()
    submit()
    expect(amount()).toBeDisabled()
    await server.ok()
    expect(byId('cancel')).toHaveTextContent('Закрити')
    submit()
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('leaves the focus on its row in the list', async () => {
    open()
    const row = document.createElement('div')
    row.innerHTML = '<button>row</button>'
    onClose.mockImplementation(() => {
      row.dataset.txId = `draft:${draftId()}`
      document.body.append(row)
      setOpen(false)
    })
    await fillSalary()
    submit()
    await waitFor(() => expect(within(row).getByRole('button')).toHaveFocus())
    row.remove()
  })

  it('an answer before the sheet is gone: the focus goes to the saved row', async () => {
    open()
    onClose.mockImplementation(() => {})
    await fillSalary()
    submit()
    await server.ok(0, { id: 'tx-7' })
    const row = document.createElement('div')
    row.dataset.txId = 'tx-7'
    row.innerHTML = '<button>row</button>'
    document.body.append(row)
    setOpen(false)
    await waitFor(() => expect(within(row).getByRole('button')).toHaveFocus())
    row.remove()
  })

  it('a save says so and leads to the row; the lists are read again', async () => {
    await sendSalary()
    await server.ok(0, { id: 'tx-7' })
    expect(snackbar).toHaveBeenCalledTimes(1)
    const [snack] = snackbar.mock.calls[0] as [Snack]
    expect(plain(i18n._(snack.message))).toBe('Збережено −100,00 USD')
    expect(i18n._(snack.action!.label)).toBe('Відкрити')
    snack.action!.run()
    expect(openSavedRow).toHaveBeenCalledWith('tx-7', 'adm')
    expect(invalidated).toEqual([
      ['projects'],
      ['transactions'],
      ['finance-summary'],
      ['admin', 'summary'],
      ['finance', 'salary-parts'],
    ])
  })

  it('a salary key conflict: the lists and the parts on record for the month are read again', async () => {
    await sendSalary()
    invalidated = []
    await server.fail(
      http(409, {
        statusCode: 409,
        code: 'FINANCE_SALARY_IDEMPOTENCY_CONFLICT',
        message: 'Not saved',
      }),
    )
    expect(invalidated).toEqual([
      ['transactions'],
      ['finance-summary'],
      ['admin', 'summary'],
      ['finance', 'salary-parts'],
    ])
  })

  it('a save whose answer names no row offers none', async () => {
    await sendSalary()
    await server.ok(0, {})
    expect((snackbar.mock.calls[0] as [Snack])[0].action).toBeUndefined()
  })

  it.each([
    ['SENIOR', ['senior', 'summary'], true],
    ['DROP', ['drop'], false],
  ])('%s: his summary is read again, «Відкрити» only where rows open', async (role, key, opens) => {
    env.me = { id: 'adm', role, displayName: 'Віктор' }
    open()
    type('5')
    addLink()
    fireEvent.click(byId('project-trigger'))
    fireEvent.click(await within(screen.getByRole('listbox')).findByText('Альфа'))
    submit()
    await server.ok()
    expect(invalidated).toEqual([['projects'], ['transactions'], ['finance-summary'], key])
    expect(Boolean((snackbar.mock.calls[0] as [Snack])[0].action)).toBe(opens)
  })
})

describe('the names a draft carries', () => {
  const names = () => getCreateDraft(draftId())!.names
  const choose = async (trigger: HTMLElement, name: string) => {
    fireEvent.click(trigger)
    fireEvent.click(await within(screen.getByRole('listbox')).findByText(name))
  }

  it('ADMIN, a salary: the recipient', async () => {
    await sendSalary()
    expect(names()).toEqual({ project: null, receiver: 'Олег', payer: null })
  })

  it('MANAGER, a salary: the recipient, no payer', async () => {
    env.me = { id: 'mgr', role: 'MANAGER', displayName: 'Ірина' }
    await sendSalary()
    expect(names()).toEqual({ project: null, receiver: 'Олег', payer: null })
  })

  it('ADMIN, an expense: nobody receives it', async () => {
    open()
    pickKind('expense')
    fireEvent.change(byId('expense-category-input'), { target: { value: 'Хостинг' } })
    type('5')
    addLink()
    submit()
    expect(names()).toEqual({ project: null, receiver: null, payer: null })
  })

  it('MANAGER, an expense that is no longer of its project: the project is not named', async () => {
    env.me = { id: 'mgr', role: 'MANAGER', displayName: 'Ірина' }
    open()
    pickKind('expense')
    await choose(byId('project-trigger'), 'Альфа')
    fireEvent.change(byId('expense-category-input'), { target: { value: 'Хостинг' } })
    await choose(byId('expense-scope-trigger'), 'Без проєкту')
    type('5')
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'a'.repeat(64)}` },
    })
    submit()
    expect(write).toHaveBeenCalledTimes(1)
    expect(names()).toMatchObject({ project: null, payer: 'Ірина' })
  })

  it('SENIOR, an income: the project and himself', async () => {
    env.me = { id: 'adm', role: 'SENIOR', displayName: 'Павло' }
    open()
    type('5')
    addLink()
    await choose(byId('project-trigger'), 'Альфа')
    submit()
    expect(names()).toEqual({ project: 'Альфа', receiver: 'Павло', payer: null })
  })

  it.each([
    [undefined, 'Ірина'],
    ['Я (Ірина)', 'Ірина'],
    ['Максим', 'Максим'],
  ])('MANAGER, an expense paid by %s: %s', async (choice, payer) => {
    env.me = { id: 'mgr', role: 'MANAGER', displayName: 'Ірина' }
    open()
    pickKind('expense')
    await choose(byId('project-trigger'), 'Альфа')
    fireEvent.change(byId('expense-category-input'), { target: { value: 'Хостинг' } })
    if (choice) await choose(byId('expense-payer-trigger'), choice)
    type('5')
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'a'.repeat(64)}` },
    })
    submit()
    expect(names()).toEqual({ project: 'Альфа', receiver: null, payer })
  })
})

describe('the form', () => {
  it('a kind without a receipt lets go of the file, and another kind does not get it back', () => {
    open()
    pickKind('expense')
    const file = new File(['x'], 'чек.png', { type: 'image/png' })
    fireEvent.change(screen.getByTestId('receipt-input-file'), { target: { files: [file] } })
    expect(screen.getByTestId('receipt-file')).toHaveTextContent('чек.png')
    vi.mocked(dropReceiptUpload).mockClear()
    pickKind('admin_income')
    expect(dropReceiptUpload).not.toHaveBeenCalled()
    expect(screen.getByTestId('receipt-file')).toBeInTheDocument()
    pickKind('salary')
    expect(dropReceiptUpload).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ file }))
    pickKind('expense')
    expect(screen.queryByTestId('receipt-file')).not.toBeInTheDocument()
  })

  it('sends the day that was picked', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 20, 12, 0) })
    open()
    await fillSalary()
    fireEvent.click(byId('date'))
    fireEvent.click(await screen.findByRole('button', { name: /, 15-е грудня 2026/ }))
    submit()
    expect(body(0)).toMatchObject({ txDate: '2026-12-15' })
  })

  it('another project of an income starts from USD again', async () => {
    open()
    pickKind('admin_income')
    fireEvent.click(byId('project-trigger'))
    fireEvent.click(await within(screen.getByRole('listbox')).findByText('Альфа'))
    fireEvent.click(screen.getByRole('combobox', { name: 'Валюта: USD' }))
    fireEvent.click(await screen.findByRole('option', { name: 'EUR' }))
    expect(screen.getByRole('combobox', { name: 'Валюта: EUR' })).toBeInTheDocument()
    fireEvent.click(byId('project-trigger'))
    fireEvent.click(await within(screen.getByRole('listbox')).findByText('Бета'))
    expect(screen.getByRole('combobox', { name: 'Валюта: USD' })).toBeInTheDocument()
  })

  it('ADMIN: once the people are loaded, a salary without one asks to pick', async () => {
    open()
    pickKind('salary')
    submit()
    await waitFor(() =>
      expect(screen.getByText('Виберіть співробітника', { selector: 'p' })).toBeInTheDocument(),
    )
  })
})

describe('the next form', () => {
  it('«Нова транзакція» over an unknown create starts empty, with a key of its own', async () => {
    await sendSalary()
    await server.fail(noAnswer())
    act(() => setOpen(true))
    expect(amount()).toHaveValue('')
    expect(queryId('submit-error')).not.toBeInTheDocument()
    expect(byId('cancel')).toHaveTextContent('Скасувати')
    await fillSalary()
    submit()
    expect(write).toHaveBeenCalledTimes(2)
    expect(body(1)).toEqual({ ...body(0), idempotencyKey: expect.any(String) })
    expect(body(1).idempotencyKey).not.toBe(body(0).idempotencyKey)
  })

  it('a form typed over a create on its way keeps its input when the answer comes', async () => {
    await sendSalary()
    act(() => setOpen(true))
    type('7')
    await server.ok()
    expect(amount()).toHaveValue('7')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a refusal that comes over a new form is not shown in it', async () => {
    await sendSalary()
    act(() => setOpen(true))
    type('7')
    await server.fail(
      http(409, {
        statusCode: 409,
        code: 'FINANCE_RECEIPT_DOCUMENT_ALREADY_BOUND',
        message: 'Raw',
      }),
    )
    const reason = getApiErrorMessage(getCreateDraft(draftId())!.error)
    expect(amount()).toHaveValue('7')
    expect(screen.queryByText(reason, { exact: false })).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)
    // It waits as a draft of its own, with its reason (`SubmitBar`, the pill).
    expect(getCreateDraft(draftId())).toMatchObject({ phase: 'failed', amount: 100 })
  })

  // Main keeps the submit disabled over a close and a type switch while a create is on its way.
  it.each([
    ['is saved', () => server.ok(), 'new'],
    ['is refused', () => server.fail(http(400)), 'new'],
    ['is lost', () => server.fail(noAnswer()), 'same'],
  ])(
    'a second expense waits until the first %s, then goes under its key',
    async (_what, answer, key) => {
      open()
      fillExpense('5')
      submit()
      act(() => setOpen(true))
      fillExpense('6')
      const button = byId('submit')
      expect(button).toHaveTextContent('Зберегти')
      expect(button).toHaveAttribute('aria-disabled', 'true')
      expect(button).toHaveAttribute('aria-busy', 'true')
      expect(button).toBeEnabled()
      fireEvent.click(button)
      fireEvent.keyDown(amount(), { key: 'Enter', metaKey: true })
      expect(write).toHaveBeenCalledTimes(1)
      expect(queryId('error-amount')).not.toBeInTheDocument()

      await answer()
      // The answer alone sends nothing: the person presses again.
      expect(write).toHaveBeenCalledTimes(1)
      expect(byId('submit')).toHaveAttribute('aria-disabled', 'false')
      submit()
      expect(write).toHaveBeenCalledTimes(2)
      expect(body(1)).toMatchObject({ amount: 6 })
      expect(body(1).idempotencyKey === body(0).idempotencyKey).toBe(key === 'same')
    },
  )

  it('another kind waits as well', async () => {
    await sendSalary()
    act(() => setOpen(true))
    fillExpense('6')
    submit()
    expect(write).toHaveBeenCalledTimes(1)
    await server.ok()
    submit()
    expect(write).toHaveBeenCalledTimes(2)
  })

  it('a kept draft is not sent again while another create is on its way', async () => {
    await sendSalary()
    await server.fail(noAnswer())
    const kept = draftId()
    act(() => setOpen(true))
    await fillSalary('7')
    submit()
    expect(write).toHaveBeenCalledTimes(2)
    act(() => openDraft(kept))
    expect(byId('submit')).toHaveTextContent('Надіслати ще раз')
    expect(byId('submit')).toHaveAttribute('aria-disabled', 'true')
    submit()
    await checked()
    expect(write).toHaveBeenCalledTimes(2)
  })

  it('another person on the same page finds neither the input nor the draft (SOL-S1A-H-3)', async () => {
    await sendSalary()
    await server.fail(noAnswer())
    act(() => setOpen(true))
    type('777')
    env.me = { id: 'other', role: 'ADMIN', displayName: 'Юлія' }
    act(() => setOpen(true))
    expect(amount()).toHaveValue('')
    act(() => openDraft('whatever'))
    expect(queryId('record')).not.toBeInTheDocument()
  })

  it('the amount of a create lost with a closed tab is what a new form starts from', () => {
    open()
    act(() => setOpen(false))
    act(() => openPrefilled('adm', { amount: '12.5', currency: 'EUR' }))
    expect(amount()).toHaveValue('12.5')
    expect(screen.getByText('EUR')).toBeInTheDocument()
    fireEvent.click(byId('cancel'))
    expect(queryId('dirty-close')).not.toBeInTheDocument()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('a draft on its way, opened', () => {
  it('is a record: no fields, no press, «Закрити»; it closes when the answer comes', async () => {
    await sendSalary()
    reopenDraft()
    expect(byId('record')).toHaveTextContent('Олег')
    expect(screen.queryByTestId('amount-currency-amount-input')).not.toBeInTheDocument()
    expect(byId('cancel')).toHaveTextContent('Закрити')
    expect(byId('submit')).toHaveAttribute('aria-disabled', 'true')
    expect(queryId('discard-draft')).not.toBeInTheDocument()
    submit()
    expect(write).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(byId('dialog-title')).toHaveFocus())
    // Focusable by the script only, never a stop of Tab.
    expect(byId('dialog-title')).toHaveAttribute('tabindex', '-1')
    await server.ok()
    await waitFor(() => expect(queryId('dialog')).not.toBeInTheDocument())
  })

  it('a MANAGER sees the name of a recipient who is not among his users', async () => {
    env.me = { id: 'mgr', role: 'MANAGER', displayName: 'Ірина' }
    await sendSalary()
    expect(body(0)).toMatchObject({ receiverId: 'out' })
    reopenDraft()
    expect(byId('record')).toHaveTextContent('Олег')
  })

  it('a MANAGER reads the amount without a sign, in the record and before a delete', async () => {
    env.me = { id: 'mgr', role: 'MANAGER', displayName: 'Ірина' }
    await sendSalary()
    await server.fail(noAnswer())
    reopenDraft()
    expect(plain(byId('record').textContent)).toContain('100,00 USD')
    expect(byId('record').textContent).not.toContain('−')
    fireEvent.click(byId('discard-draft'))
    const question = screen.getByText(/^Видалити чернетку .*\?$/)
    expect(plain(question.textContent)).toBe('Видалити чернетку 100,00 USD?')
  })

  it('«Закрити» asks nothing', async () => {
    await sendSalary()
    reopenDraft()
    fireEvent.click(byId('cancel'))
    expect(queryId('dirty-close')).not.toBeInTheDocument()
    await waitFor(() => expect(queryId('dialog')).not.toBeInTheDocument())
  })
})

it('a refusal that comes while the record is open leaves the focus where it is', async () => {
  await sendSalary()
  reopenDraft()
  await waitFor(() => expect(byId('dialog-title')).toHaveFocus())
  act(() => byId('cancel').focus())
  await server.fail(http(400))
  expect(amount()).toBeEnabled()
  expect(byId('cancel')).toHaveFocus()
})

describe('a failed draft, opened', () => {
  async function failed() {
    await sendSalary()
    await server.fail(http(400))
    reopenDraft()
  }

  it('is the form as it was, with the reason and what to do next', async () => {
    await failed()
    expect(amount()).toHaveValue('100')
    expect(amount()).toBeEnabled()
    expect(byId('receiver-trigger')).toHaveTextContent('Олег')
    expect(byId('submit-error')).toHaveAttribute('role', 'alert')
    expect(byId('submit-error')).toHaveTextContent('Транзакцію не збережено')
    expect(byId('submit')).toHaveTextContent('Повторити збереження')
    expect(byId('cancel')).toHaveTextContent('Згорнути')
    expect(byId('discard-draft')).toHaveTextContent('Видалити чернетку')
  })

  it('gives the reason in the language of the person, not the text of the server (#1731)', async () => {
    await sendSalary()
    await server.fail(
      http(409, {
        statusCode: 409,
        code: 'FINANCE_OBLIGATION_CLOSE_SOURCE_NOT_PENDING',
        message: 'Raw server text',
      }),
    )
    reopenDraft()
    expect(byId('submit-error')).toHaveTextContent(
      'Транзакція, з якої виникло зобов’язання, вже не очікує виплати',
    )
    expect(byId('submit-error')).not.toHaveTextContent('Raw server text')
  })

  it('a receipt another row already has: the text of the API, the form and the file stay', async () => {
    const file = new File(['x'], 'чек.pdf', { type: 'application/pdf' })
    const receipt = { ...emptyReceiptState(), documentId: 'doc-1', fileName: file.name, file }
    let id = ''
    act(() => {
      id = sendCreate('adm', content({ type: 'EXPENSE', send: write, form: { receipt } }))
    })
    await server.fail(
      http(409, {
        statusCode: 409,
        code: 'FINANCE_RECEIPT_DOCUMENT_ALREADY_BOUND',
        message: 'Raw',
      }),
    )
    open()
    setOpen(false)
    act(() => openDraft(id))
    expect(byId('submit-error')).toHaveTextContent('Цей чек уже прикріплено до іншої транзакції')
    expect(byId('submit-error')).not.toHaveTextContent('Raw')
    expect(amount()).toHaveValue('100')
    expect(screen.getByTestId('receipt-file')).toHaveTextContent('Чек додано')
    expect(byId('submit')).toBeEnabled()
  })

  it.each([
    ['FINANCE_TX_DATE_IN_FUTURE', true],
    ['FINANCE_TX_DATE_TOO_OLD', true],
    ['FINANCE_TX_DATE_INVALID', true],
    ['FINANCE_DATE_FORMAT_INVALID', true],
    ['GENERIC', false],
  ])('%s: the day itself is marked: %s (RF-L-4)', async (code, isMarked) => {
    await sendSalary()
    await server.fail(http(400, { statusCode: 400, code, message: 'the date is in the future' }))
    reopenDraft()
    const said = screen.queryByTestId('create-transaction-date-error')
    expect(!!said).toBe(isMarked)
    expect(byId('date').getAttribute('aria-invalid')).toBe(isMarked ? 'true' : null)
    if (!said) return
    expect(byId('date')).toHaveAttribute('aria-describedby', said.id)
    expect(byId('submit-error')).toHaveTextContent(said.textContent!)
  })

  it('a refused day is not called wrong any more once another one is picked', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 20, 12, 0) })
    await sendSalary()
    const code = 'FINANCE_TX_DATE_IN_FUTURE'
    await server.fail(http(400, { statusCode: 400, code, message: 'the date is in the future' }))
    reopenDraft()
    expect(byId('date-error')).toBeInTheDocument()
    expect(byId('submit-error')).toBeInTheDocument()
    fireEvent.click(byId('date'))
    fireEvent.click(await screen.findByRole('button', { name: /, 15-е грудня 2026/ }))
    expect(queryId('date-error')).not.toBeInTheDocument()
    expect(queryId('submit-error')).not.toBeInTheDocument()
    expect(byId('date')).not.toHaveAttribute('aria-invalid')
  })

  it('shows the reason above the form, scrolled into view', async () => {
    const seen = vi.spyOn(Element.prototype, 'scrollIntoView')
    await failed()
    const alert = byId('submit-error')
    expect(alert.compareDocumentPosition(amount())).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(seen.mock.contexts).toContain(alert)
    seen.mockRestore()
  })

  it('corrected, it goes under the same key and the sheet closes again', async () => {
    await failed()
    const id = draftId()
    type('120')
    submit()
    await checked()
    expect(write).toHaveBeenCalledTimes(2)
    expect(body(1)).toEqual({ ...body(0), amount: 120 })
    await waitFor(() => expect(queryId('dialog')).not.toBeInTheDocument())
    // The same draft, not a second one beside it.
    expect(getCreateDraft(id)).toMatchObject({ phase: 'saving', amount: 120 })
  })

  it('a wrong correction is not sent', async () => {
    await failed()
    type('')
    submit()
    expect(byId('error-amount')).toBeInTheDocument()
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('«Згорнути» keeps the corrections without a question', async () => {
    await failed()
    type('130')
    fireEvent.click(byId('cancel'))
    expect(queryId('dirty-close')).not.toBeInTheDocument()
    await waitFor(() => expect(queryId('dialog')).not.toBeInTheDocument())
    reopenDraft()
    expect(amount()).toHaveValue('130')
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('is deleted only after a question', async () => {
    await failed()
    const id = draftId()
    fireEvent.click(byId('discard-draft'))
    expect(plain(byId('discard').textContent)).toContain('Видалити чернетку −100,00 USD?')
    expect(byId('discard')).toHaveTextContent('Цю дію не можна скасувати')
    fireEvent.click(byId('discard-safe'))
    expect(getCreateDraft(id)).toBeDefined()
    expect(queryId('discard')).not.toBeInTheDocument()
    fireEvent.click(byId('discard-draft'))
    fireEvent.click(byId('discard-act'))
    expect(getCreateDraft(id)).toBeUndefined()
    await waitFor(() => expect(queryId('dialog')).not.toBeInTheDocument())
  })

  it('deleted, it is not sent by a press while the sheet slides out', async () => {
    await sendSalary()
    await server.fail(http(400))
    slideOut()
    reopenDraft()
    fireEvent.click(byId('discard-draft'))
    fireEvent.click(byId('discard-act'))
    expect(byId('dialog')).toHaveAttribute('data-state', 'closed')
    submit()
    fireEvent.keyDown(amount(), { key: 'Enter', metaKey: true })
    await checked()
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('offline names the cause', async () => {
    const line = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    await sendSalary()
    await act(async () => {})
    reopenDraft()
    line.mockRestore()
    expect(write).not.toHaveBeenCalled()
    expect(byId('submit-error')).toHaveTextContent('Транзакцію не надіслано')
    expect(byId('submit-error')).toHaveTextContent('Немає з’єднання. Нічого не збережено')
  })
})

describe('a draft with an unknown result, opened', () => {
  async function unknown() {
    await sendSalary()
    await server.fail(noAnswer())
    reopenDraft()
  }

  it('cannot be edited and says what is safe', async () => {
    await unknown()
    expect(byId('record')).toBeInTheDocument()
    expect(screen.queryByTestId('amount-currency-amount-input')).not.toBeInTheDocument()
    expect(byId('submit-error')).toHaveTextContent('Невідомо, чи транзакцію збережено')
    expect(byId('submit-error')).toHaveTextContent('друга не з’явиться')
    expect(byId('submit')).toHaveTextContent('Надіслати ще раз')
  })

  it('sent again and refused for good, it gives the reason and can only be deleted', async () => {
    await unknown()
    submit()
    await checked()
    await server.fail(
      http(409, {
        statusCode: 409,
        code: 'FINANCE_SALARY_IDEMPOTENCY_CONFLICT',
        params: {},
        message: 'Not saved',
      }),
      1,
    )
    reopenDraft()
    expect(byId('submit-error')).toHaveTextContent('Транзакцію не збережено')
    expect(byId('submit-error')).toHaveTextContent('вже є запис з іншими даними')
    expect(byId('record')).toBeInTheDocument()
    expect(queryId('submit')).not.toBeInTheDocument()
    fireEvent.keyDown(byId('record'), { key: 'Enter', metaKey: true })
    await checked()
    expect(write).toHaveBeenCalledTimes(2)
    const id = draftId()
    expect(getCreateDraft(id)).toBeDefined()
    fireEvent.click(byId('discard-draft'))
    fireEvent.click(byId('discard-act'))
    expect(getCreateDraft(id)).toBeUndefined()
  })

  it('shows what happened above the record', async () => {
    await unknown()
    expect(byId('submit-error').compareDocumentPosition(byId('record'))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
  })

  it('goes again byte for byte under the same key, once, and the sheet closes', async () => {
    await unknown()
    const button = byId('submit')
    delete document.documentElement.dataset['pressesHeld']
    act(() => {
      button.click()
      button.click()
    })
    expect(isHeld()).toBe(true)
    await checked()
    expect(write).toHaveBeenCalledTimes(2)
    expect(write.mock.calls[1]).toEqual(write.mock.calls[0])
    await waitFor(() => expect(queryId('dialog')).not.toBeInTheDocument())
  })

  const chooseProject = async (name: string) => {
    fireEvent.click(byId('project-trigger'))
    fireEvent.click(await within(screen.getByRole('listbox')).findByText(name))
  }

  // #1912: the server knows both routes of a project income by one key.
  async function sendIncome(paymentType: string, project = 'Бета') {
    env.paymentType = paymentType
    open()
    pickKind('admin_income')
    // The list opens once the projects are there.
    await checked()
    await chooseProject(project)
    fireEvent.click(screen.getByTestId('admin-income-receiver-trigger'))
    fireEvent.click(await within(screen.getByRole('listbox')).findByText(/Віктор/))
    type('5')
    // A USDT project takes a link only, so its field is there at once.
    if (paymentType !== 'USDT' || project !== 'Бета')
      fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'a'.repeat(64)}` },
    })
    submit()
  }

  it.each([
    ['plain', 'FOP'],
    ['usdt', 'USDT'],
  ])(
    'a saved project income sent as %s is named in the currency it was sent in',
    async (route, payment) => {
      await sendIncome(payment)
      expect(write.mock.calls[0]![1]).toBe(route)
      await server.ok(0, { id: 'tx-7' })
      const [snack] = snackbar.mock.calls[0] as [Snack]
      expect(plain(i18n._(snack.message))).toBe(
        `Збережено +5,00 ${payment === 'USDT' ? 'USDT' : 'USD'}`,
      )
    },
  )

  it.each([
    ['plain', 'FOP'],
    ['usdt', 'USDT'],
  ])('a refused project income sent as %s keeps its key when corrected', async (route, payment) => {
    await sendIncome(payment)
    await server.fail(http(400))
    reopenDraft()
    type('6')
    submit()
    await checked()
    expect(write.mock.calls).toEqual([
      [expect.objectContaining({ amount: 5, idempotencyKey: expect.any(String) }), route],
      [{ ...body(0), amount: 6 }, route],
    ])
  })

  it('a refused income of a USDT project keeps its currency when the page is left', async () => {
    await sendIncome('USDT')
    await server.fail(http(400))
    const id = draftId()
    cleanup()
    expect(getCreateDraft(id)).toMatchObject({ currency: 'USDT', form: { currency: 'USDT' } })
  })

  it('a refused income moved to a USDT project is kept in USDT, and in USD once it is moved back', async () => {
    await sendIncome('USDT', 'Альфа')
    await server.fail(http(400))
    reopenDraft()
    await checked()
    await chooseProject('Бета')
    fireEvent.click(byId('cancel'))
    expect(getCreateDraft(draftId())).toMatchObject({
      amount: 5,
      currency: 'USDT',
      form: { amount: '5', currency: 'USDT', projectId: 'p0' },
    })
    reopenDraft()
    await checked()
    await chooseProject('Альфа')
    expect(screen.getByRole('combobox', { name: 'Валюта: USD' })).toBeInTheDocument()
    fireEvent.click(byId('cancel'))
    expect(getCreateDraft(draftId())).toMatchObject({
      amount: 5,
      currency: 'USD',
      form: { amount: '5', currency: 'USD', projectId: 'p1' },
    })
  })

  it.each([
    ['plain', 'FOP', 'USDT'],
    ['usdt', 'USDT', 'FOP'],
  ])(
    'a project income sent as %s keeps its key when the project turns from %s to %s',
    async (route, before, after) => {
      await sendIncome(before)
      expect(write.mock.calls).toEqual([
        [expect.objectContaining({ projectId: 'p0', idempotencyKey: expect.any(String) }), route],
      ])
      env.paymentType = after
      await server.fail(noAnswer())
      reopenDraft()
      fireEvent.click(byId('submit'))
      await checked()
      expect(write).toHaveBeenCalledTimes(2)
      expect(write.mock.calls[1]).toEqual(write.mock.calls[0])
    },
  )

  it('⌘Enter from anywhere on the sheet sends it again (M-4)', async () => {
    await unknown()
    fireEvent.keyDown(byId('dialog-title'), { key: 'Enter', metaKey: true })
    await checked()
    expect(write).toHaveBeenCalledTimes(2)
  })

  it('while the sign-in is checked the opened draft stays a record, and nothing more is sent', async () => {
    await unknown()
    let answer!: (id: string) => void
    setSessionCheck({
      confirmUserId: () => new Promise((done) => (answer = done)),
      knownUserId: () => 'adm',
    })
    submit()
    reopenDraft()
    expect(byId('record')).toBeInTheDocument()
    expect(byId('cancel')).toHaveTextContent('Закрити')
    expect(byId('submit')).toHaveAttribute('aria-disabled', 'true')
    onClose.mockClear()
    submit()
    expect(onClose).not.toHaveBeenCalled()
    expect(write).toHaveBeenCalledTimes(1)
    await act(async () => answer('adm'))
    expect(write).toHaveBeenCalledTimes(2)
  })

  it('the question before a delete says that a saved row stays', async () => {
    await unknown()
    fireEvent.click(byId('discard-draft'))
    expect(byId('discard')).toHaveTextContent('вона залишиться в списку')
  })
})

describe('a payout to a manager', () => {
  async function sendPayout() {
    open()
    pickKind('manager_payout')
    fireEvent.click(screen.getByTestId('manager-payout-receiver-trigger'))
    fireEvent.click(await within(screen.getByRole('listbox')).findByText('Ірина'))
    type('25')
    addLink()
    submit()
  }

  it('is a create like the others: the sheet closes at once, before any answer', async () => {
    await sendPayout()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(body(0).idempotencyKey).toMatch(/^[0-9a-f-]{36}$/)
    await waitFor(() => expect(queryId('dialog')).not.toBeInTheDocument())
  })

  it('without an answer it goes again under the same key', async () => {
    await sendPayout()
    await server.fail(noAnswer())
    reopenDraft()
    expect(byId('record')).toHaveTextContent('Ірина')
    expect(byId('submit')).toHaveTextContent('Надіслати ще раз')
    submit()
    await checked()
    expect(write).toHaveBeenCalledTimes(2)
    expect(write.mock.calls[1]).toEqual(write.mock.calls[0])
  })
})

describe('a remembered project', () => {
  it('is not sent before the list of projects says it is still there (M-1)', async () => {
    localStorage.setItem(
      'crm:new-transaction:adm',
      JSON.stringify({ type: 'SENIOR_INCOME', currency: 'USD', projectId: 'gone' }),
    )
    env.me = { id: 'adm', role: 'SENIOR', displayName: 'Павло' }
    open()
    type('5')
    addLink()
    submit()
    expect(write).not.toHaveBeenCalled()
    expect(byId('error-project')).toHaveTextContent('Список ще завантажується')
    await waitFor(() => expect(byId('error-project')).toHaveTextContent('Виберіть проєкт'))
  })
})
