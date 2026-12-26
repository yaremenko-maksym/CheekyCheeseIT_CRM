/** The boxes a question is made of pass the rule of `useQuietStart` on. */
import type { ReactNode } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QUIET_MS } from '@/hooks/use-quiet-start'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { AlertDialog, AlertDialogContent, AlertDialogTitle } from '../alert-dialog'
import { CrmDialogContent, Dialog, DialogTitle } from '../crm-dialog'
import { DialogContent } from '../dialog'

interface BoxProps {
  quietStart?: boolean
  onOpenAutoFocus?: () => void
  onOpenChange: () => void
  children: ReactNode
}
const alert = ({ onOpenChange, children, ...props }: BoxProps) => (
  <AlertDialog open onOpenChange={onOpenChange}>
    <AlertDialogContent aria-describedby={undefined} {...props}>
      <AlertDialogTitle>Title</AlertDialogTitle>
      {children}
    </AlertDialogContent>
  </AlertDialog>
)
const crm = ({ onOpenChange, children, ...props }: BoxProps) => (
  <Dialog open onOpenChange={onOpenChange}>
    <CrmDialogContent aria-describedby={undefined} {...props}>
      <DialogTitle>Title</DialogTitle>
      {children}
    </CrmDialogContent>
  </Dialog>
)
const plain = ({ onOpenChange, children, ...props }: BoxProps) => (
  <Dialog open onOpenChange={onOpenChange}>
    <DialogContent aria-describedby={undefined} {...props}>
      <DialogTitle>Title</DialogTitle>
      {children}
    </DialogContent>
  </Dialog>
)

const close = vi.fn()
/** `at` ms from now by the clock of the page. */
function fire(target: Element, event: Event, at: number) {
  Object.defineProperty(event, 'timeStamp', { value: performance.now() + at })
  fireEvent(target, event)
  return !event.defaultPrevented
}
const enter = () => new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
const pressBeside = (at: number) => {
  fire(document.body, new MouseEvent('pointerdown', { bubbles: true, cancelable: true }), at)
  fireEvent.click(document.body)
}

beforeEach(async () => {
  close.mockClear()
  // The box of the case before has just closed under an Enter.
  fireEvent.keyDown(document.body, { key: 'Shift' })
  await loadCatalog('uk')
})

describe.each([
  ['AlertDialogContent', alert, 'alertdialog'],
  ['CrmDialogContent', crm, 'dialog'],
  ['DialogContent', plain, 'dialog'],
] as const)('%s', (_name, Box, role) => {
  const open = async (props: Pick<BoxProps, 'quietStart' | 'onOpenAutoFocus'>) => {
    render(
      <Box onOpenChange={close} {...props}>
        <button>answer</button>
      </Box>,
      { wrapper: I18nTestProvider },
    )
    // Radix listens for a press outside from the next tick on.
    await act(() => new Promise((done) => setTimeout(done)))
    return screen.getByRole('button', { name: 'answer' })
  }

  it('as a question takes no Enter at first, and its own focus is still told', async () => {
    const focus = vi.fn()
    const answer = await open({ quietStart: true, onOpenAutoFocus: focus })
    expect(screen.getByRole(role)).toHaveClass('quiet-start')
    expect(fire(answer, enter(), 0)).toBe(false)
    expect(fire(answer, enter(), QUIET_MS)).toBe(true)
    expect(focus).toHaveBeenCalledTimes(1)
  })

  it('otherwise takes every press', async () => {
    const answer = await open({})
    expect(screen.getByRole(role)).not.toHaveClass('quiet-start')
    expect(fire(answer, enter(), 0)).toBe(true)
  })
})

it.each([
  ['CrmDialogContent', crm],
  ['DialogContent', plain],
])('%s as a question is closed by a press beside it only later', async (_name, Box) => {
  render(
    <Box onOpenChange={close} quietStart>
      text
    </Box>,
    { wrapper: I18nTestProvider },
  )
  await act(() => new Promise((done) => setTimeout(done)))
  pressBeside(0)
  expect(close).not.toHaveBeenCalled()
  pressBeside(QUIET_MS)
  expect(close).toHaveBeenCalledTimes(1)
})

it('DialogContent whose field takes the focus itself starts quiet too', () => {
  render(
    plain({
      quietStart: true,
      onOpenChange: close,
      children: <input aria-label="name" autoFocus />,
    }),
    { wrapper: I18nTestProvider },
  )
  const field = screen.getByRole('textbox')
  expect(field).toHaveFocus()
  expect(fire(field, enter(), 0)).toBe(false)
  expect(fire(field, enter(), QUIET_MS)).toBe(true)
})
