import { useState, type ReactNode } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  CrmDialogContent,
  Dialog,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/crm-dialog'
import { QUIET_MS } from '@/hooks/use-quiet-start'

const closed = vi.fn()
const pressed = vi.fn()
let now = 0

/** One event at a moment of the page's own clock; whether the page let it through. */
function send(target: Element, event: Event, at: number) {
  Object.defineProperty(event, 'timeStamp', { value: at })
  fireEvent(target, event)
  return !event.defaultPrevented
}
const enter = (target: Element, at: number) =>
  send(target, new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }), at)
const mouse = (target: Element, type: string, at: number) =>
  send(target, new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1 }), at)
const pointer = (target: Element, at: number) =>
  send(target, new PointerEvent('pointerdown', { bubbles: true, cancelable: true }), at)

beforeEach(() => {
  now = 10_000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
})
afterEach(() => {
  vi.restoreAllMocks()
  closed.mockClear()
  pressed.mockClear()
})

const alertBox = (children: ReactNode) => (
  <AlertDialog open onOpenChange={closed}>
    <AlertDialogContent quietStart>
      <AlertDialogTitle>?</AlertDialogTitle>
      <AlertDialogDescription>?</AlertDialogDescription>
      {children}
    </AlertDialogContent>
  </AlertDialog>
)
const windowBox = (children: ReactNode) => (
  <Dialog open onOpenChange={closed}>
    <CrmDialogContent quietStart>
      <DialogTitle>?</DialogTitle>
      <DialogDescription>?</DialogDescription>
      {children}
    </CrmDialogContent>
  </Dialog>
)

describe.each([
  ['a question', alertBox],
  ['a window', windowBox],
])('%s whose field takes the focus itself', (_name, box) => {
  const open = () => {
    // Radix then tells of no opening.
    const field = <input aria-label="сума" autoFocus />
    render(
      box(
        <>
          {field}
          <button onClick={pressed}>так</button>
        </>,
      ),
    )
    expect(screen.getByRole('textbox')).toHaveFocus()
    return { field: screen.getByRole('textbox'), yes: screen.getByRole('button', { name: 'так' }) }
  }

  it('hears Enter only after its first moments', () => {
    const { field } = open()
    expect(enter(field, now + QUIET_MS - 1)).toBe(false)
    expect(enter(field, now + QUIET_MS)).toBe(true)
  })

  it('a finger that came down early presses nothing, the next one does', () => {
    const { yes } = open()
    pointer(yes, now + QUIET_MS - 1)
    expect(mouse(yes, 'click', now + QUIET_MS + 200)).toBe(false)
    expect(pressed).not.toHaveBeenCalled()
    pointer(yes, now + QUIET_MS + 400)
    expect(mouse(yes, 'click', now + QUIET_MS + 450)).toBe(true)
    expect(pressed).toHaveBeenCalledTimes(1)
  })

  it('an early press beside it leaves it open and the focus in the field', async () => {
    const { field } = open()
    // Radix listens for a press outside from the next tick.
    await new Promise((done) => setTimeout(done))
    pointer(document.body, now + 1)
    expect(mouse(document.body, 'mousedown', now + 1)).toBe(false)
    expect(closed).not.toHaveBeenCalled()
    expect(field).toHaveFocus()
  })
})

it('the middle button beside a window closes it at once, but not in its first moments', async () => {
  render(windowBox(null))
  await new Promise((done) => setTimeout(done))
  const middle = (at: number) =>
    send(document.body, new PointerEvent('pointerdown', { bubbles: true, button: 1 }), at)
  middle(now + QUIET_MS - 1)
  expect(closed).not.toHaveBeenCalled()
  middle(now + QUIET_MS)
  expect(closed).toHaveBeenCalledWith(false)
})

it('a window hears a later press beside it', async () => {
  render(windowBox(null))
  await new Promise((done) => setTimeout(done))
  pointer(document.body, now + QUIET_MS)
  mouse(document.body, 'click', now + QUIET_MS)
  await vi.waitFor(() => expect(closed).toHaveBeenCalledWith(false))
})

it('closed with Escape in its first moments, it leaves the next press to the page', async () => {
  function Page() {
    const [isOpen, setOpen] = useState(true)
    return (
      <>
        <button onClick={pressed}>далі</button>
        <Dialog open={isOpen} onOpenChange={setOpen}>
          <CrmDialogContent quietStart>
            <DialogTitle>?</DialogTitle>
            <DialogDescription>?</DialogDescription>
          </CrmDialogContent>
        </Dialog>
      </>
    )
  }
  render(<Page />)
  const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  send(screen.getByRole('dialog'), key, now + 100)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  const next = screen.getByRole('button', { name: 'далі' })
  pointer(next, now + 300)
  expect(mouse(next, 'mousedown', now + 300)).toBe(true)
  expect(mouse(next, 'click', now + 300)).toBe(true)
  expect(pressed).toHaveBeenCalledTimes(1)
})
