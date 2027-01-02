import { useEffect, useMemo, useRef } from 'react'
import type { TransactionDto } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { openDraft, useCreateDrafts } from './create-drafts'
import { draftIdOfRow, txRowControl } from './draft-view'
import { optimisticRows } from './optimistic-rows'
import { clearSavedRow, isSavedRowDeleted, useSavedRowRequest } from './open-saved-row'
import type { FinanceSearch } from './finance-search'

/**
 * The list with the creates on their way in it. A list narrowed by status leaves them out: the
 * status the server will give is not known, and the pill shows the save anyway.
 */
export function useDraftRows(
  transactions: TransactionDto[],
  search: FinanceSearch,
  openDetail: (tx: TransactionDto) => void,
): { rows: TransactionDto[]; onOpen: (tx: TransactionDto) => void } {
  const drafts = useCreateDrafts()
  // Stryker disable next-line OptionalChaining: the list renders for a signed-in user only.
  const isMasked = useAuth().user?.role === 'MANAGER'
  const isByStatus = search.status !== undefined || search.queue !== undefined
  const rows = useMemo(
    () =>
      isByStatus
        ? transactions
        : [...optimisticRows(drafts, transactions, isMasked), ...transactions],
    [drafts, transactions, isByStatus, isMasked],
  )

  // The focus put on the optimistic row moves on to the server row that takes its place.
  const followed = useRef<string | null>(null)
  useEffect(() => {
    // Stryker disable next-line OptionalChaining: a page with a body always has an active element.
    const focusedRow = document.activeElement?.closest<HTMLElement>('[data-tx-id]')?.dataset.txId
    const draftId = focusedRow === undefined ? null : draftIdOfRow(focusedRow)
    const savedId = drafts.find((d) => d.id === draftId)?.savedId
    if (followed.current && document.activeElement === document.body)
      txRowControl(followed.current)?.focus()
    followed.current = savedId ?? null
  }, [rows, drafts])

  return {
    rows,
    onOpen: (tx) => {
      const draftId = draftIdOfRow(tx.id)
      if (draftId === null) openDetail(tx)
      else openDraft(draftId)
    },
  }
}

/** «Відкрити» on the snackbar of a saved create: its detail opens once the list has the row. */
export function useOpenSavedRow(
  transactions: TransactionDto[],
  isFetching: boolean,
  openDetail: (tx: TransactionDto) => void,
  /** Lists the deleted rows too; absent when they are listed, or are not for this role. */
  showDeleted?: () => void,
): void {
  const savedId = useSavedRowRequest()
  useEffect(() => {
    const row = transactions.find((tx) => tx.id === savedId)
    if (savedId && !row && showDeleted && isSavedRowDeleted()) return showDeleted()
    if (row) openDetail(row)
    if (row || !isFetching) clearSavedRow()
  }, [savedId, transactions, isFetching, openDetail, showDeleted])
}
