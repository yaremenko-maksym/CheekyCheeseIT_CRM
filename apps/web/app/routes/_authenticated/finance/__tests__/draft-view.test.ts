/** How a draft reads and how its optimistic row lives beside the rows of the server. */
import { afterEach, describe, expect, it } from 'vitest'
import {
  CLOCK_MARGIN_MS,
  clock,
  draftIdOfRow,
  draftMoney,
  optimisticRowId,
  signedAmount,
  signedMoney,
  txRowControl,
} from '../draft-view'
import { optimisticRows } from '../optimistic-rows'
import { draft, tx } from './draft-fixtures'

const plain = (text: string) => text.replace(/\s/g, ' ')
const SENT = Date.parse('2026-12-20T10:00:00Z')
const at = (ms: number) => new Date(SENT + ms).toISOString()

describe('money and time', () => {
  it.each([
    ['ADMIN_INCOME', 5],
    ['SENIOR_INCOME', 5],
    ['DROP_INCOME', 5],
    ['EXPENSE', -5],
    ['SALARY', -5],
    ['MANAGER_PAYOUT', -5],
  ] as const)('%s counts as %i', (type, signed) => {
    expect(signedAmount(type, 5)).toBe(signed)
  })

  it('the sign is a glyph of its own; the number follows the language', () => {
    expect(plain(signedMoney(-1250.5, 'USD', 'uk'))).toBe('−1 250,50 USD')
    expect(plain(signedMoney(1250.5, 'USD', 'en'))).toBe('+1,250.50 USD')
    expect(signedMoney(0, 'USD', 'en')).toMatch(/^\+/)
  })

  it.each([
    ['ADMIN', '−12,00 EUR'],
    ['SENIOR', '−12,00 EUR'],
    ['MANAGER', '12,00 EUR'],
    [undefined, '−12,00 EUR'],
  ])('an unsaved amount for %s: %s', (role, text) => {
    const expense = { type: 'EXPENSE', amount: 12, currency: 'EUR' } as const
    expect(plain(draftMoney(expense, 'uk', role))).toBe(text)
  })

  it('the time has two digits each and 24 hours, also after midnight', () => {
    expect(clock(new Date(2026, 11, 20, 0, 5).getTime(), 'en')).toBe('00:05')
    expect(clock(new Date(2026, 11, 20, 14, 32).getTime(), 'uk')).toBe('14:32')
  })
})

describe('row ids and controls', () => {
  afterEach(() => document.body.replaceChildren())

  it('the id of an optimistic row leads back to its draft', () => {
    expect(draftIdOfRow(optimisticRowId('d1'))).toBe('d1')
    expect(draftIdOfRow('tx-1')).toBeNull()
  })

  it('a table row is focused itself, a list row through its button and not a swipe tile', () => {
    document.body.innerHTML =
      '<table><tbody><tr data-tx-id="t"><td><button></button></td></tr></tbody></table><ul><li data-tx-id="draft:l"><button tabindex="-1"></button><button id="b"></button></li></ul>'
    expect(txRowControl('t')?.tagName).toBe('TR')
    expect(txRowControl('draft:l')?.id).toBe('b')
    expect(txRowControl('none')).toBeNull()
  })
})

