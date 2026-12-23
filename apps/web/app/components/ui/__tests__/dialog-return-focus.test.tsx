/**
 * A `CrmDialogContent` / `AlertDialogContent` opened by state (no Radix trigger) gives focus back
 * to the control that opened it, as `DialogContent` does; a caller that prevents the close
 * auto-focus keeps control.
 */
import { useState, type ReactElement } from 'react'
import { beforeAll, describe, expect, it } from 'vitest'
import { render as rtlRender, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { CrmDialogContent, Dialog, DialogDescription, DialogTitle } from '../crm-dialog'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '../alert-dialog'

type FixtureProps = { onClose?: (event: Event) => void }

function CrmFixture({ onClose }: FixtureProps) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button onClick={() => setOpen(true)}>opener</button>
      <button>elsewhere</button>
      <Dialog open={open} onOpenChange={setOpen}>
        <CrmDialogContent {...(onClose && { onCloseAutoFocus: onClose })}>
          <DialogTitle>Title</DialogTitle>
          <DialogDescription>Text</DialogDescription>
        </CrmDialogContent>
      </Dialog>
    </>
  )
}

function AlertFixture({ onClose }: FixtureProps) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button onClick={() => setOpen(true)}>opener</button>
      <button>elsewhere</button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent {...(onClose && { onCloseAutoFocus: onClose })}>
          <AlertDialogTitle>Title</AlertDialogTitle>
          <AlertDialogDescription>Text</AlertDialogDescription>
          <AlertDialogCancel data-testid="alert-cancel">Cancel</AlertDialogCancel>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

const render = (ui: ReactElement) => rtlRender(ui, { wrapper: I18nTestProvider })

beforeAll(async () => {
  await loadCatalog('en')
})

describe.each([
  { name: 'CrmDialogContent', Fixture: CrmFixture, role: 'dialog', closeId: 'dialog-close' },
  {
    name: 'AlertDialogContent',
    Fixture: AlertFixture,
    role: 'alertdialog',
    closeId: 'alert-cancel',
  },
])('$name', ({ Fixture, role, closeId }) => {
  it.each(['Escape', 'the close button'])('returns focus to its opener on %s', async (way) => {
    const user = userEvent.setup()
    render(<Fixture />)
    await user.click(screen.getByRole('button', { name: 'opener' }))
    await screen.findByRole(role)
    // Focus went into the surface, so only the surface can bring it back.
    await waitFor(() => expect(screen.getByTestId(closeId)).toHaveFocus())

    if (way === 'Escape') await user.keyboard('{Escape}')
    else await user.click(screen.getByTestId(closeId))

    await waitFor(() => expect(screen.getByRole('button', { name: 'opener' })).toHaveFocus())
    expect(screen.queryByRole(role)).not.toBeInTheDocument()
  })

  it('leaves focus to a caller that prevents the close auto-focus', async () => {
    const user = userEvent.setup()
    render(
      <Fixture
        onClose={(event) => {
          event.preventDefault()
          screen.getByText('elsewhere').focus()
        }}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'opener' }))
    await screen.findByRole(role)
    await user.keyboard('{Escape}')

    await waitFor(() => expect(screen.getByText('elsewhere')).toHaveFocus())
  })
})
