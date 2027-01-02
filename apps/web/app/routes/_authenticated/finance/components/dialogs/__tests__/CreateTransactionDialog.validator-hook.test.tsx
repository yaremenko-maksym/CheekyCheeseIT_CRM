/**
 * `useCreateTransactionValidator` (extracted verbatim from `CreateTransactionDialog`):
 * the form-level validation that runs before any create request is fired — amount,
 * project, receipt and receiver. Expected messages are the
 * `uk` source-catalog literals.
 */
import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import type { ReceiptState } from '../../ReceiptInput'
import { useCreateTransactionValidator } from '../create-transaction/useCreateTransactionValidator'

const FILE_RECEIPT: ReceiptState = {
  mode: 'file',
  documentId: 'doc-1',
  externalUrl: '',
  fileName: '',
  previewUrl: null,
  mimeType: '',
}
const EXPLORER_URL = `https://tronscan.org/#/transaction/${'ab'.repeat(32)}`

type Args = Parameters<typeof useCreateTransactionValidator>[0]

function validate(over: Partial<Args> = {}): Record<string, string> {
  const args: Args = {
    amount: '100',
    receipt: FILE_RECEIPT,
    type: 'SENIOR_INCOME',
    projectId: 'proj-1',
    showReceipt: true,
    effectiveCurrency: 'EUR',
    isAdmin: true,
    receiverId: 'rcv-1',
    expenseScope: 'GENERAL',
    category: 'Банк',
    projectsLoading: false,
    usersLoading: false,
    lacksBackdateReason: false,
    ...over,
  }
  const { result } = renderHook(() => useCreateTransactionValidator(args), {
    wrapper: I18nTestProvider,
  })
  return result.current()
}

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('amount', () => {
  it('a fully valid form has no errors', () => {
    expect(validate()).toEqual({})
  })

  it.each(['', 'abc', '-5', '1,000'])('"%s" is not a clear number', (amount) => {
    expect(validate({ amount }).amount).toBe('Вкажіть коректну суму')
  })

  it('zero is not positive', () => {
    expect(validate({ amount: '0' }).amount).toBe('Вкажіть коректну суму')
  })

  it.each(['0.01', '1,5', '500000'])('%s is accepted', (amount) => {
    expect(validate({ amount }).amount).toBeUndefined()
  })

  it.each([
    ['600000', 'Сума не може перевищувати 500 000'],
    ['1.1234567', 'Не більше 6 знаків після коми. Інакше суму буде округлено'],
  ])('%s is refused with the limit it breaks', (amount, message) => {
    expect(validate({ amount, type: 'EXPENSE' }).amount).toBe(message)
    expect(validate({ amount, type: 'SENIOR_INCOME' }).amount).toBe(message)
  })
})

describe('project', () => {
  it.each(['ADMIN_INCOME', 'SENIOR_INCOME', 'DROP_INCOME'] as const)(
    '%s requires a project',
    (type) => {
      expect(validate({ type, projectId: '' }).project).toBe('Виберіть проєкт')
    },
  )

  it.each([
    ['ADMIN_INCOME', 'GENERAL'],
    ['SENIOR_INCOME', 'GENERAL'],
    ['DROP_INCOME', 'GENERAL'],
    ['EXPENSE', 'PROJECT'],
  ] as const)('%s, %s: a remembered project waits for the list', (type, expenseScope) => {
    const form = { type, expenseScope, projectId: 'proj-1' }
    expect(validate({ ...form, projectsLoading: true }).project).toBe('Список ще завантажується')
    expect(validate(form).project).toBeUndefined()
  })

  it('a kind without a project does not wait for the list', () => {
    expect(validate({ type: 'EXPENSE', projectsLoading: true })).toEqual({})
  })

  it('EXPENSE does not carry a project', () => {
    expect(validate({ type: 'EXPENSE', projectId: '' }).project).toBeUndefined()
  })

  it('a PROJECT-scoped EXPENSE requires a project', () => {
    expect(validate({ type: 'EXPENSE', expenseScope: 'PROJECT', projectId: '' }).project).toBe(
      'Виберіть проєкт',
    )
    expect(
      validate({ type: 'EXPENSE', expenseScope: 'PROJECT', projectId: 'proj-1' }).project,
    ).toBeUndefined()
  })
})

describe('expense manager', () => {
  it('a MANAGER_SETTLEMENT EXPENSE requires a manager', () => {
    expect(
      validate({ type: 'EXPENSE', expenseScope: 'MANAGER_SETTLEMENT', receiverId: '' }).receiver,
    ).toBe('Виберіть менеджера')
    expect(
      validate({ type: 'EXPENSE', expenseScope: 'MANAGER_SETTLEMENT', receiverId: 'mgr-1' })
        .receiver,
    ).toBeUndefined()
  })

  it('a GENERAL EXPENSE needs neither a project nor a manager', () => {
    expect(
      validate({ type: 'EXPENSE', expenseScope: 'GENERAL', projectId: '', receiverId: '' }),
    ).toEqual({})
  })

  it('a PROJECT EXPENSE does not ask for a manager', () => {
    expect(
      validate({ type: 'EXPENSE', expenseScope: 'PROJECT', receiverId: '' }).receiver,
    ).toBeUndefined()
  })
})

