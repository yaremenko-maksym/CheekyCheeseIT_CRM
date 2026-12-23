import { useMemo, useState } from 'react'
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'

import { financeApi } from '@/routes/_authenticated/finance/api'

const newestFirst = (a: TransactionDto, b: TransactionDto) =>
  new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()

/**
 * The viewer's own transactions that are not finished, and the payout window over them.
 * The API returns a SENIOR or a DROP only the rows they send or receive.
 */
export function useInProgress(incomeType: 'SENIOR_INCOME' | 'DROP_INCOME', summaryKey: QueryKey) {
  const qc = useQueryClient()
  // `['transactions']` is not in the persist allow-list: it is never written to disk.
  const query = useQuery({
    queryKey: ['transactions'],
    queryFn: () => financeApi.getTransactions(),
    staleTime: 30_000,
  })
  const { data } = query

  /** Income that waits for validation or a payout, and the viewer's own unpaid payouts. */
  const rows = useMemo(
    () =>
      (data ?? [])
        .filter(
          (tx) =>
            (tx.type === incomeType && (tx.status === 'PENDING' || tx.status === 'VALIDATED')) ||
            (tx.type === 'PAYOUT' && tx.status === 'PENDING_PAYMENT'),
        )
        .sort(newestFirst),
    [data, incomeType],
  )
  /** Income that may go into a new payout request. */
  const validated = useMemo(() => rows.filter(isPayable), [rows])

  const [payout, setPayout] = useState<{ open: boolean; ids: string[] }>({ open: false, ids: [] })
  const refresh = () => {
    for (const queryKey of [['transactions'], ['payout-requests'], summaryKey])
      void qc.invalidateQueries({ queryKey })
  }

  return {
    query,
    rows,
    validated,
    refresh,
    /** No ids: the window opens with every payable income selected. */
    openPayout: (ids: string[]) => setPayout({ open: true, ids }),
    payoutModal: {
      open: payout.open,
      preselectedTxIds: payout.ids,
      validatedTxs: validated,
      onClose: () => {
        setPayout((prev) => ({ ...prev, open: false }))
        refresh()
      },
    },
  }
}

export const isPayable = (tx: TransactionDto): boolean =>
  tx.status === 'VALIDATED' && !tx.payoutRequestId
