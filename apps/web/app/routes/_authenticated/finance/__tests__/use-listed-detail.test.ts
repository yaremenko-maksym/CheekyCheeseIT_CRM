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

describe('useListedDetail: a row the address asks for', () => {
  const show = (initial: { rows: Row[]; loading: boolean; isFetching: boolean }) =>
    renderHook((p) => useListedDetail(p.rows, p.loading, undefined, 'a', p.isFetching), {
      initialProps: initial,
    })
  const NONE = { rows: [] as Row[], loading: false, isFetching: false }

  it('is missing only once the list is read to the end without it', () => {
    const { result, rerender } = show({ rows: [], loading: true, isFetching: true })
    expect(result.current[3].isMissing).toBe(false)
    rerender({ ...NONE, isFetching: true })
    expect(result.current[3].isMissing).toBe(false)
    expect(result.current[2]).toBe('a')
    rerender(NONE)
    expect(result.current[3].isMissing).toBe(true)
    expect(result.current[2]).toBeNull()
  })

  it('opens the row a cached list lacked and the new read brought', () => {
    const { result, rerender } = show({ ...NONE, isFetching: true })
    rerender({ ...NONE, rows: [{ id: 'a', status: 'PAID' }] })
    expect(result.current[0]?.id).toBe('a')
    expect(result.current[3].isMissing).toBe(false)
  })

  it('after a listed row, one the list does not have yet is waited for', () => {
    const a = { id: 'a', status: 'PAID' }
    const b = { id: 'b', status: 'PAID' }
    const { result, rerender } = show({ ...NONE, rows: [a], isFetching: true })
    act(() => result.current[1](b))
    expect(result.current[2]).toBe('b')
    rerender({ ...NONE, rows: [a, b] })
    expect(result.current[0]).toEqual(b)
  })

  it('a row that was open and left the list is closed, not missing', () => {
    const { result, rerender } = show({ ...NONE, rows: [{ id: 'a', status: 'PAID' }] })
    rerender({ ...NONE, isFetching: true })
    expect(result.current[2]).toBeNull()
    expect(result.current[3].isMissing).toBe(false)
  })

  it('is forgotten on dismissal and when another row opens', () => {
    const { result } = show(NONE)
    act(() => result.current[3].forgetMissing())
    expect(result.current[3].isMissing).toBe(false)
    const other = show(NONE)
    const b = { id: 'b', status: 'PAID' }
    act(() => {
      other.rerender({ ...NONE, rows: [b] })
      other.result.current[1](b)
    })
    expect(other.result.current[0]).toEqual(b)
    expect(other.result.current[3].isMissing).toBe(false)
  })
})
