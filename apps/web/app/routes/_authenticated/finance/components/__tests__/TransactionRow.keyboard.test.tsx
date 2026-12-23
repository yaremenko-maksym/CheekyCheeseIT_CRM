/**
 * QA-MED-1 of the review of PR 1790: a key pressed on a button inside the row belongs to that
 * button. The row took Enter and Space from it, so "Transaction details" opened instead.
 */
import { describe, expect, it, vi, beforeAll } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeAll(async () => {
  await loadCatalog('uk')
})

vi.mock('motion/react', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  m: new Proxy(
    {},
    {
      get:
        (_t, tag: string) =>
        ({ children, ...props }: Record<string, unknown>) => {
          const Tag = tag as keyof React.JSX.IntrinsicElements
          const { layout, initial, animate, exit, transition, ...rest } = props as Record<
            string,
            unknown
          >
          void layout
          void initial
          void animate
          void exit
          void transition
          return <Tag {...rest}>{children as React.ReactNode}</Tag>
        },
    },
  ),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, ...props }: { children: React.ReactNode } & Record<string, unknown>) => (
    <a {...(props as Record<string, unknown>)}>{children}</a>
  ),
}))

import { TransactionRow } from '../TransactionRow'

const AUTHOR_ID = '11111111-1111-4111-8111-111111111111'
const TX_ID = '22222222-2222-4222-8222-222222222222'

function makeTx(overrides: Partial<TransactionDto> = {}): TransactionDto {
  return {
    id: TX_ID,
    type: 'ADMIN_INCOME',
    status: 'VALIDATED',
    amount: '500',
    currency: 'USD',
    senderId: AUTHOR_ID,
    senderLabel: null,
    senderName: 'Author',
    receiverId: null,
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
    recipientId: null,
    createdBy: AUTHOR_ID,
    createdAt: '2026-06-01T10:00:00.000Z',
    updatedAt: '2026-06-01T10:00:00.000Z',
    ...overrides,
  }
}

function renderRow() {
  const onClick = vi.fn()
  const onAdminEdit = vi.fn()
  render(
    <table>
      <tbody>
        <TransactionRow
          tx={makeTx()}
          role="ADMIN"
          rates={undefined}
          currentUserId={null}
          onValidate={() => {}}
          onEdit={() => {}}
          onAdminEdit={onAdminEdit}
          onDelete={() => {}}
          onPaySalary={() => {}}
          onOpenPayoutDetail={() => {}}
          onConfirmPayout={() => {}}
          onClick={onClick}
        />
      </tbody>
    </table>,
    { wrapper: I18nTestProvider },
  )
  return { onClick, onAdminEdit }
}

describe('TransactionRow: keyboard', () => {
  it.each(['{Enter}', ' '])('key "%s" on an inner button presses only that button', async (key) => {
    const { onClick, onAdminEdit } = renderRow()
    screen.getByTitle('Редагувати').focus()
    await userEvent.keyboard(key)
    expect(onAdminEdit).toHaveBeenCalledTimes(1)
    expect(onClick).not.toHaveBeenCalled()
  })

  it.each(['{Enter}', ' '])('key "%s" on the row itself opens the details once', async (key) => {
    const { onClick, onAdminEdit } = renderRow()
    screen.getByTestId(`tx-row-${TX_ID}`).focus()
    await userEvent.keyboard(key)
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(onAdminEdit).not.toHaveBeenCalled()
  })

  it('is marked as a list row, so focus finds the next one after a delete or a payment', () => {
    renderRow()
    expect(screen.getByTestId(`tx-row-${TX_ID}`)).toHaveAttribute('data-list-row')
  })
})
