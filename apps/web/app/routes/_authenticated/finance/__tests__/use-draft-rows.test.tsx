/** The list with the creates on their way in it: filters, the press, the focus, the saved row. */
import { act, render, renderHook, screen } from '@testing-library/react'
import type { TransactionDto } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({
  user: { id: 'adm', role: 'ADMIN' } as { id: string; role: string } | null,
}))
vi.mock('@/context/auth', () => ({ useAuth: () => auth }))
vi.mock('@/lib/reload-guard', () => ({ holdReload: () => () => {} }))

import { resetCreateDrafts, sendCreate, useSheetRequest } from '../create-drafts'
import { optimisticRowId } from '../draft-view'
import { clearSavedRow, openSavedRow, useSavedRowRequest } from '../open-saved-row'
import { useDraftRows, useOpenSavedRow } from '../use-draft-rows'
import type { FinanceSearch } from '../finance-search'
import { answers, content, listenersOf, tx } from './draft-fixtures'

const NEW = tx({ id: 'tx-9', createdAt: new Date().toISOString() })
const OLD = tx({ id: 'old', amount: '7' })
const openDetail = vi.fn()
const send = (over: Parameters<typeof content>[0] = {}) => {
  let id = ''
  act(() => {
    id = sendCreate('adm', content(over))
  })
  return id
}

beforeEach(() => {
  auth.user = { id: 'adm', role: 'ADMIN' }
  resetCreateDrafts()
  clearSavedRow()
  openDetail.mockClear()
  localStorage.clear()
})

describe('useDraftRows', () => {
  const rowsOf = (search: FinanceSearch, listed = [OLD]) =>
    renderHook(() => useDraftRows(listed, search, openDetail)).result

  it('puts the create above the rows of the server', () => {
    const result = rowsOf({})
    expect(result.current.rows).toEqual([OLD])
    const id = send()
    expect(result.current.rows.map((r) => r.id)).toEqual([optimisticRowId(id), 'old'])
  })

  it.each<[string, FinanceSearch, number]>([
    ['a status', { status: 'PAID' }, 1],
    ['a queue', { queue: 'validate' } as FinanceSearch, 1],
    ['a kind', { type: 'SALARY' } as FinanceSearch, 2],
  ])('narrowed by %s: the row must not contradict the filter', (_what, search, n) => {
    const result = rowsOf(search)
    send()
    expect(result.current.rows).toHaveLength(n)
  })

  it.each([
    ['ADMIN', 2],
    ['MANAGER', 1],
  ])('%s: a field that is absent does not make a second row for a MANAGER', (role, n) => {
    auth.user = { id: 'adm', role }
    const result = rowsOf({}, [tx({ receiverId: null, createdAt: new Date().toISOString() })])
    send({ form: { txDate: '' } })
    expect(result.current.rows).toHaveLength(n)
  })

  it('a press opens the draft in the sheet, a server row its detail', () => {
    const result = rowsOf({})
    const request = renderHook(() => useSheetRequest()).result
    const id = send()
    act(() => result.current.onOpen(result.current.rows[0]!))
    expect(request.current).toEqual({ draftId: id })
    expect(openDetail).not.toHaveBeenCalled()
    act(() => result.current.onOpen(OLD))
    expect(openDetail).toHaveBeenCalledWith(OLD)
  })
})

describe('the focus on an optimistic row', () => {
  function List({ listed }: { listed: TransactionDto[] }) {
    const { rows } = useDraftRows(listed, {}, openDetail)
    return (
      <>
        <button>Elsewhere</button>
        <ul>
          {rows.map((r) => (
            <li key={r.id} data-tx-id={r.id}>
              <button>{r.id}</button>
            </li>
          ))}
        </ul>
      </>
    )
  }
  async function savedUnderFocus(focused: (id: string) => string) {
    const server = answers()
    const view = render(<List listed={[OLD]} />)
    const id = send({ send: server.send, refresh: () => new Promise(() => {}) })
    screen.getByRole('button', { name: focused(optimisticRowId(id)) }).focus()
    await server.ok(0, { id: 'tx-9' })
    view.rerender(<List listed={[NEW, OLD]} />)
    return () => view.rerender(<List listed={[OLD, NEW]} />)
  }

  it('moves on to the server row that takes its place', async () => {
    await savedUnderFocus((row) => row)
    expect(screen.getByRole('button', { name: 'tx-9' })).toHaveFocus()
  })

  it.each(['old', 'Elsewhere'])('a focus on %s stays there', async (name) => {
    await savedUnderFocus(() => name)
    expect(screen.getByRole('button', { name })).toHaveFocus()
  })

  it('is not taken from where the person went meanwhile', async () => {
    const server = answers()
    const view = render(<List listed={[OLD]} />)
    const id = send({ send: server.send, refresh: () => new Promise(() => {}) })
    screen.getByRole('button', { name: optimisticRowId(id) }).focus()
    await server.ok(0, { id: 'tx-9' })
    screen.getByRole('button', { name: 'Elsewhere' }).focus()
    view.rerender(<List listed={[NEW, OLD]} />)
    expect(screen.getByRole('button', { name: 'Elsewhere' })).toHaveFocus()
  })

  it('a focus lost with another row does not jump to the saved one', async () => {
    const server = answers()
    const view = render(<List listed={[OLD]} />)
    send({ send: server.send, refresh: () => new Promise(() => {}) })
    screen.getByRole('button', { name: 'old' }).focus()
    await server.ok(0, { id: 'tx-9' })
    view.rerender(<List listed={[NEW]} />)
    expect(document.body).toHaveFocus()
  })

  it('has nowhere to go when the read list does not have the row', async () => {
    const server = answers()
    render(<List listed={[OLD]} />)
    const id = send({ send: server.send })
    screen.getByRole('button', { name: optimisticRowId(id) }).focus()
    await server.ok(0, { id: 'tx-9' })
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    expect(document.body).toHaveFocus()
  })

  it('is handed over once, not again after the person left the list', async () => {
    const again = await savedUnderFocus((row) => row)
    screen.getByRole('button', { name: 'tx-9' }).blur()
    again()
    expect(document.body).toHaveFocus()
  })
})