describe('receipt', () => {
  it('a USDT link outside the explorers is named as such, not as a malformed hash', () => {
    const receipt: ReceiptState = {
      ...FILE_RECEIPT,
      mode: 'url',
      documentId: null,
      externalUrl: 'https://example.com/tx/0xabc',
    }
    const { receipt: message } = validate({ effectiveCurrency: 'USDT', receipt })
    expect(message).toBeTruthy()
    expect(message).not.toMatch(/посилання на транзакцію/)
  })

  it('is mandatory when the type carries one, and the message is translated (not a raw zod key)', () => {
    const empty: ReceiptState = { ...FILE_RECEIPT, documentId: null }
    const msg = validate({ receipt: empty }).receipt
    expect(msg).toBeTruthy()
    expect(msg).not.toMatch(/^zod\./)
  })

  it('is not checked when the type carries no receipt', () => {
    const empty: ReceiptState = { ...FILE_RECEIPT, documentId: null }
    expect(validate({ receipt: empty, showReceipt: false }).receipt).toBeUndefined()
  })

  it('an uploaded file is fine for a non-USDT currency', () => {
    expect(validate({ effectiveCurrency: 'EUR' }).receipt).toBeUndefined()
  })

  it('a file on its way counts as a file, but the submit waits for its document', () => {
    const uploading: ReceiptState = { ...FILE_RECEIPT, documentId: null, uploadId: 'upload-1' }
    expect(validate({ receipt: uploading }).receipt).toBe('Чек ще завантажується')
    expect(validate({ receipt: { ...uploading, documentId: 'doc-1' } }).receipt).toBeUndefined()
    // For USDT no file will do, so there is nothing to wait for.
    expect(validate({ receipt: uploading, effectiveCurrency: 'USDT' }).receipt).toBe(
      validate({ effectiveCurrency: 'USDT' }).receipt,
    )
  })

  it('a file mode ignores a stale link left over from url mode', () => {
    const stale: ReceiptState = { ...FILE_RECEIPT, externalUrl: 'https://stale.test/r' }
    expect(validate({ receipt: stale }).receipt).toBeUndefined()
  })

  it('url mode with a link is fine for a non-USDT currency', () => {
    const url: ReceiptState = {
      ...FILE_RECEIPT,
      mode: 'url',
      documentId: null,
      externalUrl: 'https://x.test/r',
    }
    expect(validate({ receipt: url }).receipt).toBeUndefined()
  })

  it('url mode ignores a stale document id left over from file mode', () => {
    const url: ReceiptState = {
      ...FILE_RECEIPT,
      mode: 'url',
      documentId: 'doc-stale',
      externalUrl: 'https://x.test/r',
    }
    expect(validate({ receipt: url }).receipt).toBeUndefined()
  })

  it('url mode with an empty link is missing', () => {
    const url: ReceiptState = { ...FILE_RECEIPT, mode: 'url', documentId: null, externalUrl: '' }
    expect(validate({ receipt: url }).receipt).toBeTruthy()
  })

  it('USDT accepts only a blockchain-explorer link', () => {
    const explorer: ReceiptState = {
      ...FILE_RECEIPT,
      mode: 'url',
      documentId: null,
      externalUrl: EXPLORER_URL,
    }
    expect(validate({ effectiveCurrency: 'USDT', receipt: explorer }).receipt).toBeUndefined()
    expect(validate({ effectiveCurrency: 'USDT' }).receipt).toBeTruthy() // uploaded file
  })
})

describe('receiver', () => {
  it('ADMIN_INCOME by an ADMIN needs an explicit receiver', () => {
    expect(validate({ type: 'ADMIN_INCOME', receiverId: '' }).receiver).toBe('Виберіть отримувача')
  })

  it('ADMIN_INCOME by a non-admin has no receiver picker, so nothing to validate', () => {
    expect(
      validate({ type: 'ADMIN_INCOME', receiverId: '', isAdmin: false }).receiver,
    ).toBeUndefined()
  })

  it('an ADMIN who picked a receiver is fine', () => {
    expect(validate({ type: 'ADMIN_INCOME', receiverId: 'adm-2' }).receiver).toBeUndefined()
  })

  it('SALARY needs an employee', () => {
    expect(validate({ type: 'SALARY', receiverId: '' }).receiver).toBe('Виберіть співробітника')
    expect(validate({ type: 'SALARY', receiverId: 'emp-1' }).receiver).toBeUndefined()
  })

  it('MANAGER_PAYOUT needs a manager', () => {
    expect(validate({ type: 'MANAGER_PAYOUT', receiverId: '' }).receiver).toBe('Виберіть менеджера')
    expect(validate({ type: 'MANAGER_PAYOUT', receiverId: 'mgr-1' }).receiver).toBeUndefined()
  })

  it.each(['USDT', 'EUR'] as const)(
    '%s refuses an explorer transaction link without a whole hash',
    (c) => {
      const malformed: ReceiptState = {
        ...FILE_RECEIPT,
        mode: 'url',
        documentId: null,
        externalUrl: 'https://etherscan.io/tx/0xabc',
      }
      expect(validate({ effectiveCurrency: c, receipt: malformed }).receipt).toMatch(
        /Вкажіть повне посилання на транзакцію/,
      )
      const bare = { ...malformed, externalUrl: `0x${'ab'.repeat(32)}` }
      expect(validate({ effectiveCurrency: c, receipt: bare }).receipt).toMatch(
        /Вкажіть повне посилання на транзакцію/,
      )
      const stale = { ...malformed, mode: 'file' as const, documentId: 'doc-1' }
      expect(validate({ effectiveCurrency: 'EUR', receipt: stale }).receipt).toBeUndefined()
    },
  )
})

it('a person cannot be missed while the list of people is still loading', () => {
  const salary = { type: 'SALARY', receiverId: '' } as const
  expect(validate({ ...salary, usersLoading: true }).receiver).toBe('Список ще завантажується')
  expect(validate({ ...salary, usersLoading: false }).receiver).not.toBe('Список ще завантажується')
})
