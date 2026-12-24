/**
 * MoveSnackbar: the undo snackbar of an interview stage move. Sonner cannot pause its own timer while
 * focus is inside a toast, so this component owns the 6 s window (sonner gets `duration: Infinity`):
 * these tests pin the window, its pauses and the dismissal through `toast.dismiss`.
 */
import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'

const { dismissMock } = vi.hoisted(() => ({ dismissMock: vi.fn() }))
vi.mock('sonner', () => ({ toast: { dismiss: dismissMock } }))

import { MoveSnackbar, MOVE_SNACKBAR_MS } from '../MoveSnackbar'

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  dismissMock.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('MoveSnackbar', () => {
  it('is a status region with the message and a real undo button', () => {
    // catches: a snackbar screen readers do not announce, or an action that is not a button
    render(
      <MoveSnackbar toastId="t1" message="Перенесено" actionLabel="Скасувати" onAction={vi.fn()} />,
    )

    expect(screen.getByRole('status')).toHaveTextContent('Перенесено')
    expect(screen.getByRole('button', { name: 'Скасувати' })).toBeInTheDocument()
  })

  it('runs the action and dismisses itself on click', () => {
    // catches: an undo that fires but leaves the snackbar (and a second undo) on screen
    const onAction = vi.fn()
    render(
      <MoveSnackbar
        toastId="t1"
        message="Перенесено"
        actionLabel="Скасувати"
        onAction={onAction}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))

    expect(onAction).toHaveBeenCalledTimes(1)
    expect(dismissMock).toHaveBeenCalledWith('t1')
  })

  it('renders no button without an action', () => {
    // catches: an empty undo button on a hire, where no undo exists
    render(<MoveSnackbar toastId="t1" message="Перенесено" />)

    expect(screen.queryByRole('button')).toBeNull()
  })

  it('dismisses itself after 6 s', () => {
    // catches: a snackbar that never times out, or times out early
    render(<MoveSnackbar toastId="t1" message="Перенесено" />)

    advance(MOVE_SNACKBAR_MS - 1)
    expect(dismissMock).not.toHaveBeenCalled()
    advance(1)
    expect(dismissMock).toHaveBeenCalledWith('t1')
    expect(MOVE_SNACKBAR_MS).toBe(6000)
  })

  it('does not time out while focus is inside, and restarts the full window on blur', () => {
    // catches: a keyboard user losing the undo while tabbing to it (WCAG 2.2.1)
    render(
      <MoveSnackbar toastId="t1" message="Перенесено" actionLabel="Скасувати" onAction={vi.fn()} />,
    )
    const button = screen.getByRole('button', { name: 'Скасувати' })

    advance(5000)
    fireEvent.focus(button)
    advance(MOVE_SNACKBAR_MS * 2)
    expect(dismissMock).not.toHaveBeenCalled()

    fireEvent.blur(button)
    advance(MOVE_SNACKBAR_MS - 1)
    expect(dismissMock).not.toHaveBeenCalled()
    advance(1)
    expect(dismissMock).toHaveBeenCalledWith('t1')
  })

  it('does not time out while hovered', () => {
    // catches: a pointer user losing the undo while reaching for it
    render(<MoveSnackbar toastId="t1" message="Перенесено" />)
    const region = screen.getByRole('status')

    fireEvent.mouseEnter(region)
    advance(MOVE_SNACKBAR_MS * 2)
    expect(dismissMock).not.toHaveBeenCalled()

    fireEvent.mouseLeave(region)
    advance(MOVE_SNACKBAR_MS)
    expect(dismissMock).toHaveBeenCalledWith('t1')
  })

  it('draws the time left over the full window, and no line while paused', () => {
    // catches: a line that runs out while the undo is still there, or lasts longer than the undo
    render(<MoveSnackbar toastId="t1" message="Перенесено" />)
    const region = screen.getByRole('status')
    expect(screen.getByTestId('move-snackbar-time')).toHaveStyle({ animationDuration: '6000ms' })

    fireEvent.mouseEnter(region)
    expect(screen.queryByTestId('move-snackbar-time')).toBeNull()

    fireEvent.mouseLeave(region)
    expect(screen.getByTestId('move-snackbar-time')).toBeInTheDocument()
  })

  it('does not time out while the page is hidden', () => {
    // catches: the undo window running out in a background tab
    render(<MoveSnackbar toastId="t1" message="Перенесено" />)
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)

    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    advance(MOVE_SNACKBAR_MS * 2)
    expect(dismissMock).not.toHaveBeenCalled()

    hidden.mockReturnValue(false)
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    advance(MOVE_SNACKBAR_MS)
    expect(dismissMock).toHaveBeenCalledWith('t1')
    hidden.mockRestore()
  })

  it('does not start the window when the page is already hidden at mount', () => {
    // catches: a move confirmed in a background tab spending its undo window before the user returns
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    render(<MoveSnackbar toastId="t1" message="Перенесено" />)

    advance(MOVE_SNACKBAR_MS * 2)
    expect(dismissMock).not.toHaveBeenCalled()

    hidden.mockReturnValue(false)
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    advance(MOVE_SNACKBAR_MS)
    expect(dismissMock).toHaveBeenCalledWith('t1')
    hidden.mockRestore()
  })

  it('stops listening for page visibility once it is gone', () => {
    // catches: every dismissed snackbar leaving a visibilitychange listener on the document
    const add = vi.spyOn(document, 'addEventListener')
    const remove = vi.spyOn(document, 'removeEventListener')
    const { unmount } = render(<MoveSnackbar toastId="t1" message="Перенесено" />)
    const added = add.mock.calls.find(([type]) => type === 'visibilitychange')

    unmount()

    expect(added).toBeDefined()
    expect(remove).toHaveBeenCalledWith('visibilitychange', added![1])
    add.mockRestore()
    remove.mockRestore()
  })

  it('stays paused while focus moves between its own elements', () => {
    // catches: the window restarting (and running out) when focus only moves inside the snackbar
    render(
      <MoveSnackbar toastId="t1" message="Перенесено" actionLabel="Скасувати" onAction={vi.fn()} />,
    )
    const button = screen.getByRole('button', { name: 'Скасувати' })

    fireEvent.focus(button)
    fireEvent.blur(button, { relatedTarget: screen.getByText('Перенесено') })
    advance(MOVE_SNACKBAR_MS * 2)

    expect(dismissMock).not.toHaveBeenCalled()
  })

  it('renders no button for a label without an action', () => {
    // catches: an undo button that does nothing when the caller passes no handler
    render(<MoveSnackbar toastId="t1" message="Перенесено" actionLabel="Скасувати" />)

    expect(screen.queryByRole('button')).toBeNull()
  })

  describe('when a dialog opens', () => {
    /** Adds a dialog wrapped the way the app's sheets mount theirs: inside a portal element. */
    async function openDialog(role: string, parent: Element = document.body) {
      const portal = document.createElement('div')
      portal.innerHTML = `<div role="${role}"></div>`
      await act(async () => {
        parent.append(portal)
      })
      onTestFinished(() => portal.remove())
      return portal
    }

    it.each(['dialog', 'alertdialog'])('ends early for a new %s', async (role) => {
      // catches: the undo lying over the dialog's own «Скасувати» on a phone
      const { rerender } = render(<MoveSnackbar toastId="t1" message="Перенесено" />)
      rerender(<MoveSnackbar toastId="t2" message="Перенесено" />)
      expect(dismissMock).not.toHaveBeenCalled()

      await openDialog(role)

      expect(dismissMock).toHaveBeenCalledWith('t2')
    })

    it('stays over the dialog it was shown over, and ends for the next one', async () => {
      // catches: a move from the card detail losing its undo at once, or covering the delete confirm
      const detail = await openDialog('dialog')
      render(<MoveSnackbar toastId="t1" message="Перенесено" />)

      await act(async () => {
        detail.append(document.createElement('p'))
      })
      expect(dismissMock).not.toHaveBeenCalled()

      await openDialog('alertdialog', detail)
      expect(dismissMock).toHaveBeenCalledWith('t1')
    })

    it('ends when the open detail switches to its edit form', async () => {
      const detail = await openDialog('dialog')
      render(<MoveSnackbar toastId="t1" message="Перенесено" />)
      expect(dismissMock).not.toHaveBeenCalled()

      await act(async () => {
        const form = document.createElement('div')
        form.dataset.dismissMoveSnackbar = ''
        detail.append(form)
      })

      expect(dismissMock).toHaveBeenCalledWith('t1')
    })

    it('ends for the notifications menu but not an ordinary menu', async () => {
      render(<MoveSnackbar toastId="t1" message="Перенесено" />)
      await openDialog('menu')
      expect(dismissMock).not.toHaveBeenCalled()

      const panel = document.createElement('div')
      panel.setAttribute('role', 'menu')
      panel.dataset.dismissMoveSnackbar = ''
      onTestFinished(() => panel.remove())
      await act(async () => {
        document.body.append(panel)
      })

      expect(dismissMock).toHaveBeenCalledWith('t1')
    })

    it('stops watching once it is gone', async () => {
      // catches: a closed snackbar dismissing its id again on every later dialog
      const { unmount } = render(<MoveSnackbar toastId="t1" message="Перенесено" />)
      unmount()

      await openDialog('dialog')

      expect(dismissMock).not.toHaveBeenCalled()
    })
  })
})
