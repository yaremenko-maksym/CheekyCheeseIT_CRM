/** The open detail and `?tx=`: one step of history on a page device, none beside the list. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import type { FinanceSearch } from '../finance-search'
import { useDetailAddress } from '../use-detail-address'

const navigate = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }))

const open = vi.fn()
const back = vi.spyOn(window.history, 'back').mockImplementation(() => {})
const LIST: FinanceSearch = { page: 2 }

function setup(id: string | null, search: FinanceSearch, isPage = true) {
  return renderHook((p) => useDetailAddress({ open, ...p }), {
    initialProps: { id, search, isPage },
  })
}

beforeEach(() => {
  navigate.mockClear()
  open.mockClear()
  back.mockClear()
})

describe('useDetailAddress', () => {
  it('a page device: opening adds a step and keeps the filters, closing takes the step back', () => {
    const { rerender } = setup(null, LIST)
    expect(navigate).not.toHaveBeenCalled()
    rerender({ id: 'a', search: LIST, isPage: true })
    expect(navigate).toHaveBeenCalledExactlyOnceWith({
      to: '/finance',
      search: { page: 2, tx: 'a' },
      replace: false,
      resetScroll: false,
    })
    rerender({ id: 'a', search: { page: 2, tx: 'a' }, isPage: true })
    expect(open).not.toHaveBeenCalled()
    rerender({ id: null, search: { page: 2, tx: 'a' }, isPage: true })
    expect(back).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledTimes(1)
  })

  it('Back of the browser closes the detail and takes no second step', () => {
    const { rerender } = setup(null, LIST)
    rerender({ id: 'a', search: LIST, isPage: true })
    rerender({ id: 'a', search: { page: 2, tx: 'a' }, isPage: true })
    rerender({ id: 'a', search: LIST, isPage: true })
    expect(open).toHaveBeenCalledExactlyOnceWith(null)
    rerender({ id: null, search: LIST, isPage: true })
    expect(back).not.toHaveBeenCalled()
    expect(navigate).toHaveBeenCalledTimes(1)
  })

  it('Forward opens the detail again', () => {
    const { rerender } = setup(null, LIST)
    rerender({ id: null, search: { page: 2, tx: 'a' }, isPage: true })
    expect(open).toHaveBeenCalledExactlyOnceWith('a')
  })

  it('an address opened directly: closing replaces it and never leaves the page', () => {
    const { rerender } = setup('a', { page: 2, tx: 'a' })
    expect(open).not.toHaveBeenCalled()
    rerender({ id: null, search: { page: 2, tx: 'a' }, isPage: true })
    expect(back).not.toHaveBeenCalled()
    expect(navigate).toHaveBeenCalledExactlyOnceWith({
      to: '/finance',
      search: { page: 2 },
      replace: true,
      resetScroll: false,
    })
  })

  it('another row in place of one opened by its address: closing never leaves the page', () => {
    const { rerender } = setup('a', { tx: 'a' })
    rerender({ id: 'b', search: { tx: 'a' }, isPage: true })
    rerender({ id: 'b', search: { tx: 'b' }, isPage: true })
    rerender({ id: null, search: { tx: 'b' }, isPage: true })
    expect(back).not.toHaveBeenCalled()
    expect(navigate).toHaveBeenLastCalledWith(expect.objectContaining({ search: {} }))
  })

  it('Back past an opened row to the address the page began with: closing never leaves it', () => {
    const { rerender } = setup(null, LIST)
    rerender({ id: 'b', search: LIST, isPage: true })
    rerender({ id: 'b', search: { page: 2, tx: 'b' }, isPage: true })
    rerender({ id: 'b', search: LIST, isPage: true })
    rerender({ id: null, search: LIST, isPage: true })
    rerender({ id: null, search: { tx: 'a' }, isPage: true })
    expect(open).toHaveBeenLastCalledWith('a')
    rerender({ id: 'a', search: { tx: 'a' }, isPage: true })
    rerender({ id: null, search: { tx: 'a' }, isPage: true })
    expect(back).not.toHaveBeenCalled()
    expect(navigate).toHaveBeenLastCalledWith(expect.objectContaining({ search: {} }))
  })

  it('a tablet turned beside the list: the row pressed before the step is back stays open', () => {
    const { rerender } = setup(null, LIST)
    rerender({ id: 'a', search: LIST, isPage: true })
    rerender({ id: 'a', search: { page: 2, tx: 'a' }, isPage: true })
    rerender({ id: 'b', search: { page: 2, tx: 'a' }, isPage: false })
    expect(back).toHaveBeenCalledTimes(1)
    // Closed too before the step is back: one more would leave the page.
    rerender({ id: null, search: { page: 2, tx: 'a' }, isPage: false })
    expect(back).toHaveBeenCalledTimes(1)
    rerender({ id: 'b', search: LIST, isPage: false })
    expect(open).not.toHaveBeenCalled()
  })

  it('beside the list no step is added; another row drops the address of the first', () => {
    const { rerender } = setup(null, LIST, false)
    rerender({ id: 'a', search: LIST, isPage: false })
    expect(navigate).not.toHaveBeenCalled()

    const direct = setup('a', { tx: 'a' }, false)
    direct.rerender({ id: 'b', search: { tx: 'a' }, isPage: false })
    expect(navigate).toHaveBeenCalledExactlyOnceWith({
      to: '/finance',
      search: {},
      replace: true,
      resetScroll: false,
    })
    direct.rerender({ id: 'b', search: {}, isPage: false })
    expect(open).not.toHaveBeenCalled()
  })
})
