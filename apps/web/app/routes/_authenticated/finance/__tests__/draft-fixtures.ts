/** Builders and answers for the money-draft tests. Invented people only. */
import { act } from '@testing-library/react'
import { vi } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import type { CreateContent, CreateDraft } from '../create-drafts'
import { emptyCreateForm, type CreateForm } from '../components/dialogs/create-transaction/shared'

export const http = (status: number, data: object = {}) =>
  Object.assign(new Error(String(status)), { response: { status, data } })
export const noAnswer = () => new Error('Network Error')

type Over = Partial<Omit<CreateContent, 'form'>> & { form?: Partial<CreateForm> }

/** A salary of 100 USD to Олег, unless told otherwise. */
export function content({ form, ...over }: Over = {}): CreateContent {
  const type = over.type ?? 'SALARY'
  return {
    type,
    amount: 100,
    currency: 'USD',
    names: { project: null, receiver: 'Олег', payer: null },
    send: vi.fn(() => new Promise(() => {})),
    refresh: vi.fn(() => Promise.resolve()),
    onSaved: vi.fn(),
    ...over,
    form: {
      ...emptyCreateForm(type, false),
      receiverId: 'jun',
      salaryMonth: '2026-11',
      txDate: '2026-12-20',
      amount: '100',
      ...form,
    },
  }
}

export const draft = (
  over: Over & Partial<Omit<CreateDraft, keyof CreateContent>> = {},
): CreateDraft => {
  const {
    id,
    userId,
    key,
    keys,
    phase,
    isChecking,
    sentAt,
    firstSentAt,
    settledAt,
    error,
    savedId,
    ...rest
  } = over
  const sent = sentAt ?? Date.parse('2026-12-20T10:00:00Z')
  return {
    ...content(rest),
    id: id ?? 'd1',
    userId: userId ?? 'adm',
    key: key ?? 'k1',
    keys: keys ?? { SALARY: 'k1' },
    phase: phase ?? 'saving',
    isChecking: isChecking ?? false,
    sentAt: sent,
    firstSentAt: firstSentAt ?? sent,
    settledAt: settledAt ?? null,
    error: error ?? null,
    savedId: savedId ?? null,
  }
}

/** The server row of `content()`. */
export const tx = (over: Partial<TransactionDto> = {}): TransactionDto => ({
  id: 'tx-1',
  type: 'SALARY',
  status: 'PENDING',
  amount: '100.00',
  currency: 'USD',
  senderId: null,
  senderLabel: null,
  senderName: null,
  receiverId: 'jun',
  receiverLabel: null,
  receiverName: 'Олег',
  projectId: null,
  projectName: null,
  payoutRequestId: null,
  seniorSharePercent: null,
  receiptDocumentId: null,
  receiptExternalUrl: null,
  txHash: null,
  validatedBy: null,
  validatedAt: null,
  rejectionReason: null,
  notes: null,
  salaryMonth: '2026-11',
  txDate: '2026-12-20T12:00:00.000Z',
  createdBy: 'adm',
  txFromAddress: null,
  createdAt: '2026-12-20T10:00:00.000Z',
  updatedAt: '2026-12-20T10:00:00.000Z',
  ...over,
})

/** What mounting adds to a store of listeners: how many of them are left now. */
export function listenersOf(mount: () => void): () => number {
  const add = vi.spyOn(Set.prototype, 'add')
  mount()
  const added = add.mock.calls.flatMap(([value], i) =>
    typeof value === 'function' ? [{ store: add.mock.contexts[i] as Set<unknown>, value }] : [],
  )
  add.mockRestore()
  return () => added.filter(({ store, value }) => store.has(value)).length
}

/** A request whose answers the test gives, one per call. */
export function answers() {
  const pending: { ok: (v: unknown) => void; fail: (e: unknown) => void }[] = []
  return {
    send: vi.fn(
      (_key: string) => new Promise<unknown>((ok, fail) => void pending.push({ ok, fail })),
    ),
    ok: (call = 0, value: unknown = { id: 'tx-1' }) =>
      act(async () => void pending[call]!.ok(value)),
    fail: (error: unknown, call = 0) => act(async () => void pending[call]!.fail(error)),
  }
}
