/**
 * CompanySharePayoutStrip.test.tsx — task-company-share-cta (AC1).
 *
 * Covers:
 *   - null when nothing outstanding (zero rows, or still loading)
 *   - renders when there IS outstanding validated income for the CURRENT user
 *   - project count + amount reflect the actual (payable, not gross) data
 *   - другой senior's rows never count towards MY banner (receiverId scoping)
 *   - click calls onOpen
 */
import { render, screen, fireEvent } from '@testing-library/react'
import { describe, expect, it, vi, beforeAll } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { CompanySharePayoutStrip } from '../CompanySharePayoutStrip'

beforeAll(async () => {
  await loadCatalog('uk')
})

const ME = '00000000-0000-4000-a000-000000000001'
const OTHER_SENIOR = '00000000-0000-4000-a000-000000000002'

function makeTx(overrides: Partial<TransactionDto> = {}): TransactionDto {
  return {
    id: 'tx-1',
    type: 'SENIOR_INCOME',
    status: 'VALIDATED',
    amount: '1000',
    currency: 'USDT',
    senderId: null,
    senderName: null,
    senderLabel: 'Client Co',
    receiverId: ME,
    receiverName: 'Senior',
    receiverLabel: null,
    seniorSharePercent: 26,
    seniorSharePercentSource: 'USER_DEFAULT',
    dropSharePercent: null,
    dropSharePercentSource: null,
    projectId: 'p1',
    projectName: 'Project One',
    receiptDocumentId: null,
    receiptExternalUrl: null,
    notes: null,
    salaryMonth: null,
    txDate: null,
    txHash: null,
    txFromAddress: null,
    rejectionReason: null,
    payoutRequestId: null,
    validatedBy: 'accountant-1',
    validatedAt: '2026-07-01T00:00:00.000Z',
    createdBy: ME,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('CompanySharePayoutStrip', () => {
  it('renders nothing when there is no outstanding income', () => {
    const { container } = render(
      <CompanySharePayoutStrip
        transactions={[]}
        isLoading={false}
        currentUserId={ME}
        onOpen={vi.fn()}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('is grey and silent while the transactions load', () => {
    render(
      <CompanySharePayoutStrip transactions={[]} isLoading currentUserId={ME} onOpen={vi.fn()} />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByTestId('company-share-cta-loading')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByTestId('company-share-cta-loading')).toHaveClass(
      'rounded-2xl',
      '*:invisible',
    )
    // As many lines as an answer has.
    expect(screen.getByText('1 проєкт')).toBeInTheDocument()
    expect(screen.getByTestId('company-share-cta-amount')).toHaveTextContent(/0,00\D?USDT/)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('company-share-cta-strip')).not.toBeInTheDocument()
  })

  it('ignores VALIDATED income already attached to a payout request', () => {
    const { container } = render(
      <CompanySharePayoutStrip
        transactions={[makeTx({ payoutRequestId: 'pr-1' })]}
        isLoading={false}
        currentUserId={ME}
        onOpen={vi.fn()}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(container).toBeEmptyDOMElement()
  })

  it("ignores another senior's outstanding income (receiverId scoping)", () => {
    const { container } = render(
      <CompanySharePayoutStrip
        transactions={[makeTx({ receiverId: OTHER_SENIOR })]}
        isLoading={false}
        currentUserId={ME}
        onOpen={vi.fn()}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('renders the strip with project count and the PAYABLE (not gross) amount', () => {
    render(
      <CompanySharePayoutStrip
        transactions={[makeTx({ amount: '1000', seniorSharePercent: 26 })]}
        isLoading={false}
        currentUserId={ME}
        onOpen={vi.fn()}
      />,
      { wrapper: I18nTestProvider },
    )
    const strip = screen.getByTestId('company-share-cta-strip')
    expect(strip).toBeInTheDocument()
    expect(strip).toHaveTextContent('1')
    // Payable = 1000 * (1 - 0.26) = 740 — the gross 1000 must NOT appear as
    // the headline amount (AC1's exact regression concern).
    const amount = screen.getByTestId('company-share-cta-amount')
    expect(amount).toHaveTextContent('740')
    expect(amount).not.toHaveTextContent('1 000,00 USDT')
    expect(screen.getByRole('button', { name: 'Сплатити компанії' })).toBeInTheDocument()
  })

  it('an income without a share is counted with 26 %, as the request will be', () => {
    render(
      <CompanySharePayoutStrip
        transactions={[makeTx({ amount: '1000', seniorSharePercent: null })]}
        isLoading={false}
        currentUserId={ME}
        onOpen={vi.fn()}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByTestId('company-share-cta-amount')).toHaveTextContent('740,00 USDT')
  })

  it('shows what it holds once the transactions are there', () => {
    render(
      <CompanySharePayoutStrip
        transactions={[makeTx()]}
        isLoading={false}
        currentUserId={ME}
        onOpen={vi.fn()}
      />,
      { wrapper: I18nTestProvider },
    )
    const strip = screen.getByTestId('company-share-cta-strip')
    expect(screen.getByText(/^За підтвердженими доходами/)).not.toHaveClass('invisible')
    expect(screen.getByText(/^Кілька валют/)).toHaveClass('invisible')
    expect(strip).not.toHaveClass('*:invisible')
    expect(strip).not.toHaveAttribute('aria-hidden')
  })

  it('follows the list: a new income is counted at once', () => {
    const strip = (amount: string) => (
      <CompanySharePayoutStrip
        transactions={[makeTx({ amount, seniorSharePercent: 50 })]}
        isLoading={false}
        currentUserId={ME}
        onOpen={vi.fn()}
      />
    )
    const { rerender } = render(strip('100'), { wrapper: I18nTestProvider })
    rerender(strip('300'))
    expect(screen.getByTestId('company-share-cta-amount')).toHaveTextContent('150,00 USDT')
  })

  it('shares of 0.70 and 0.105 print 0,81', () => {
    render(
      <CompanySharePayoutStrip
        transactions={[
          makeTx({ id: 's1', amount: '1.4', seniorSharePercent: 50 }),
          makeTx({ id: 's2', amount: '0.21', seniorSharePercent: 50 }),
        ]}
        isLoading={false}
        currentUserId={ME}
        onOpen={vi.fn()}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByTestId('company-share-cta-amount')).toHaveTextContent('0,81 USDT')
  })

  it('counts distinct projects, not distinct transactions', () => {
    render(
      <CompanySharePayoutStrip
        transactions={[
          makeTx({ id: 't1', projectId: 'p1' }),
          makeTx({ id: 't2', projectId: 'p1' }),
          makeTx({ id: 't3', projectId: 'p2' }),
        ]}
        isLoading={false}
        currentUserId={ME}
        onOpen={vi.fn()}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByTestId('company-share-cta-strip')).toHaveTextContent('2')
  })

  it('calls onOpen when clicked', () => {
    const onOpen = vi.fn()
    render(
      <CompanySharePayoutStrip
        transactions={[makeTx()]}
        isLoading={false}
        currentUserId={ME}
        onOpen={onOpen}
      />,
      { wrapper: I18nTestProvider },
    )
    fireEvent.click(screen.getByRole('button', { name: 'Сплатити компанії' }))
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('shows the mixed-currency subtitle when the outstanding income spans multiple currencies', () => {
    render(
      <CompanySharePayoutStrip
        transactions={[
          makeTx({ id: 't1', currency: 'USDT' }),
          makeTx({ id: 't2', currency: 'EUR' }),
        ]}
        isLoading={false}
        currentUserId={ME}
        onOpen={vi.fn()}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByTestId('company-share-cta-strip')).toHaveTextContent(
      'Кілька валют. Точна сума у вікні оплати',
    )
    // Both sums in the room of one, and the usual text unseen: the strip is as high as the grey one.
    expect(screen.getByText(/USDT \+ .*EUR/)).toHaveClass('text-xs')
    expect(screen.getByText(/^За підтвердженими доходами/)).toHaveClass('invisible')
    expect(screen.getByText(/^Кілька валют/)).not.toHaveClass('invisible')
  })
})
