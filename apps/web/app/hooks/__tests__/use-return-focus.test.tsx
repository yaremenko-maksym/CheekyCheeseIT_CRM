/**
 * `useReturnFocus`: a stale opener must not outlive its close. Radix skips `onOpenAutoFocus` when
 * focus is already inside the content on open, so the previous opener would otherwise be reused.
 */
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useReturnFocus } from '../use-return-focus'

function button(label: string) {
  const el = document.createElement('button')
  el.textContent = label
  document.body.appendChild(el)
  return el
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('useReturnFocus', () => {
  it('returns focus to the opener captured on open', () => {
    const opener = button('A')
    const inside = button('inside')
    const { result } = renderHook(() => useReturnFocus(undefined, undefined))
    opener.focus()
    result.current.onOpenAutoFocus(new Event('focus', { cancelable: true }))
    // Focus moved into the surface, which is gone by close, so only opener.focus() can bring it back.
    inside.focus()
    inside.remove()
    expect(document.body).toHaveFocus()
    const close = new Event('focus', { cancelable: true })
    result.current.onCloseAutoFocus(close)
    expect(close.defaultPrevented).toBe(true)
    expect(opener).toHaveFocus()
  })

  it('leaves focus where the page put it while the surface closed', () => {
    const opener = button('A')
    const nextRow = button('next row')
    const { result } = renderHook(() => useReturnFocus(undefined, undefined))
    opener.focus()
    result.current.onOpenAutoFocus(new Event('focus', { cancelable: true }))
    nextRow.focus()
    const close = new Event('focus', { cancelable: true })
    result.current.onCloseAutoFocus(close)
    // Prevented, so Radix does not move it to its trigger either.
    expect(close.defaultPrevented).toBe(true)
    expect(nextRow).toHaveFocus()
  })

  it('does not reuse a previous opener when the next open skips onOpenAutoFocus', () => {
    const a = button('A')
    const inside = button('inside')
    const { result } = renderHook(() => useReturnFocus(undefined, undefined))
    // Open 1: focus on A, captured; close returns to A.
    a.focus()
    result.current.onOpenAutoFocus(new Event('focus', { cancelable: true }))
    result.current.onCloseAutoFocus(new Event('focus', { cancelable: true }))
    expect(a).toHaveFocus()
    // Open 2: focus is already inside the content, so Radix never calls onOpenAutoFocus.
    inside.focus()
    const close = new Event('focus', { cancelable: true })
    result.current.onCloseAutoFocus(close)
    expect(close.defaultPrevented).toBe(false)
    expect(a).not.toHaveFocus()
  })
})

// QA-LOW-1 and QA-LOW-2 of PR 1790: an action that removes its own opener dropped focus to <body>.
describe('useReturnFocus: the opener is gone', () => {
  const page = `
    <main id="app-content" tabindex="-1">
      <div data-list-row id="row-1"><span>1</span><a href="/1">one</a><button>Delete 1</button></div>
      <div data-list-row id="row-2" tabindex="0"><button>Delete 2</button></div>
      <div data-list-row id="row-3"><button disabled>Pay 3</button><button>Delete 3</button></div>
      <button id="elsewhere">Elsewhere</button>
    </main>`
  // eslint-disable-next-line testing-library/no-node-access -- plain markup without React, the hook itself works on selectors
  const el = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const inRow = (n: number) => el(`#row-${n} button:last-child`)

  /** Opens the surface from `opener`; returns its close. */
  function openFrom(opener: HTMLElement) {
    const { result } = renderHook(() => useReturnFocus(undefined, undefined))
    opener.focus()
    result.current.onOpenAutoFocus(new Event('focus', { cancelable: true }))
    opener.blur()
    return () => {
      const event = new Event('focus', { cancelable: true })
      result.current.onCloseAutoFocus(event)
      return event
    }
  }

  it('goes to the next row when the row left before the close', () => {
    document.body.innerHTML = page
    const close = openFrom(inRow(1))
    el('#row-1').remove()
    expect(close().defaultPrevented).toBe(true)
    expect(el('#row-2')).toHaveFocus()
  })

  it('goes to the first control of the next row when that row takes no focus itself', () => {
    document.body.innerHTML = page
    const close = openFrom(inRow(2))
    el('#row-2').remove()
    close()
    expect(inRow(3)).toHaveFocus()
  })

  it('goes to the next row when the list reloads after the close', async () => {
    document.body.innerHTML = page
    openFrom(inRow(1))()
    expect(inRow(1)).toHaveFocus()
    el('#row-1').remove()
    await waitFor(() => expect(el('#row-2')).toHaveFocus())
    // And once more: the held row goes too.
    el('#row-2').remove()
    await waitFor(() => expect(inRow(3)).toHaveFocus())
  })

  it('stays in the row when only the button left', () => {
    document.body.innerHTML = page
    const close = openFrom(inRow(1))
    inRow(1).remove()
    close()
    expect(el('#row-1 a')).toHaveFocus()
  })

  it('goes to the nearest row before it from the last row', () => {
    document.body.innerHTML = page
    const close = openFrom(inRow(3))
    el('#row-3').remove()
    close()
    expect(el('#row-2')).toHaveFocus()
  })

  it('goes to the page from the only row', () => {
    document.body.innerHTML = page
    el('#row-2').remove()
    el('#row-3').remove()
    const close = openFrom(inRow(1))
    el('#row-1').remove()
    close()
    expect(el('main')).toHaveFocus()
  })

  it('goes to the page, not to a row, from an opener outside the list', () => {
    document.body.innerHTML = page
    const close = openFrom(el('#elsewhere'))
    el('#elsewhere').remove()
    close()
    expect(el('main')).toHaveFocus()
  })

  it('goes to the surface around the opener, not to the page behind it', () => {
    document.body.innerHTML = `${page}<div role="dialog" tabindex="-1"><button>Open</button></div>`
    const opener = el('[role="dialog"] button')
    const close = openFrom(opener)
    opener.remove()
    close()
    expect(el('[role="dialog"]')).toHaveFocus()
  })

  it('goes from a menu item, which left with its menu, to the button of the menu', () => {
    document.body.innerHTML = `<button id="actions">Actions</button>
      <div role="menu" aria-labelledby="actions"><div role="menuitem" tabindex="-1">Note</div></div>`
    const close = openFrom(el('[role="menuitem"]'))
    el('[role="menu"]').remove()
    close()
    expect(el('#actions')).toHaveFocus()
  })

  it('does not take focus back from a person who has moved on', async () => {
    document.body.innerHTML = page
    openFrom(inRow(1))()
    el('#elsewhere').focus()
    el('#row-1').remove()
    await new Promise((resolve) => setTimeout(resolve))
    expect(el('#elsewhere')).toHaveFocus()
    // The watch ended with that move: a later removal is not its business.
    el('#elsewhere').remove()
    await new Promise((resolve) => setTimeout(resolve))
    expect(document.body).toHaveFocus()
  })

  it('does not hand focus on once the person has left the opener, though the opener goes later', async () => {
    document.body.innerHTML = page
    openFrom(inRow(1))()
    inRow(1).blur()
    await new Promise((resolve) => setTimeout(resolve))
    el('#row-1').remove()
    await new Promise((resolve) => setTimeout(resolve))
    expect(document.body).toHaveFocus()
  })

  it('leaves the close to Radix when nothing is left to focus', () => {
    const opener = button('A')
    const close = openFrom(opener)
    opener.remove()
    expect(close().defaultPrevented).toBe(false)
  })
})