describe('useOpenSavedRow: «Відкрити» on the snackbar', () => {
  const setup = (listed: TransactionDto[], isFetching: boolean) =>
    renderHook((p) => useOpenSavedRow(p.listed, p.isFetching, openDetail), {
      initialProps: { listed, isFetching },
    })

  it('opens a listed row once', () => {
    const { rerender } = setup([OLD, NEW], false)
    expect(openDetail).not.toHaveBeenCalled()
    act(() => openSavedRow('tx-9', 'adm'))
    expect(openDetail).toHaveBeenCalledTimes(1)
    expect(openDetail).toHaveBeenCalledWith(NEW)
    rerender({ listed: [NEW], isFetching: false })
    expect(openDetail).toHaveBeenCalledTimes(1)
  })

  it('waits for a list that is still being read', () => {
    const { rerender } = setup([OLD], true)
    act(() => openSavedRow('tx-9', 'adm'))
    expect(openDetail).not.toHaveBeenCalled()
    rerender({ listed: [NEW, OLD], isFetching: false })
    expect(openDetail).toHaveBeenCalledWith(NEW)
  })

  it('a page that is gone is not told any more', () => {
    let view!: { unmount: () => void }
    const left = listenersOf(() => (view = renderHook(() => useSavedRowRequest())))
    expect(left()).toBe(1)
    view.unmount()
    expect(left()).toBe(0)
  })

  it('a deleted row: asks for the deleted ones first, then opens it', () => {
    const showDeleted = vi.fn()
    const { rerender } = renderHook(
      (p: { listed: TransactionDto[]; show?: () => void }) =>
        useOpenSavedRow(p.listed, false, openDetail, p.show),
      {
        initialProps: { listed: [OLD], show: showDeleted } as {
          listed: TransactionDto[]
          show?: () => void
        },
      },
    )
    act(() => openSavedRow('tx-9', 'adm', { isDeleted: true }))
    expect(showDeleted).toHaveBeenCalledTimes(1)
    expect(openDetail).not.toHaveBeenCalled()
    rerender({ listed: [OLD, NEW] })
    expect(openDetail).toHaveBeenCalledWith(NEW)
  })

  it('a row that is not deleted never turns the deleted ones on', () => {
    const showDeleted = vi.fn()
    renderHook(() => useOpenSavedRow([OLD], false, openDetail, showDeleted))
    act(() => openSavedRow('tx-9', 'adm'))
    expect(showDeleted).not.toHaveBeenCalled()
    expect(openDetail).not.toHaveBeenCalled()
  })

  it('the deleted row of another person turns nothing on', () => {
    const showDeleted = vi.fn()
    act(() => openSavedRow('tx-9', 'someone-else', { isDeleted: true }))
    renderHook(() => useOpenSavedRow([OLD], true, openDetail, showDeleted))
    expect(showDeleted).not.toHaveBeenCalled()
    act(() => clearSavedRow())
  })

  it('gives up on a row the read list does not have', () => {
    const { rerender } = setup([OLD], false)
    act(() => openSavedRow('tx-9', 'adm'))
    rerender({ listed: [NEW], isFetching: false })
    expect(openDetail).not.toHaveBeenCalled()
  })
})

it('a saved row is opened for the person who saved it only', () => {
  const row = () => renderHook(() => useSavedRowRequest()).result.current
  act(() => openSavedRow('tx-9', 'adm'))
  expect(row()).toBe('tx-9')
  auth.user = { id: 'other', role: 'ADMIN' }
  expect(row()).toBeNull()
  auth.user = null
  expect(row()).toBeNull()
})
