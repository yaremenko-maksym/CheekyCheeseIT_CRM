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
})

describe('RetryButton on a page, without a dialog', () => {
  const RETRY = <RetryButton>retry</RetryButton>

  const site = (block: ReactNode) => (
    <main>
      <button>navigation</button>
      {block}
    </main>
  )

  const block = (list: ReactNode, home?: true) => (
    <div data-focus-home={home}>
      <button>filter</button>
      <div>{list}</div>
    </div>
  )

  async function replace(before: ReactNode, after: ReactNode) {
    const { rerender } = render(site(before))
    act(() => screen.getByRole('button', { name: 'retry' }).focus())
    await act(async () => rerender(site(after)))
  }

  it('gives the focus to the first control of the marked block', async () => {
    await replace(block(RETRY, true), block(null, true))
    expect(screen.getByRole('button', { name: 'filter' })).toHaveFocus()
  })

  it('does not give the focus to the navigation when the block goes away', async () => {
    await replace(block(RETRY, true), null)
    expect(document.body).toHaveFocus()
  })

  it('lets the focus go when no block is marked', async () => {
    await replace(block(RETRY), block(null))
    expect(document.body).toHaveFocus()
  })
})
