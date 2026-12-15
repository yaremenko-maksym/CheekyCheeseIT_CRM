import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLingui } from '@lingui/react/macro'
import { useAuth } from '@/context/auth'
import { financeApi } from '../api'

export const CASH_PARTIES_QUERY_KEY = ['finance-cash-parties'] as const

/** Manager finance parity (D-API): active ADMINs a cash row may name as payer / recipient. */
export function useCashParties(enabled: boolean) {
  return useQuery({
    queryKey: CASH_PARTIES_QUERY_KEY,
    queryFn: financeApi.getCashParties,
    enabled,
  })
}

export type ManagerPartyOption = { id: string; displayName: string; isSelf: boolean }

/**
 * Manager finance parity (D-WEB): the party picker of a MANAGER — himself first ("Я (name)"),
 * then the active ADMINs from `/finance/cash-parties` minus himself. Empty for every other role.
 * The self entry needs no query, so it is there while the ADMIN list loads.
 */
export function useManagerPartyOptions(enabled: boolean): ManagerPartyOption[] {
  const { t } = useLingui()
  const { user } = useAuth()
  const manager = user?.role === 'MANAGER' ? user : undefined
  const { data: parties } = useCashParties(enabled && !!manager)

  return useMemo(() => {
    if (!manager) return []
    const name = manager.displayName
    return [
      { id: manager.id, displayName: t`Я (${name})`, isSelf: true },
      ...(parties ?? [])
        .filter((p) => p.id !== manager.id)
        .map((p) => ({ id: p.id, displayName: p.displayName, isSelf: false })),
    ]
  }, [manager, parties, t])
}
