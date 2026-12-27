/**
 * sheet.tsx — the shared Radix side-sheet shell: its default close control, the side variants and
 * the reduced-motion opt-out (PR #1401, fix round 1).
 */
import { useState } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '../sheet'

type Side = 'top' | 'bottom' | 'left' | 'right'

function renderSheet(side?: Side) {
  render(
    <Sheet open>
      <SheetContent side={side}>
        <SheetTitle>T</SheetTitle>
      </SheetContent>
    </Sheet>,
    { wrapper: I18nTestProvider },
  )
  return screen.getByRole('dialog')
}

beforeAll(() => loadCatalog('uk'), 60_000)

describe('SheetContent', () => {
  it('shows the named close control by default', () => {
    renderSheet()
    expect(screen.getByRole('button', { name: 'Закрити' })).toBeInTheDocument()
  })

  it('a press on Close leaves the focus in the field, so an error line that moves it cannot lose the click', () => {
    renderSheet()
    expect(fireEvent.mouseDown(screen.getByTestId('dialog-close'))).toBe(false)
  })

  // The 44 px control sits 2 px from the screen edge, so an outer ring would be cut off there.
  it.each([undefined, 'right', 'left', 'top', 'bottom'] as const)(
    'keeps the close control focus ring inside the button (side %s)',
    (side) => {
      renderSheet(side)
      expect(screen.getByRole('button', { name: 'Закрити' })).toHaveClass(
        'right-0.5',
        'top-0.5',
        'h-11',
        'w-11',
        'focus:ring-inset',
      )
    },
  )

  it.each([
    { side: undefined, edge: 'right-0' },
    { side: 'right', edge: 'right-0' },
    { side: 'left', edge: 'left-0' },
    { side: 'top', edge: 'top-[var(--safe-top)]' },
    { side: 'bottom', edge: 'bottom-[var(--modal-bottom)]' },
  ] as const)('anchors to the $edge edge (side $side)', ({ side, edge }) => {
    expect(renderSheet(side)).toHaveClass(edge)
  })

  // The enter/exit animations sit on `data-[state=…]` (specificity 0,2,0), so the opt-out must too: a
  // bare `motion-reduce:animate-none` (0,1,0) loses. Computed style is checked in the built CSS, not here.
  it('opts the panel and its overlay out of motion when the user asks for less', () => {
    const panel = renderSheet()
    expect(panel).toHaveClass(
      'motion-reduce:data-[state=open]:animate-none',
      'motion-reduce:data-[state=closed]:animate-none',
      'motion-reduce:transition-none',
    )
    // eslint-disable-next-line testing-library/no-node-access -- the overlay has no role; it is the panel's sibling in the same portal
    const overlay = panel.previousElementSibling
    expect(overlay).toHaveAttribute('data-state', 'open')
    expect(overlay).toHaveClass(
      'motion-reduce:data-[state=open]:animate-none',
      'motion-reduce:data-[state=closed]:animate-none',
    )
  })
})

// PR #1608 round 3 (CR-R3-M-1): a sheet opened by state (a table row's name button, no SheetTrigger)
// dropped focus to <body> on close. It returns focus to its opener, as DialogContent does.
describe('SheetContent focus return', () => {
  type Handlers = { onOpenAutoFocus?: (e: Event) => void; onCloseAutoFocus?: (e: Event) => void }
  function StateSheet(handlers: Handlers) {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          opener
        </button>
        <button type="button">other</button>
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent {...handlers}>
            <SheetTitle>State sheet</SheetTitle>
            <SheetDescription>body</SheetDescription>
          </SheetContent>
        </Sheet>
      </>
    )
  }

  async function openFromOpener(handlers: Handlers = {}) {
    const user = userEvent.setup()
    render(<StateSheet {...handlers} />, { wrapper: I18nTestProvider })
    const opener = screen.getByRole('button', { name: 'opener' })
    opener.focus()
    await user.keyboard('{Enter}')
    await screen.findByRole('dialog')
    return { user, opener }
  }

  it('returns focus to the opener on Esc', async () => {
    const { user, opener } = await openFromOpener()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(opener).toHaveFocus()
  })

  it('returns focus to the opener on the close control', async () => {
    const { user, opener } = await openFromOpener()
    await user.click(screen.getByRole('button', { name: 'Закрити' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(opener).toHaveFocus()
  })

  it("runs the caller's open handler and leaves focus alone when its close handler prevents it", async () => {
    const onOpenAutoFocus = vi.fn()
    const { user, opener } = await openFromOpener({
      onOpenAutoFocus,
      onCloseAutoFocus: (e) => {
        e.preventDefault()
        screen.getByRole('button', { name: 'other' }).focus()
      },
    })
    expect(onOpenAutoFocus).toHaveBeenCalledTimes(1)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(opener).not.toHaveFocus()
    expect(screen.getByRole('button', { name: 'other' })).toHaveFocus()
  })
})
