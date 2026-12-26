import { describe, expect, it, vi } from 'vitest'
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

  it('calls onGone once when the row leaves the list, never on an explicit close (SOL2-M-2)', () => {
    const rows: Row[] = [{ id: 'a', status: 'PENDING' }]
    const onGone = vi.fn()
    const { result, rerender } = renderHook(({ r }) => useListedDetail(r, false, onGone), {
      initialProps: { r: rows },
    })
    act(() => result.current[1](rows[0]!))
    act(() => result.current[1](null))
    expect(onGone).not.toHaveBeenCalled()
    act(() => result.current[1](rows[0]!))
    rerender({ r: [] })
    rerender({ r: [] })
    expect(onGone).toHaveBeenCalledTimes(1)
  })

  it('opens the detail an address asks for once its row is listed; a foreign id opens nothing', () => {
    const rows: Row[] = [{ id: 'a', status: 'PENDING' }]
    const start = (id: string) =>
      renderHook(
        ({ r, loading }: { r: Row[]; loading: boolean }) =>
          useListedDetail(r, loading, undefined, id),
        { initialProps: { r: [] as Row[], loading: true } },
      )
    const known = start('a')
    expect(known.result.current[0]).toBeNull()
    expect(known.result.current[2]).toBe('a')
    known.rerender({ r: rows, loading: false })
    expect(known.result.current[0]?.id).toBe('a')
    const foreign = start('z')
    foreign.rerender({ r: rows, loading: false })
    expect(foreign.result.current[0]).toBeNull()
    expect(foreign.result.current[2]).toBeNull()
  })
})
