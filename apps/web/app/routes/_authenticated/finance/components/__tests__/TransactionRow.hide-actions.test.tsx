/**
 * TransactionRow `hideActions` (PR #1602 QA-LOW-1): a MANAGER on another user's profile money tab
 * has no row action, so the profile table drops the actions column and the row drops its cell.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeAll(async () => {
  await loadCatalog('uk')
})

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, ...props }: { children: React.ReactNode } & Record<string, unknown>) => (
    <a {...(props as Record<string, unknown>)}>{children}</a>
  ),
}))

import { TransactionRow } from '../TransactionRow'

const OTHER_ID = '33333333-3333-4333-8333-333333333333'

const TX = {
  id: '22222222-2222-4222-8222-222222222222',
  type: 'SENIOR_INCOME',
  status: 'PENDING',
  amount: '560',
  currency: 'USDT',
  senderId: null,
  senderLabel: 'CLIENT',
  senderName: null,
  receiverId: OTHER_ID,
  receiverLabel: null,
  receiverName: null,
  projectId: null,
  projectName: null,
  payoutRequestId: null,
  seniorSharePercent: null,
  seniorSharePercentSource: null,
  receiptDocumentId: null,
  receiptExternalUrl: null,
  txHash: null,
  txFromAddress: null,
  validatedBy: null,
  validatedAt: null,
  rejectionReason: null,
  notes: null,
  salaryMonth: null,
  txDate: null,
  recipientId: OTHER_ID,
  createdBy: OTHER_ID,
  createdAt: '2026-06-01T10:00:00.000Z',
  updatedAt: '2026-06-01T10:00:00.000Z',
} as TransactionDto

function cellCount(extra: { hideActions?: true } = {}) {
  render(
    <table>
      <tbody>
        <TransactionRow tx={TX} role="MANAGER" rates={undefined} {...extra} />
      </tbody>
    </table>,
    { wrapper: I18nTestProvider },
  )
  return within(screen.getByRole('row')).getAllByRole('cell').length
}

describe('TransactionRow — hideActions', () => {
  it('renders the actions cell by default (6 cells)', () => {
    expect(cellCount()).toBe(6)
  })

  it('drops the actions cell when hideActions is set (5 cells)', () => {
    expect(cellCount({ hideActions: true })).toBe(5)
  })
})
