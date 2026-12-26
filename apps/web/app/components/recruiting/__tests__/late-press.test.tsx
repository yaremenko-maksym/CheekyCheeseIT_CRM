/** A press that comes with the one that asked the question answers nothing. */
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { ConfirmCard } from '../ConfirmCard'
import { useLatePress } from '../use-late-press'

vi.unmock('@/components/recruiting/use-late-press')

const onAct = vi.fn()
const onBack = vi.fn()
const question = (open: boolean) => (
  <ConfirmCard
    open={open}
    title="Видалити?"
    description="Назавжди."
    act="Видалити"
    testId="q"
    onAct={onAct}
    onBack={onBack}
  />
)
const show = (open = true) => render(question(open), { wrapper: I18nTestProvider })
const act$ = () => screen.getByTestId('q-act')
const back$ = () => screen.getByTestId('q-back')
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))
const press = (button: HTMLElement) => {
  fireEvent.pointerDown(button)
  fireEvent.click(button)
}

beforeEach(async () => {
  onAct.mockReset()
  onBack.mockReset()
  await loadCatalog('uk')
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('useLatePress', () => {
  it.each([0, 100, 250, 499])('a press %i ms after the opening does nothing', (ms) => {
    show()
    wait(ms)
    press(act$())
    press(back$())
    expect(onAct).not.toHaveBeenCalled()
    expect(onBack).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })

  it('from half a second on every press counts, and the question says so', () => {
    show()
    expect(screen.getByTestId('q')).not.toHaveAttribute('data-ready')
    wait(500)
    expect(screen.getByTestId('q')).toHaveAttribute('data-ready')
    press(act$())
    expect(onAct).toHaveBeenCalledTimes(1)
    press(back$())
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('a press that begins early and ends late does nothing; the next one counts', () => {
    show()
    wait(400)
    fireEvent.pointerDown(act$())
    wait(200)
    fireEvent.click(act$())
    expect(onAct).not.toHaveBeenCalled()
    press(act$())
    expect(onAct).toHaveBeenCalledTimes(1)
  })

  it('a click with no press before it, as a screen reader sends, counts after an early press', () => {
    show()
    press(act$())
    wait(500)
    fireEvent.click(act$())
    expect(onAct).toHaveBeenCalledTimes(1)
  })

  it.each(['Enter', ' '])(
    'the key %j held down since before the question answers nothing',
    (key) => {
      show()
      wait(500)
      // fireEvent answers false for a prevented event: then the browser sends no click
      expect(fireEvent.keyDown(back$(), { key, repeat: true })).toBe(false)
      expect(fireEvent.keyDown(back$(), { key })).toBe(true)
    },
  )

  it('a held Enter writes on in a field of the question', () => {
    render(
      <ConfirmCard open title="?" description="." act="Go" testId="q" onAct={onAct} onBack={onBack}>
        <textarea data-testid="field" />
      </ConfirmCard>,
      { wrapper: I18nTestProvider },
    )
    expect(fireEvent.keyDown(screen.getByTestId('field'), { key: 'Enter', repeat: true })).toBe(
      true,
    )
  })

  it('other held keys keep their work, and do not make a press an early one', () => {
    show()
    fireEvent.pointerDown(act$())
    wait(500)
    expect(fireEvent.keyDown(back$(), { key: 'ArrowDown', repeat: true })).toBe(true)
    fireEvent.click(act$())
    expect(onAct).not.toHaveBeenCalled()
  })

  it('a key pressed early answers nothing when its click comes late', () => {
    show()
    fireEvent.keyDown(act$(), { key: ' ' })
    wait(500)
    fireEvent.click(act$())
    expect(onAct).not.toHaveBeenCalled()
  })

  it.each(['pointerup', 'pointercancel', 'keyup'])(
    'an early press that ended without a click (%s) takes no later press with it',
    (end) => {
      show()
      fireEvent.pointerDown(act$())
      fireEvent(document.body, new Event(end, { bubbles: true }))
      wait(500)
      fireEvent.click(act$())
      expect(onAct).toHaveBeenCalledTimes(1)
    },
  )

  it('a key that presses nothing is no press', () => {
    show()
    fireEvent.keyDown(back$(), { key: 'Tab' })
    fireEvent.keyDown(back$(), { key: 'ArrowDown' })
    wait(500)
    fireEvent.click(act$())
    expect(onAct).toHaveBeenCalledTimes(1)
  })

  it('the click that comes a moment after the release still belongs to the early press', () => {
    show()
    fireEvent.pointerDown(act$())
    wait(500)
    fireEvent.pointerUp(act$())
    wait(99)
    fireEvent.click(act$())
    expect(onAct).not.toHaveBeenCalled()
  })

  it('the release of the first tap does not clear the second one', () => {
    show()
    wait(400)
    fireEvent.pointerDown(act$())
    fireEvent.pointerUp(act$())
    wait(50)
    fireEvent.pointerDown(act$())
    wait(200)
    fireEvent.click(act$())
    expect(onAct).not.toHaveBeenCalled()
  })

  it('Escape is the way back at once', () => {
    show()
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('an early press that a busy page hears only later is still early', () => {
    show()
    const at = performance.now() + 499
    wait(700)
    const late = (type: string) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'timeStamp', { value: at })
      return fireEvent(act$(), event)
    }
    late('pointerdown')
    expect(late('mousedown')).toBe(false)
    late('pointerup')
    expect(late('click')).toBe(false)
    expect(onAct).not.toHaveBeenCalled()
    press(act$())
    expect(onAct).toHaveBeenCalledTimes(1)
  })

  it('a press that begins early beside the question leaves the focus in it', () => {
    show()
    expect(fireEvent.mouseDown(document.body)).toBe(false)
    fireEvent.pointerDown(document.body)
    wait(500)
    expect(fireEvent.mouseDown(document.body)).toBe(false)
    expect(back$()).toHaveFocus()
  })

  it('waits again after every opening', () => {
    const { rerender } = show()
    wait(500)
    rerender(question(false))
    wait(1000)
    rerender(question(true))
    expect(screen.getByTestId('q')).not.toHaveAttribute('data-ready')
    press(act$())
    expect(onAct).not.toHaveBeenCalled()
    wait(500)
    press(act$())
    expect(onAct).toHaveBeenCalledTimes(1)
  })

  it('an opening that was cut short does not shorten the next one', () => {
    const { rerender } = show()
    wait(400)
    rerender(question(false))
    rerender(question(true))
    wait(200)
    expect(screen.getByTestId('q')).not.toHaveAttribute('data-ready')
    press(act$())
    expect(onAct).not.toHaveBeenCalled()
  })

  it('a click alone, as a screen reader sends, counts from half a second on', () => {
    show()
    wait(500)
    fireEvent.click(act$())
    expect(onAct).toHaveBeenCalledTimes(1)
  })

  it('a click alone is early too, and reaches nothing behind the button', () => {
    show()
    wait(200)
    // `false`: the browser does not send the form of such a button either
    expect(fireEvent.click(act$())).toBe(false)
    expect(onAct).not.toHaveBeenCalled()
  })

  it('is never ready while the question is shut', () => {
    const { result } = renderHook(() => useLatePress(false))
    wait(1000)
    expect(result.current['data-ready']).toBeUndefined()
  })

  it('a question that is shut does not count the time', () => {
    const { rerender } = show(false)
    wait(1000)
    rerender(question(true))
    press(act$())
    expect(onAct).not.toHaveBeenCalled()
  })

  it('the first focus is on the answer that changes nothing, and an early press leaves it there', () => {
    show()
    expect(back$()).toHaveFocus()
    // fireEvent answers false for a prevented event: then the browser moves no focus
    expect(fireEvent.mouseDown(act$())).toBe(false)
    wait(500)
    expect(fireEvent.mouseDown(act$())).toBe(true)
  })
})
