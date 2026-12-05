import { describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useListedDetail } from '../use-listed-detail'

type Row = { id: string; status: string }

describe('useListedDetail', () => {
  it('shows the refetched row, not the copy taken when it opened (CR-FIN-M-1)', () => {
    const before: Row[] = [{ id: 'a', status: 'PENDING' }]
    const { result, rerender } = renderHook(({ rows }) => useListedDetail(rows, false), {
      initialProps: { rows: before },
    })
    act(() => result.current[1](before[0]!))
    expect(result.current[0]?.status).toBe('PENDING')
    rerender({ rows: [{ id: 'a', status: 'VALIDATED' }] })
    expect(result.current[0]?.status).toBe('VALIDATED')
  })

  it('closes when the row leaves the list, and stays closed when it returns', () => {
    const rows: Row[] = [{ id: 'a', status: 'PENDING' }]
    const { result, rerender } = renderHook(({ rows: r }) => useListedDetail(r, false), {
      initialProps: { rows },
    })
    act(() => result.current[1](rows[0]!))
    rerender({ rows: [] })
    expect(result.current[0]).toBeNull()
    rerender({ rows })
    expect(result.current[0]).toBeNull()
  })

  it('waits while the list is loading', () => {
    const rows: Row[] = [{ id: 'a', status: 'PENDING' }]
    const { result, rerender } = renderHook(({ r, loading }) => useListedDetail(r, loading), {
      initialProps: { r: rows, loading: false },
    })
    act(() => result.current[1](rows[0]!))
    rerender({ r: [], loading: true })
    rerender({ r: rows, loading: false })
    expect(result.current[0]?.id).toBe('a')
  })
})
