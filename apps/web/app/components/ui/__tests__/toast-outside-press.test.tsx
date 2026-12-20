/**
 * A toast renders outside every dialog, so Radix reads a press on its close button as an outside
 * press. The shared dialog primitives must keep the dialog (and the text typed in it) open on that
 * press, and still close on any other outside press.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { CrmDialogContent } from '../crm-dialog'
import { Dialog, DialogContent, DialogTitle } from '../dialog'
import { Sheet, SheetContent, SheetTitle } from '../sheet'
import { Toaster } from '../sonner'

type OutsideHandler = (event: Event) => void
type OpenChange = (open: boolean) => void

const PRIMITIVES = [
  {
    name: 'DialogContent',
    ui: (onOpenChange: OpenChange, onInteractOutside: OutsideHandler | undefined) => (
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent onInteractOutside={onInteractOutside}>
          <DialogTitle>T</DialogTitle>
        </DialogContent>
      </Dialog>
    ),
  },
  {
    name: 'CrmDialogContent',
    ui: (onOpenChange: OpenChange, onInteractOutside: OutsideHandler | undefined) => (
      <Dialog open onOpenChange={onOpenChange}>
        <CrmDialogContent onInteractOutside={onInteractOutside}>
          <DialogTitle>T</DialogTitle>
        </CrmDialogContent>
      </Dialog>
    ),
  },
  {
    name: 'SheetContent',
    ui: (onOpenChange: OpenChange, onInteractOutside: OutsideHandler | undefined) => (
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent onInteractOutside={onInteractOutside}>
          <SheetTitle>T</SheetTitle>
        </SheetContent>
      </Sheet>
    ),
  },
]

beforeAll(() => loadCatalog('uk'), 60_000)
afterEach(() => {
  toast.dismiss()
})
// sonner unmounts a dismissed toast on a 200 ms timer; let it fire before jsdom is torn down.
afterAll(() => new Promise((resolve) => setTimeout(resolve, 300)))

const tick = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)))

// A Radix modal dismisses on the click that follows the press, one tick later.
async function press(target: Element): Promise<void> {
  fireEvent.pointerDown(target)
  fireEvent.click(target)
  await tick()
}

describe.each(PRIMITIVES)('$name and a press outside it', ({ ui }) => {
  async function setup(onInteractOutside?: OutsideHandler) {
    const onOpenChange = vi.fn()
    render(
      <>
        {ui(onOpenChange, onInteractOutside)}
        <button data-testid="elsewhere" />
        <Toaster />
      </>,
      { wrapper: I18nTestProvider },
    )
    act(() => void toast.error('refused'))
    const toastClose = await waitFor(() => {
      // eslint-disable-next-line testing-library/no-node-access -- sonner's own markup, hidden from roles by the modal
      const button = document.querySelector('[data-sonner-toast] [data-close-button]')
      if (!button) throw new Error('no toast yet')
      return button
    })
    // Radix registers its outside listener a tick after mount.
    await tick()
    return { onOpenChange, toastClose, elsewhere: screen.getByTestId('elsewhere') }
  }

  it('stays open when a toast is closed', async () => {
    const { onOpenChange, toastClose } = await setup()
    await press(toastClose)
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('closes on any other outside press', async () => {
    const { onOpenChange, elsewhere } = await setup()
    await press(elsewhere)
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false)
  })

  it("stays open on a toast press and still runs the caller's own handler", async () => {
    const caller = vi.fn()
    const { onOpenChange, toastClose } = await setup(caller)
    await press(toastClose)
    expect(caller).toHaveBeenCalledTimes(1)
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it("lets the caller's own handler refuse another outside press", async () => {
    const { onOpenChange, elsewhere } = await setup((event) => event.preventDefault())
    await press(elsewhere)
    expect(onOpenChange).not.toHaveBeenCalled()
  })
})
