/**
 * CR-FIN-M-3: the desktop sort header through the real `DeskTable` — the active header's
 * `aria-sort` and the row order agree in both directions.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import type { FinanceSearch } from '../../finance-search'

vi.mock('@/lib/telemetry', () => ({ trackFeatureClick: vi.fn() }))

import { TransactionsTable } from '../TransactionsTable'

beforeAll(async () => {
  await loadCatalog('uk')
})

const tx = (id: string, amount: string): TransactionDto =>
  ({
    id,
    type: 'ADMIN_INCOME',
    status: 'VALIDATED',
    senderName: null,
    receiverName: `R ${id}`,
    senderLabel: null,
    receiverLabel: null,
    projectName: null,
    amount,
    currency: 'USD',
    txDate: '2026-06-01T00:00:00.000Z',
    createdAt: '2026-06-01T00:00:00.000Z',
  }) as unknown as TransactionDto

const noop = () => {}

function Host() {
  const [search, setSearch] = useState<FinanceSearch>({})
  return (
    <TransactionsTable
      transactions={[tx('mid', '200'), tx('low', '100'), tx('high', '300')]}
      loading={false}
      role="ADMIN"
      canCreate
      rates={undefined}
      search={search}
      onSearchChange={setSearch}
      onDetail={noop}
      onValidate={noop}
      onEdit={noop}
      onAdminEdit={noop}
      onDelete={noop}
      onPaySalary={noop}
      onAddSalaryPart={noop}
      onSettleSeniorPayout={noop}
      onOpenPayoutDetail={noop}
      onConfirmPayout={noop}
    />
  )
}

const order = () => screen.getAllByRole('row').flatMap((r) => r.getAttribute('data-tx-id') ?? [])

describe('TransactionsTable — desktop sort header (CR-FIN-M-3)', () => {
  it('«Сума» sorts desc then asc; aria-sort and the row order follow', async () => {
    render(<Host />, { wrapper: I18nTestProvider })
    const amountTh = screen.getByRole('columnheader', { name: /Сума/ })
    expect(amountTh).not.toHaveAttribute('aria-sort')
    expect(screen.getByRole('columnheader', { name: /Дата/ })).toHaveAttribute(
      'aria-sort',
      'descending',
    )

    await userEvent.click(screen.getByRole('button', { name: 'Сортування: Сума' }))
    expect(screen.getByRole('columnheader', { name: /Сума/ })).toHaveAttribute(
      'aria-sort',
      'descending',
    )
    expect(order()).toEqual(['high', 'mid', 'low'])

    await userEvent.click(screen.getByRole('button', { name: 'Сортування: Сума' }))
    expect(screen.getByRole('columnheader', { name: /Сума/ })).toHaveAttribute(
      'aria-sort',
      'ascending',
    )
    expect(order()).toEqual(['low', 'mid', 'high'])
    expect(screen.getByRole('columnheader', { name: /Дата/ })).not.toHaveAttribute('aria-sort')
  })
})
