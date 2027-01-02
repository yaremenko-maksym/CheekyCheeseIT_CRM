import { useCallback } from 'react'
import { useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { showsPartyPair, txParties, withOwnPayoutName } from './tx-parties'

export { showsPartyPair, withOwnPayoutName }

/** `txParties` in the viewer's language: `FromTo` prints it and `useShownPartyNames` searches it. */
export function useShownParties() {
  const { t } = useLingui()
  return useCallback((tx: TransactionDto) => txParties(tx, t`Рахунок компанії`), [t])
}

/** The names a row prints, for the search fields of the transaction tables. */
export function useShownPartyNames(role: string) {
  const { user } = useAuth()
  const shownParties = useShownParties()
  return useCallback(
    (tx: TransactionDto): (string | null | undefined)[] => {
      if (!showsPartyPair(tx, role)) return [tx.receiverName]
      const parties = shownParties(withOwnPayoutName(tx, role, user))
      return [parties?.from, parties?.to].map((p) => p?.name ?? p?.label)
    },
    [shownParties, role, user],
  )
}