describe('the optimistic row', () => {
  it('a salary carries what the server row will', () => {
    expect(optimisticRows([draft({ form: { notes: 'Аванс' } })], [])).toEqual([
      {
        ...tx({ id: 'draft:d1', status: 'PAID', amount: '100', notes: 'Аванс' }),
        createdAt: at(0),
        updatedAt: at(0),
      },
    ])
  })

  it('an income without a picked receiver is for the sender, with its project', () => {
    const [row] = optimisticRows(
      [
        draft({
          type: 'SENIOR_INCOME',
          userId: 'sen',
          names: { project: 'Альфа', receiver: 'Ігор', payer: null },
          form: { receiverId: '', projectId: 'p1' },
        }),
      ],
      [],
    )
    expect(row).toMatchObject({
      receiverId: 'sen',
      receiverName: 'Ігор',
      receiverLabel: null,
      projectId: 'p1',
      projectName: 'Альфа',
      salaryMonth: null,
      createdBy: 'sen',
    })
  })

  it('an expense goes to its category; a project left in the form but not sent is not shown', () => {
    const [row] = optimisticRows(
      [draft({ type: 'EXPENSE', form: { category: 'Хостинг', projectId: 'p1', txDate: '' } })],
      [],
    )
    expect(row).toMatchObject({
      receiverId: null,
      receiverName: null,
      receiverLabel: 'Хостинг',
      projectId: null,
      txDate: null,
      notes: null,
    })
  })

  it('a salary without a receiver has none', () => {
    const [row] = optimisticRows([draft({ form: { receiverId: '' } })], [])
    expect(row!.receiverId).toBeNull()
  })

  it.each([
    ['saving', 1],
    ['saved', 1],
    ['failed', 0],
    ['unknown', 0],
  ] as const)('phase %s: %i rows', (phase, n) => {
    expect(optimisticRows([draft({ phase })], [])).toHaveLength(n)
  })

  it('a payout to a manager waits like the others, for its receiver', () => {
    const [row] = optimisticRows(
      [draft({ type: 'MANAGER_PAYOUT', form: { receiverId: 'mgr' } })],
      [],
    )
    expect(row).toMatchObject({ type: 'MANAGER_PAYOUT', receiverId: 'mgr', receiverLabel: null })
  })
})

