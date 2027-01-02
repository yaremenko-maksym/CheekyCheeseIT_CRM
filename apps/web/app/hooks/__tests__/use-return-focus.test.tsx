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

  /** The container of one open surface, and the events Radix dispatches on it. */
  function surface(role = 'dialog', onClose?: (event: Event) => void) {
    const el = document.createElement('div')
    el.setAttribute('role', role)
    el.dataset.state = 'open'
    const inner = button('in')
    el.appendChild(inner)
    const { result } = renderHook(() => useReturnFocus(undefined, onClose))
    el.toggleAttribute('data-returns-focus', 'data-returns-focus' in result.current)
    el.addEventListener('open', (e) => result.current.onOpenAutoFocus(e))
    el.addEventListener('close', (e) => result.current.onCloseAutoFocus(e))
    const fire = (type: string) => {
      const event = new Event(type, { cancelable: true })
      el.dispatchEvent(event)
      return event
    }
    return {
      el,
      inner,
      open: () => {
        document.body.appendChild(el)
        fire('open')
        inner.focus()
      },
      close: () => {
        el.remove()
        return fire('close')
      },
    }
  }

  it('a surface opened from one that closed under it returns focus to the first opener', () => {
    const row = button('row')
    const [detail, sheet] = [surface(), surface()]
    row.focus()
    detail.open()
    sheet.open()
    expect(detail.close().defaultPrevented).toBe(true)
    // The open sheet keeps the focus.
    expect(sheet.inner).toHaveFocus()
    sheet.close()
    expect(row).toHaveFocus()
  })

  it('an opener that is still there wins over the one handed over', () => {
    const [row, other] = [button('row'), button('other')]
    const [detail, sheet] = [surface(), surface()]
    row.focus()
    detail.open()
    other.focus()
    sheet.open()
    detail.close()
    sheet.close()
    expect(other).toHaveFocus()
  })

  it('an alert dialog takes the opener over too', () => {
    const row = button('row')
    const [detail, alert] = [surface(), surface('alertdialog')]
    row.focus()
    detail.open()
    alert.open()
    detail.close()
    expect(alert.inner).toHaveFocus()
    alert.close()
    expect(row).toHaveFocus()
  })

  it('a calendar open in the dialog above never gets the opener: the dialog does', () => {
    const row = button('row')
    const [detail, sheet] = [surface(), surface()]
    row.focus()
    detail.open()
    sheet.open()
    // Radix Popover content: a portalled role="dialog" that returns no focus of its own.
    const calendar = document.createElement('div')
    calendar.setAttribute('role', 'dialog')
    calendar.dataset.state = 'open'
    const day = button('day')
    calendar.appendChild(day)
    document.body.appendChild(calendar)
    day.focus()
    detail.close()
    expect(day).toHaveFocus()
    calendar.remove()
    sheet.close()
    expect(row).toHaveFocus()
  })

  it('a surface that is closing itself is not the one above', () => {
    const row = button('row')
    const [detail, leaving] = [surface(), surface()]
    row.focus()
    detail.open()
    leaving.open()
    leaving.el.dataset.state = 'closed'
    detail.close()
    expect(row).toHaveFocus()
  })

  it('a caller that prevents the close keeps control: no handoff, no focus move', () => {
    const [row, own] = [button('row'), button('own')]
    const detail = surface('dialog', (event) => event.preventDefault())
    const sheet = surface()
    row.focus()
    detail.open()
    sheet.open()
    detail.close()
    expect(sheet.inner).toHaveFocus()
    own.focus()
    const closed = sheet.close()
    expect(closed.defaultPrevented).toBe(false)
    expect(own).toHaveFocus()
  })

  it('the page moved the focus on before the close ended: it stays there', () => {
    const [cancel, nextRow] = [button('cancel'), button('next row')]
    const alert = surface('alertdialog')
    cancel.focus()
    alert.open()
    alert.el.remove()
    nextRow.focus()
    alert.close()
    expect(nextRow).toHaveFocus()
  })

  it('a surface opened inside another returns focus into it', () => {
    const row = button('row')
    const [outer, inner] = [surface(), surface()]
    row.focus()
    outer.open()
    inner.open()
    inner.close()
    expect(outer.inner).toHaveFocus()
    outer.close()
    expect(row).toHaveFocus()
  })

  it('a panel that stood beside the page before does not take the opener of a dialog over', () => {
    const row = button('row')
    const [docked, dialog] = [surface(), surface()]
    docked.open()
    row.focus()
    dialog.open()
    dialog.close()
    expect(row).toHaveFocus()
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

  it('goes to the button that a menu with a name of its own says opened it', () => {
    const trigger = button('menu')
    trigger.id = 'opened-it'
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    menu.setAttribute('aria-labelledby', 'a-title')
    menu.dataset.openedBy = 'opened-it'
    const item = button('item')
    menu.appendChild(item)
    document.body.appendChild(menu)
    const { result } = renderHook(() => useReturnFocus(undefined, undefined))
    item.focus()
    result.current.onOpenAutoFocus(new Event('focus', { cancelable: true }))
    menu.remove()
    result.current.onCloseAutoFocus(new Event('focus', { cancelable: true }))
    expect(trigger).toHaveFocus()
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
