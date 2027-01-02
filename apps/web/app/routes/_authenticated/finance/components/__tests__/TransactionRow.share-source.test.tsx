/**
 * TransactionRow senior-share source badge: the row says whether the percent came from the
 * project, the team or the senior's own default, and a legacy row without a source has no badge.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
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
  seniorSharePercent: 16,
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

function renderRow(source: TransactionDto['seniorSharePercentSource']) {
  render(
    <table>
      <tbody>
        <TransactionRow
          tx={{ ...TX, seniorSharePercentSource: source }}
          role="ADMIN"
          rates={undefined}
        />
      </tbody>
    </table>,
    { wrapper: I18nTestProvider },
  )
}

describe('TransactionRow — senior share source badge', () => {
  it.each([
    ['PROJECT', 'проєкт'],
    ['TEAM', 'команда'],
    ['USER_DEFAULT', 'за замовчуванням'],
  ] as const)('%s → "%s"', (source, label) => {
    renderRow(source)
    expect(screen.getByTestId(`tx-row-senior-share-source-${TX.id}`)).toHaveTextContent(label)
  })

  it('shows the percent without a badge when the row has no source', () => {
    renderRow(null)
    expect(screen.getByTestId(`tx-row-senior-share-${TX.id}`)).toHaveTextContent('16%')
    expect(screen.queryByTestId(`tx-row-senior-share-source-${TX.id}`)).toBeNull()
  })
})