describe('never two rows for one create', () => {
  const shown = (over: Parameters<typeof tx>[0], of: Parameters<typeof draft>[0] = {}) =>
    optimisticRows([draft(of)], [tx(over)]).length === 1

  it('a refetch that already holds the row takes the optimistic one away', () => {
    expect(shown({ createdAt: at(800) })).toBe(false)
  })

  it.each([
    ['another sum', { amount: '100.01' }],
    ['another currency', { currency: 'EUR' }],
    ['another kind', { type: 'EXPENSE' }],
    ['another day', { txDate: '2026-12-19T12:00:00.000Z' }],
    ['a row from before the send', { createdAt: at(-CLOCK_MARGIN_MS - 1) }],
  ] as const)('%s is not it', (_what, over) => {
    expect(shown(over)).toBe(true)
  })

  const RECEIPT = {
    mode: 'url',
    documentId: null,
    externalUrl: 'https://drive.google.com/a',
  } as const
  const receipt = { ...draft().form.receipt, ...RECEIPT }
  const EXPENSE = {
    type: 'EXPENSE',
    names: { project: 'Альфа', receiver: null, payer: null },
    form: {
      category: 'Хостинг',
      expenseScope: 'PROJECT',
      projectId: 'p1',
      notes: 'Сервер',
      receipt,
    },
  } as const
  const EXPENSE_ROW = {
    type: 'EXPENSE',
    receiverId: null,
    receiverLabel: 'Хостинг',
    projectId: 'p1',
    notes: 'Сервер',
    salaryMonth: null,
    receiptExternalUrl: 'https://drive.google.com/a',
    expenseScope: 'PROJECT',
    expenseCategory: 'OTHER',
  } as const

  it('an expense is found by all it carries', () => {
    expect(shown(EXPENSE_ROW, EXPENSE)).toBe(false)
  })

  it.each([
    ['another creator', { createdBy: 'other' }],
    ['another receiver', { receiverId: 'hr' }],
    ['another month', { salaryMonth: '2026-10' }],
    ['a description', { notes: 'Аванс' }],
    ['a receipt', { receiptDocumentId: 'doc' }],
  ])('a salary of the same money with %s is not it', (_what, over) => {
    expect(shown(over)).toBe(true)
  })

  it.each([
    ['another category', { receiverLabel: 'Домен' }],
    ['another project', { projectId: 'p2' }],
    ['no description', { notes: null }],
    ['another receipt', { receiptExternalUrl: 'https://drive.google.com/b' }],
    ['another scope', { expenseScope: 'GENERAL' }],
    ['another kind of settlement', { expenseCategory: 'TAX' }],
  ] as const)('an expense of the same money with %s is not it', (_what, over) => {
    expect(shown({ ...EXPENSE_ROW, ...over } as Parameters<typeof tx>[0], EXPENSE)).toBe(true)
  })

  it('a settlement is found by its own category', () => {
    const settlement = {
      ...EXPENSE,
      names: { project: null, receiver: null, payer: null },
      form: {
        ...EXPENSE.form,
        expenseScope: 'MANAGER_SETTLEMENT',
        expenseCategory: 'TRANSFER_FEE',
      },
    } as unknown as Parameters<typeof draft>[0]
    const row = { ...EXPENSE_ROW, projectId: null, expenseScope: 'MANAGER_SETTLEMENT' }
    const listed = (expenseCategory: string) =>
      ({ ...row, expenseCategory }) as Parameters<typeof tx>[0]
    expect(shown(listed('TRANSFER_FEE'), settlement)).toBe(false)
    expect(shown(listed('OTHER'), settlement)).toBe(true)
  })

  it('a kind without a scope and a category of its own is found though the row says so', () => {
    expect(shown({ expenseScope: null, expenseCategory: null })).toBe(false)
  })

  it('the server names the project of a salary, the form does not', () => {
    expect(shown({ projectId: 'p1' })).toBe(false)
  })

  it('a field the list does not carry says nothing; a hidden one only for who has it hidden', () => {
    const { id, type, amount, currency, createdAt, txDate } = tx()
    expect(optimisticRows([draft()], [{ id, type, amount, currency, createdAt, txDate }])).toEqual(
      [],
    )
    const hidden = [tx({ receiverId: null })]
    expect(optimisticRows([draft()], hidden)).toHaveLength(1)
    expect(optimisticRows([draft()], hidden, true)).toEqual([])
    expect(optimisticRows([draft()], [tx({ receiverId: 'hr' })], true)).toHaveLength(1)
  })

  it('a device clock up to five minutes fast still finds it', () => {
    expect(CLOCK_MARGIN_MS).toBe(300_000)
    expect(shown({ createdAt: at(-CLOCK_MARGIN_MS) })).toBe(false)
  })

  it('sent again under its key, it is still found by the time of the first send (M-1)', () => {
    const again = { sentAt: SENT + 20 * 60_000, firstSentAt: SENT }
    expect(shown({ createdAt: at(800) }, again)).toBe(false)
    expect(shown({ createdAt: at(-CLOCK_MARGIN_MS - 1) }, again)).toBe(true)
  })

  it('a booked payout takes the place of the waiting one', () => {
    const payout = {
      type: 'MANAGER_PAYOUT',
      form: { receiverId: 'mgr', receipt: { ...receipt } },
    } as Parameters<typeof draft>[0]
    const row = {
      type: 'MANAGER_PAYOUT',
      status: 'PAID',
      senderId: 'adm',
      receiverId: 'mgr',
      salaryMonth: null,
      receiptExternalUrl: 'https://drive.google.com/a',
    } as const
    expect(shown(row, payout)).toBe(false)
    expect(shown({ ...row, receiverId: 'other' }, payout)).toBe(true)
  })

  it('without a date in the form any day is the same', () => {
    expect(shown({ txDate: '2026-12-01T12:00:00.000Z' }, { form: { txDate: '' } })).toBe(false)
  })

  it('once answered only its own id counts: a twin does not hide it', () => {
    const saved = { phase: 'saved', savedId: 'tx-9' } as const
    expect(shown({ id: 'tx-1' }, saved)).toBe(true)
    expect(shown({ id: 'tx-9', amount: '1' }, saved)).toBe(false)
  })

  it('one listed row among others is enough', () => {
    expect(optimisticRows([draft()], [tx({ amount: '7' }), tx()])).toEqual([])
  })
})
