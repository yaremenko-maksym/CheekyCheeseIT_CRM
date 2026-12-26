import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'
import { api } from '@/lib/axios'
import { CLOCK_MARGIN_MS } from './draft-view'

/** The fresh list of the check sheet (foundation §5), read past the cache of the page. */
export interface CheckedList {
  rows: TransactionDto[]
  /** Server clock minus device clock; `null` when the response does not show its `Date`. */
  offset: number | null
  startedAt: number
}

async function readList(userId: string): Promise<CheckedList> {
  const startedAt = Date.now()
  const { data, headers } = await api.get<TransactionDto[]>('/transactions')
  // Absent when the API stands on another origin: it does not expose the header.
  const server = Date.parse(String(headers?.date))
  return {
    rows: data
      .filter((tx) => tx.createdBy === userId)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)),
    offset: Number.isNaN(server) ? null : server - Date.now(),
    startedAt,
  }
}

/**
 * The list for an open check sheet. At `gateAt` it is read again by itself; `isSettled` says that
 * a read begun after the gate succeeded, so a row the server wrote late would be in it.
 */
export function useCheckedList(open: boolean, userId: string, gateAt: number) {
  const query = useQuery({
    queryKey: ['transactions-check', userId],
    queryFn: () => readList(userId),
    enabled: open,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    // Offline it must say so, not wait.
    // Stryker disable next-line StringLiteral: every mode but the default `online` reads offline.
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const { refetch, isError, isFetching, data } = query
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!open) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the clock restarts with the sheet
    setNow(Date.now())
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [open])
  const isGatePassed = now >= gateAt
  useEffect(() => {
    if (open && isGatePassed) void refetch()
  }, [open, isGatePassed, refetch])
  return {
    list: isError ? undefined : data,
    updatedAt: query.dataUpdatedAt,
    isError,
    isFetching,
    refetch: () => void refetch(),
    isSettled: !isError && data !== undefined && data.startedAt >= gateAt,
  }
}

export type CheckTag = 'similar' | 'earlier' | 'new'
export interface CheckedRow {
  tx: TransactionDto
  tag: CheckTag
}

/** The server stamps a row a moment after the send; the margin absorbs rounding. */
const SEND_MARGIN_MS = 5_000

/** The records made since shortly before the send: a fast device clock must not hide a row. */
export const since = (sentAt: number): number => sentAt - CLOCK_MARGIN_MS

/** After a closed tab only the signed money is known, so nothing is ever a match. */
export function tagForLost(
  tx: TransactionDto,
  lost: readonly { t: number; amount: number; currency: string }[],
  offset: number | null,
): CheckedRow {
  const isAfter = (t: number) => Date.parse(tx.createdAt) >= t + (offset ?? 0) - SEND_MARGIN_MS
  const signed = signedAmountOf(tx)
  const isSimilar = lost.some(
    (m) => m.amount === signed && m.currency === tx.currency && isAfter(m.t),
  )
  const isNew = isAfter(Math.min(...lost.map((m) => m.t)))
  return { tx, tag: isSimilar ? 'similar' : isNew ? 'new' : 'earlier' }
}

export const signedAmountOf = (tx: TransactionDto): number =>
  tx.type.endsWith('_INCOME') ? Number(tx.amount) : -Number(tx.amount)
