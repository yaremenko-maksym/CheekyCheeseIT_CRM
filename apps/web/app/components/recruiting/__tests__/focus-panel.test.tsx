import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { focusPanel } from '../focus-panel'

const Panel = ({ state, form }: { state: 'open' | 'closed'; form?: boolean }) => (
  <div role="dialog" data-state={state}>
    <h2 data-panel-title tabIndex={-1} data-testid={`title-${state}`}>
      Панель
    </h2>
    {form ? (
      <form>
        <input data-testid={`field-${state}`} />
      </form>
    ) : null}
  </div>
)

describe('focusPanel', () => {
  it('goes past a panel that is still on its way out', () => {
    render(
      <>
        <Panel state="closed" form />
        <Panel state="open" />
      </>,
    )
    focusPanel()
    expect(screen.getByTestId('title-open')).toHaveFocus()
  })

  it('goes to the panel that opened last while the one before it still stands', () => {
    render(
      <>
        <Panel state="open" form />
        <div data-testid="last">
          <Panel state="open" />
        </div>
      </>,
    )
    focusPanel()
    expect(within(screen.getByTestId('last')).getByRole('heading')).toHaveFocus()
  })

  it('takes the first field of a form', () => {
    render(<Panel state="open" form />)
    focusPanel()
    expect(screen.getByTestId('field-open')).toHaveFocus()
  })

  it('leaves the focus where it is with no panel open', () => {
    render(
      <>
        <button data-testid="elsewhere" />
        <Panel state="closed" form />
      </>,
    )
    screen.getByTestId('elsewhere').focus()
    focusPanel()
    expect(screen.getByTestId('elsewhere')).toHaveFocus()
  })
})
