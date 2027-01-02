/**
 * crm-dialog.tsx — unit tests for `CrmDialogContent`'s Close button.
 *
 * task-i18n-stage3a (Task 1), fix-round 2 (CR-M-4). `crm-dialog.tsx` has
 * 31 consumers and was DEFERRED in fix-round 1 (FR-8, re-confirmed by
 * SPEC-M-1): wrapping its Close button's `aria-label` with `useLingui()`
 * broke 23 test files / ~230 tests that don't wrap `I18nTestProvider`.
 * This round tries the alternative CR-M-4 itself proposed — `i18n._()` off
 * the MODULE-LEVEL singleton (`@/lib/i18n`), not the `useLingui()` hook —
 * which reads the locale directly without needing a provider ancestor. The
 * full web suite (196 files / 2683 tests) stayed green with this change, so
 * these are this component's own FIRST dedicated tests (mutation-gate
 * debt this round also closes — MUT-1/MUT-2, `crm-dialog.tsx` is part of
 * the diff).
 */
import { useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { loadCatalog } from '@/test/i18n'
import { CrmDialogContent, CrmDialogHeader, Dialog, DialogTitle } from '../crm-dialog'

function renderDialog() {
  return render(
    <Dialog open>
      <CrmDialogContent>
        <DialogTitle>Test dialog</DialogTitle>
      </CrmDialogContent>
    </Dialog>,
  )
}

describe('CrmDialogContent — Close button aria-label (CR-M-4)', () => {
  it('reads the uk catalog label WITHOUT an I18nProvider ancestor', async () => {
    await loadCatalog('uk')
    renderDialog()
    expect(screen.getByRole('button', { name: 'Закрити' })).toBeInTheDocument()
  })

  it('reads the en catalog label WITHOUT an I18nProvider ancestor', async () => {
    await loadCatalog('en')
    renderDialog()
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument()
  })

  it('a press leaves the focus in the field, so an error line that moves it cannot lose the click', async () => {
    await loadCatalog('uk')
    renderDialog()
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    screen.getByTestId('dialog-close').dispatchEvent(press)
    expect(press.defaultPrevented).toBe(true)
  })

  it('never falls back to the pre-migration Russian literal', async () => {
    await loadCatalog('uk')
    renderDialog()
    expect(screen.queryByRole('button', { name: 'Закрыть' })).not.toBeInTheDocument()
  })
})

describe('CrmDialogContent — placement in the v2 shell', () => {
  it('centres on the visible viewport and caps its height to it (keyboard-aware CSS vars)', async () => {
    await loadCatalog('uk')
    renderDialog()
    expect(screen.getByRole('dialog')).toHaveClass(
      'fixed',
      'top-[var(--modal-center-y)]',
      'max-h-[min(90dvh,calc(var(--modal-height)-1rem))]',
      'sm:max-w-md',
    )
  })

  it('the header leaves the corner of the X free, so a long title does not run under it', () => {
    render(<CrmDialogHeader data-testid="header" />)
    expect(screen.getByTestId('header')).toHaveClass('pr-12', 'pl-6')
  })
})

// SOL-RB-L-3: a row opens its dialog by state, so Radix has no trigger to return focus to.
describe('CrmDialogContent — focus return', () => {
  function StateDialog({ onCloseAutoFocus }: { onCloseAutoFocus?: (e: Event) => void }) {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          opener
        </button>
        <button type="button">other</button>
        <Dialog open={open} onOpenChange={setOpen}>
          <CrmDialogContent {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}>
            <DialogTitle>Test dialog</DialogTitle>
          </CrmDialogContent>
        </Dialog>
      </>
    )
  }

  async function openAndClose() {
    const user = userEvent.setup()
    screen.getByRole('button', { name: 'opener' }).focus()
    await user.keyboard('{Enter}')
    await screen.findByRole('dialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  }

  it('returns focus to the element that opened it', async () => {
    render(<StateDialog />)
    await openAndClose()
    expect(screen.getByRole('button', { name: 'opener' })).toHaveFocus()
  })

  it('leaves focus to a caller that prevents the close auto-focus', async () => {
    render(
      <StateDialog
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          screen.getByRole('button', { name: 'other' }).focus()
        }}
      />,
    )
    await openAndClose()
    expect(screen.getByRole('button', { name: 'other' })).toHaveFocus()
  })
})
