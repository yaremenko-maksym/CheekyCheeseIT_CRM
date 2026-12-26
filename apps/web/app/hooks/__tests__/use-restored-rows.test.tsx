/** A brought back person keeps the place in the list until the person asks for the list anew. */
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import type { UserProfileDto } from '@crm/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRestoredRows, useRowFocus } from '../use-restored-rows'

vi.mock('@/lib/double-press', () => ({ DOUBLE_PRESS_MS: 500 }))

const user = (id: string, archivedAt: string | null = '2026-12-01') =>
  ({ id, displayName: id, archivedAt }) as unknown as UserProfileDto

function List({ rows, view }: { rows: UserProfileDto[] | undefined; view: string }) {
  const { rows: users, restored, onRestored } = useRestoredRows(rows, view)
  return (
    <ul>
      {users?.map((one) => (
        <Row
          key={one.id}
          user={one}
          restored={restored.has(one.id)}
          onRestored={() => onRestored(one)}
        />
      ))}
    </ul>
  )
}
function Row(props: { user: UserProfileDto; restored: boolean; onRestored: () => void }) {
  const row = useRowFocus<HTMLLIElement>(props.restored)
  return (
    <li ref={row}>
      <a href="#x">{props.user.id}</a>
      {props.restored ? (
        'back'
      ) : (
        <button onClick={props.onRestored}>restore {props.user.id}</button>
      )}
    </li>
  )
}
const texts = () => screen.queryAllByRole('listitem').map((row) => row.textContent)

describe('the list after a restore', () => {
  const both = [user('a'), user('b')]

  it('a background read without the person leaves the row where it was', () => {
    const { rerender } = render(<List rows={both} view="archived" />)
    fireEvent.click(screen.getByText('restore a'))
    expect(texts()).toEqual(['aback', 'brestore b'])
    rerender(<List rows={[user('b')]} view="archived" />)
    expect(texts()).toEqual(['aback', 'brestore b'])
    rerender(<List rows={[user('a', null), user('b')]} view="archived" />)
    expect(texts()).toEqual(['aback', 'brestore b'])
  })

  it('another view shows what the server has', () => {
    const { rerender } = render(<List rows={both} view="archived" />)
    fireEvent.click(screen.getByText('restore a'))
    rerender(<List rows={[user('b')]} view="archived hr" />)
    expect(texts()).toEqual(['brestore b'])
    rerender(<List rows={[user('b')]} view="archived" />)
    expect(texts()).toEqual(['brestore b'])
  })

  it('an answer that comes after the view changed keeps nothing', () => {
    const rows = [user('b')]
    const { result, rerender } = renderHook(({ view }) => useRestoredRows(rows, view), {
      initialProps: { view: 'one' },
    })
    const { onRestored } = result.current
    rerender({ view: 'two' })
    act(() => onRestored(user('a')))
    expect(result.current.rows).toEqual(rows)
    expect(result.current.restored.size).toBe(0)
  })

  it('archived again meanwhile: the row is what the server says, also after a later read', () => {
    const { rerender } = render(<List rows={both} view="archived" />)
    fireEvent.click(screen.getByText('restore a'))
    rerender(<List rows={[user('a', '2026-12-02'), user('b')]} view="archived" />)
    expect(texts()).toEqual(['arestore a', 'brestore b'])
    rerender(<List rows={[user('b')]} view="archived" />)
    expect(texts()).toEqual(['brestore b'])
  })

  describe('in a list that has the active ones too', () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())
    const restore = () => {
      const view = renderHook(({ rows }) => useRestoredRows(rows, 'all', true), {
        initialProps: { rows: both },
      })
      act(() => view.result.current.onRestored(both[0]!))
      return view
    }
    const active = [user('a', null), user('b')]

    it('says so for the time of a double press, then the row is an ordinary one', () => {
      const { result, rerender } = restore()
      rerender({ rows: active })
      act(() => vi.advanceTimersByTime(499))
      expect([...result.current.restored]).toEqual(['a'])
      act(() => vi.advanceTimersByTime(1))
      expect(result.current.restored.size).toBe(0)
      expect(result.current.rows).toEqual(active)
    })

    it('says so until the list has the active row', () => {
      const { result, rerender } = restore()
      act(() => vi.advanceTimersByTime(5_000))
      expect([...result.current.restored]).toEqual(['a'])
      rerender({ rows: active })
      expect(result.current.restored.size).toBe(0)
    })

    it('a second restore of the same person waits its own time', () => {
      const { result, rerender } = restore()
      act(() => vi.advanceTimersByTime(500))
      const later = user('a', '2026-12-02')
      rerender({ rows: [later, user('b')] })
      expect(result.current.restored.size).toBe(0)
      act(() => result.current.onRestored(later))
      rerender({ rows: active })
      expect([...result.current.restored]).toEqual(['a'])
      act(() => vi.advanceTimersByTime(500))
      expect(result.current.restored.size).toBe(0)
    })
  })

  it('no list yet is still no list', () => {
    render(<List rows={undefined} view="archived" />)
    expect(texts()).toEqual([])
  })

  it('the focus of the button goes to the link of the same row, a focus elsewhere stays', () => {
    render(
      <>
        <input aria-label="search" />
        <List rows={both} view="archived" />
      </>,
    )
    screen.getByText('restore a').focus()
    fireEvent.click(screen.getByText('restore a'))
    expect(screen.getByText('a')).toHaveFocus()
    screen.getByLabelText('search').focus()
    fireEvent.click(screen.getByText('restore b'))
    expect(screen.getByLabelText('search')).toHaveFocus()
  })
})
