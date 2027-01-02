/** The container of the user form: what is reachable, what closes it, where the focus starts. */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { UserFormPanel, type UserFormPanelProps } from '../UserFormPanel'

const setWidth = (width: number) =>
  (
    window as unknown as { happyDOM: { setViewport(v: { width: number }): void } }
  ).happyDOM.setViewport({ width })

const onRequestClose = vi.fn()
const onPrimary = vi.fn()

function panel({ children, ...props }: Partial<UserFormPanelProps> = {}) {
  return (
    <I18nTestProvider>
      <UserFormPanel
        open
        onRequestClose={onRequestClose}
        docked
        dirty={false}
        title="Створення"
        name="Новий користувач"
        closeLabel="Скасувати"
        status={null}
        primary={{ label: 'Далі', onClick: onPrimary, testId: 'primary' }}
        {...props}
      >
        {children ?? (
          <>
            <input disabled data-testid="locked" />
            <input data-testid="name" />
          </>
        )}
      </UserFormPanel>
    </I18nTestProvider>
  )
}

beforeEach(async () => {
  vi.clearAllMocks()
  setWidth(1440)
  await loadCatalog('uk')
})

describe('UserFormPanel', () => {
  it.each([1280, 1440])('at %i the focus starts in the first field that can be typed in', (w) => {
    setWidth(w)
    render(panel())
    expect(screen.getByTestId('name')).toHaveFocus()
  })

  it('on a tablet it does not, so no keyboard opens by itself', () => {
    setWidth(768)
    render(panel())
    expect(screen.getByRole('button', { name: 'Скасувати' })).toHaveFocus()
  })

  it('with no field yet the focus is still inside', () => {
    render(panel({ children: <p>Завантаження</p> }))
    expect(screen.getByTestId('dialog-close')).toHaveFocus()
  })

  it('beside the list a press outside asks only when something would be lost', () => {
    const { rerender } = render(panel())
    expect(screen.queryByTestId('user-dialog-guard')).toBeNull()
    rerender(panel({ dirty: true }))
    fireEvent.click(screen.getByTestId('user-dialog-guard'))
    expect(onRequestClose).toHaveBeenCalledTimes(1)
  })

  it('the guard stands under the form, in whatever order they joined the page', () => {
    const { rerender } = render(panel())
    rerender(panel({ dirty: true }))
    expect(screen.getByTestId('user-dialog-guard')).toHaveClass('z-40')
    expect(screen.getByTestId('user-dialog')).toHaveClass('z-41')
  })

  it.each([
    ['closed', 1440, { open: false, dirty: true }],
    ['not docked', 1440, { docked: false, dirty: true }],
    ['no room to dock', 1280, { dirty: true }],
  ])('no guard: %s', (_, width, props) => {
    setWidth(width)
    render(panel(props))
    expect(screen.queryByTestId('user-dialog-guard')).toBeNull()
  })

  it('takes its place beside the list as soon as the window has room for it', () => {
    setWidth(1280)
    render(panel({ dirty: true }))
    expect(screen.queryByTestId('user-dialog-guard')).toBeNull()
    act(() => setWidth(1440))
    expect(screen.getByTestId('user-dialog-guard')).toBeInTheDocument()
  })

  it('stops listening to the window with the same listener', () => {
    const query = window.matchMedia('(min-width: 90rem)')
    const added = vi.spyOn(query, 'addEventListener')
    const removed = vi.spyOn(query, 'removeEventListener')
    const media = vi.spyOn(window, 'matchMedia').mockReturnValue(query)
    const { unmount } = render(panel())
    unmount()
    media.mockRestore()
    expect(added).toHaveBeenCalled()
    expect(added.mock.calls.every(([type]) => type === 'change')).toBe(true)
    expect(removed.mock.calls).toEqual(expect.arrayContaining(added.mock.calls))
  })

  it.each([
    [768, 'Скасувати'],
    [1280, 'Закрити'],
  ])('at %i the way out stays open while a request runs', (width, name) => {
    setWidth(width)
    render(
      panel({
        status: 'Зберігаємо',
        primary: { label: 'Далі', onClick: onPrimary, testId: 'primary', pending: true },
      }),
    )
    const out = screen.getByRole('button', { name })
    expect(out).not.toHaveAttribute('aria-disabled')
    fireEvent.click(out)
    expect(onRequestClose).toHaveBeenCalledOnce()
  })

  it('an action says it waits or cannot be pressed, and nothing when it can', () => {
    const { rerender } = render(panel())
    const primary = screen.getByTestId('primary')
    expect(primary).not.toHaveAttribute('aria-disabled')
    expect(primary).not.toHaveAttribute('aria-busy')
    // Dimmed only while it cannot be pressed: a pending button keeps its look.
    expect(primary).toHaveClass(
      'h-11',
      'aria-disabled:cursor-default',
      'aria-disabled:not-aria-busy:opacity-45',
    )
    const action = { label: 'Далі', onClick: onPrimary, testId: 'primary' }
    rerender(panel({ primary: { ...action, disabled: true } }))
    expect(primary).toHaveAttribute('aria-disabled', 'true')
    expect(primary).not.toHaveAttribute('aria-busy')
    rerender(panel({ primary: { ...action, pending: true } }))
    expect(primary).toHaveAttribute('aria-disabled', 'true')
    expect(primary).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(primary)
    expect(onPrimary).not.toHaveBeenCalled()
  })

  it('the key hint is on the desktop button, and gives way to a second action', () => {
    const { rerender } = render(panel())
    expect(screen.getByTestId('primary')).toHaveTextContent('ДаліCtrl ↵')
    expect(screen.getByTestId('user-dialog-cancel')).toHaveTextContent('Скасувати')
    rerender(panel({ secondary: { label: 'Чернетка', onClick: vi.fn(), testId: 'second' } }))
    expect(screen.getByTestId('primary')).toHaveTextContent(/^Далі$/)
    expect(screen.getByTestId('primary')).toHaveClass('h-auto', 'whitespace-normal')
    expect(screen.getByTestId('second')).toBeInTheDocument()
    expect(screen.queryByTestId('user-dialog-cancel')).toBeNull()
  })

  it.each([375, 768])('at %i a second action stands under the first', (width) => {
    setWidth(width)
    const { rerender } = render(panel())
    expect(screen.queryByTestId('second')).toBeNull()
    rerender(panel({ secondary: { label: 'Чернетка', onClick: vi.fn(), testId: 'second' } }))
    expect(screen.getByTestId('second')).toBeInTheDocument()
  })

  it.each([
    [1440, 'dialog-close', ['pointer-coarse:h-11', 'pointer-coarse:w-11']],
    [768, 'user-dialog-cancel', ['h-11']],
  ])('at %i %s is a finger target with a focus ring', (width, way, target) => {
    setWidth(width)
    render(panel())
    expect(screen.getByTestId(way)).toHaveClass(...target, 'focus-visible:ring-2')
    // The panel itself takes the focus from code only.
    expect(screen.getByTestId('user-dialog')).toHaveClass('outline-none')
  })

  it('a way out that is not answered now cannot be pressed (H-5)', () => {
    const { rerender } = render(panel({ closeDisabled: true }))
    expect(screen.getByTestId('user-dialog-cancel')).toHaveAttribute('aria-disabled', 'true')
    rerender(panel())
    expect(screen.getByTestId('user-dialog-cancel')).not.toHaveAttribute('aria-disabled')
  })

  it.each([
    [375, 'Скасувати'],
    [768, 'Скасувати'],
    [1280, 'Закрити'],
    [1440, 'Закрити'],
  ])('at %i its close button says so and does nothing', (width, name) => {
    setWidth(width)
    const { rerender } = render(panel({ closeDisabled: true }))
    const close = screen.getByRole('button', { name })
    expect(close).toHaveAttribute('aria-disabled', 'true')
    expect(close).toHaveClass(/opacity-45/)
    fireEvent.click(close)
    expect(onRequestClose).not.toHaveBeenCalled()
    rerender(panel())
    expect(close).not.toHaveAttribute('aria-disabled')
    fireEvent.click(close)
    expect(onRequestClose).toHaveBeenCalledOnce()
  })

  it.each([768, 1440])('at %i Escape is not answered either', (width) => {
    setWidth(width)
    const { rerender } = render(panel({ closeDisabled: true }))
    fireEvent.keyDown(screen.getByTestId('name'), { key: 'Escape' })
    expect(onRequestClose).not.toHaveBeenCalled()
    rerender(panel())
    fireEvent.keyDown(screen.getByTestId('name'), { key: 'Escape' })
    expect(onRequestClose).toHaveBeenCalledOnce()
  })

  it('a phone has the sheet, not the side panel', () => {
    setWidth(375)
    render(panel())
    expect(screen.queryByTestId('user-dialog-cancel')).toBeNull()
    expect(screen.getByRole('button', { name: 'Скасувати' })).toHaveClass(
      'h-11',
      'focus-visible:ring-2',
    )
  })

  it.each([
    [768, 1],
    [1440, 0],
  ])('at %i a press outside asks to close %i times', async (width, times) => {
    setWidth(width)
    render(panel())
    // Radix starts to listen after the press that opened it is over.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
    fireEvent.pointerDown(document.body)
    fireEvent.click(document.body)
    expect(onRequestClose).toHaveBeenCalledTimes(times)
  })
})
