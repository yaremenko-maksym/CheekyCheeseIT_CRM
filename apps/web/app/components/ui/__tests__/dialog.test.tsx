/**
 * dialog.tsx — unit tests for `DialogContent`'s Close button and its own
 * positioning/animation className.
 *
 * task-i18n-stage3a (Task 1), fix-round 2 (MUT-1/MUT-2). ZERO tests existed
 * for this file before this round.
 */
import { useState } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '../dialog'

function renderDialog() {
  return render(
    <Dialog open>
      <DialogContent>
        <DialogTitle>Test dialog</DialogTitle>
      </DialogContent>
    </Dialog>,
    { wrapper: I18nTestProvider },
  )
}

describe('DialogContent', () => {
  it('Close button names itself in aria-label (uk catalog)', async () => {
    await loadCatalog('uk')
    renderDialog()
    expect(screen.getByRole('button', { name: 'Закрити' })).toBeInTheDocument()
  })

  it('a press on Close leaves the focus in the field, so an error line that moves it cannot lose the click', async () => {
    await loadCatalog('uk')
    renderDialog()
    expect(fireEvent.mouseDown(screen.getByTestId('dialog-close'))).toBe(false)
  })

  // The 44 px control sits 2 px from the panel edge, so an outer ring could be cut off there.
  it('keeps the close control focus ring inside the button', async () => {
    await loadCatalog('uk')
    renderDialog()
    expect(screen.getByRole('button', { name: 'Закрити' })).toHaveClass(
      'right-0.5',
      'top-0.5',
      'h-11',
      'w-11',
      'focus:ring-inset',
    )
  })

  it('is positioned as a fixed, centered, rounded panel', async () => {
    await loadCatalog('uk')
    renderDialog()
    expect(screen.getByRole('dialog')).toHaveClass(
      'fixed',
      'left-[50%]',
      'top-[var(--modal-center-y)]',
      'sm:rounded-xl',
    )
  })

  // The enter/exit animations sit on `data-[state=…]` (specificity 0,2,0), so the opt-out must too: a
  // bare `motion-reduce:animate-none` (0,1,0) loses. Computed style is checked in the built CSS, not here.
  it('opts the panel and its overlay out of motion when the user asks for less', async () => {
    await loadCatalog('uk')
    renderDialog()
    const panel = screen.getByRole('dialog')
    expect(panel).toHaveClass(
      'motion-reduce:data-[state=open]:animate-none',
      'motion-reduce:data-[state=closed]:animate-none',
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

// shell-v2 §6 «Return focus»: a dialog opened by state (no DialogTrigger: the rail «Ще», the
// command palette on ⌘K) returns focus to the element that was focused when it opened. Radix
// alone refocuses only its own trigger ref, which is empty there, so focus fell to <body>.
describe('DialogContent focus return', () => {
  function StateDialog({ onCloseAutoFocus }: { onCloseAutoFocus?: (e: Event) => void }) {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          opener
        </button>
        <button type="button">other</button>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}>
            <DialogTitle>State dialog</DialogTitle>
            <DialogDescription>body</DialogDescription>
          </DialogContent>
        </Dialog>
      </>
    )
  }

  async function openFromOpener(props: { onCloseAutoFocus?: (e: Event) => void } = {}) {
    await loadCatalog('uk')
    const user = userEvent.setup()
    render(<StateDialog {...props} />, { wrapper: I18nTestProvider })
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

  it('leaves focus alone when the caller prevents the close auto-focus', async () => {
    const { user, opener } = await openFromOpener({
      onCloseAutoFocus: (e) => {
        e.preventDefault()
        screen.getByRole('button', { name: 'other' }).focus()
      },
    })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(opener).not.toHaveFocus()
    expect(screen.getByRole('button', { name: 'other' })).toHaveFocus()
  })

  // A dialog that also has a DialogTrigger, opened from code: Radix's own trigger refocus must stay.
  let setTriggerDialogOpen: (open: boolean) => void = () => {}
  function TriggerDialog({ vanishingOpener = false }: { vanishingOpener?: boolean }) {
    const [open, setOpen] = useState(false)
    setTriggerDialogOpen = setOpen
    return (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger>trigger</DialogTrigger>
        {vanishingOpener && !open ? <button type="button">vanishing</button> : null}
        <DialogContent>
          <DialogTitle>Trigger dialog</DialogTitle>
          <DialogDescription>body</DialogDescription>
        </DialogContent>
      </Dialog>
    )
  }

  async function closeWithEsc() {
    await screen.findByRole('dialog')
    await userEvent.setup().keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  }

  it('leaves a dialog opened with nothing focused to Radix, which refocuses its trigger', async () => {
    await loadCatalog('uk')
    render(<TriggerDialog />, { wrapper: I18nTestProvider })
    expect(document.body).toHaveFocus()
    act(() => setTriggerDialogOpen(true))
    await closeWithEsc()
    expect(screen.getByRole('button', { name: 'trigger' })).toHaveFocus()
  })

  it('leaves it to Radix when the opener left the document while the dialog was open', async () => {
    await loadCatalog('uk')
    render(<TriggerDialog vanishingOpener />, { wrapper: I18nTestProvider })
    act(() => screen.getByRole('button', { name: 'vanishing' }).focus())
    act(() => setTriggerDialogOpen(true))
    expect(screen.queryByText('vanishing')).toBeNull()
    await closeWithEsc()
    expect(screen.getByRole('button', { name: 'trigger' })).toHaveFocus()
  })
})
