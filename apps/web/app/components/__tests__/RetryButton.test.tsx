import { act, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'
import { RetryButton } from '../RetryButton'

/** A page with a control before and after its dialog. */
const page = (field: ReactNode) => (
  <main>
    <button>before</button>
    <div role="dialog">{field}</div>
    <button>after</button>
  </main>
)

/** The list loads: the retry button goes away and `loaded` stays. */
async function load(focused: string, loaded: ReactNode) {
  const field = (retry: ReactNode) => (
    <div>
      {loaded}
      {retry}
    </div>
  )
  const { rerender } = render(page(field(<RetryButton>retry</RetryButton>)))
  act(() => screen.getByRole('button', { name: focused }).focus())
  await act(async () => rerender(page(field(null))))
}

// The rest is in `load-error-retry-focus.test.tsx`, on the real dialogs.
describe('RetryButton', () => {
  it('does not submit the form it stands in', () => {
    render(<RetryButton>retry</RetryButton>)
    expect(screen.getByRole('button')).toHaveAttribute('type', 'button')
  })

  it('passes over a disabled control', async () => {
    await load(
      'retry',
      <>
        <button disabled>first</button>
        <button>second</button>
      </>,
    )
    expect(screen.getByRole('button', { name: 'second' })).toHaveFocus()
  })

  it('leaves a focus that is elsewhere where it is', async () => {
    await load('after', <button>field</button>)
    expect(screen.getByRole('button', { name: 'after' })).toHaveFocus()
  })

  it('does not take the focus out of the dialog', async () => {
    await load('retry', <p>nothing to press</p>)
    expect(document.body).toHaveFocus()
  })

  it('on a page without a dialog the focus is let go: the next control could be the navigation', async () => {
    const site = (list: ReactNode) => (
      <main>
        <button>navigation</button>
        <div>{list}</div>
      </main>
    )
    const { rerender } = render(site(<RetryButton>retry</RetryButton>))
    act(() => screen.getByRole('button', { name: 'retry' }).focus())
    await act(async () => rerender(site(null)))
    expect(document.body).toHaveFocus()
  })
})
