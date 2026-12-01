/**
 * TransactionRow first paint with the REAL motion runtime (the gate tests stub motion out):
 * legacy rows in the v2 shell drop the entrance fade, so a row paints its final opacity on the
 * first frame — full for a live row, dimmed for a deleted one.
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

const VIEWER_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_ID = '33333333-3333-4333-8333-333333333333'
const TX_ID = '22222222-2222-4222-8222-222222222222'

function makeTx(overrides: Partial<TransactionDto> = {}): TransactionDto {
  return {
    id: TX_ID,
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
    ...overrides,
  }
}

function renderRow(tx: TransactionDto, role: string) {
  return render(
    <table>
      <tbody>
        <TransactionRow
          tx={tx}
          role={role}
          rates={undefined}
          currentUserId={VIEWER_ID}
          onValidate={() => {}}
          onEdit={() => {}}
          onAdminEdit={() => {}}
          onDelete={() => {}}
          onPaySalary={() => {}}
          onOpenPayoutDetail={() => {}}
          onConfirmPayout={() => {}}
        />
      </tbody>
    </table>,
    { wrapper: I18nTestProvider },
  )
}

describe('TransactionRow — first paint', () => {
  it('a live row paints at full opacity, with no entrance fade', () => {
    renderRow(makeTx(), 'ADMIN')
    expect(screen.getByRole('row').style.opacity).toBe('1')
  })

  it('a deleted row paints dimmed straight away', () => {
    renderRow(makeTx({ deletedAt: '2026-10-04T18:00:00.000Z' } as Partial<TransactionDto>), 'ADMIN')
    expect(screen.getByRole('row').style.opacity).toBe('0.55')
  })
})
