/** Who gets the focus of a notice that goes away. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { useFocusHeir } from '../use-focus-heir'

const byName = (name: string) => () => screen.getByText(name)

function Notice({ heir }: { heir: () => HTMLElement }) {
  const box = useFocusHeir(heir)
  return (
    <div ref={box}>
      <button type="button">Повторити</button>
    </div>
  )
}
function Page({ notice = true, heir }: { notice?: boolean; heir: () => HTMLElement }) {
  return (
    <>
      <h2>Документи</h2>
      <h2>Архів</h2>
      <input aria-label="Пошук" />
      {notice ? <Notice heir={heir} /> : null}
    </>
  )
}
const TITLE = byName('Документи')
const FIELD = () => screen.getByLabelText('Пошук')
const retry = () => screen.getByRole('button', { name: 'Повторити' })
/** The hand over waits for the next task. */
const settle = () => act(() => new Promise((done) => setTimeout(done)))

function open(heir: () => HTMLElement) {
  const view = render(<Page heir={heir} />)
  return {
    show: (next: () => HTMLElement) => view.rerender(<Page heir={next} />),
    close: () => view.rerender(<Page heir={heir} notice={false} />),
  }
}

afterEach(() => vi.restoreAllMocks())

describe('useFocusHeir', () => {
  it('a title takes the focus without a jump, and does not become a stop of the Tab key', async () => {
    const { close } = open(TITLE)
    retry().focus()
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    close()
    await settle()
    expect(TITLE()).toHaveFocus()
    expect(TITLE()).toHaveAttribute('tabindex', '-1')
    expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
  })

  it('a field keeps its place in the tab order', async () => {
    const { close } = open(FIELD)
    retry().focus()
    close()
    await settle()
    expect(FIELD()).toHaveFocus()
    expect(FIELD()).not.toHaveAttribute('tabindex')
  })

  it('a notice that did not hold the focus gives nothing away', async () => {
    const { close } = open(TITLE)
    expect(document.body).toHaveFocus()
    close()
    await settle()
    expect(document.body).toHaveFocus()
  })

  it('whoever has taken the focus in between keeps it', async () => {
    const { close } = open(TITLE)
    retry().focus()
    close()
    act(() => FIELD().focus())
    await settle()
    expect(FIELD()).toHaveFocus()
    expect(TITLE()).not.toHaveAttribute('tabindex')
  })

  it('asks the page as it is at the end, not as it was at the start', async () => {
    const view = render(<Page heir={TITLE} />)
    view.rerender(<Page heir={byName('Архів')} />)
    await settle()
    retry().focus()
    view.rerender(<Page heir={TITLE} notice={false} />)
    await settle()
    expect(screen.getByText('Архів')).toHaveFocus()
  })
})
