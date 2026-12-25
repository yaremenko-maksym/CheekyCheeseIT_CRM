/** Where the focus goes when the part of the page that held it is gone. */
import { useRef } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useFocusOnLeave } from '../use-focus-on-leave'

function Card({ targets }: { targets: string }) {
  const place = useRef<HTMLDivElement>(null)
  useFocusOnLeave(place, targets)
  return (
    <div ref={place}>
      <button>answer</button>
    </div>
  )
}
const page = (targets: string | null) => (
  <>
    {['first', 'second', 'other'].map((id) => (
      <button key={id} id={id}>
        {id}
      </button>
    ))}
    {targets === null ? null : <Card targets={targets} />}
  </>
)
const button = (name: string) => screen.getByRole('button', { name })
const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

it('goes to the first target that is still there', async () => {
  const { rerender } = render(page('gone second first'))
  button('answer').focus()
  rerender(page(null))
  await waitFor(() => expect(button('second')).toHaveFocus())
})

it('goes to the targets of the last render', async () => {
  const { rerender } = render(page('first'))
  rerender(page('second'))
  button('answer').focus()
  rerender(page(null))
  await waitFor(() => expect(button('second')).toHaveFocus())
})

it('leaves the focus alone when it was somewhere else', async () => {
  const { rerender } = render(page('first'))
  button('other').focus()
  rerender(page(null))
  await settled()
  expect(button('other')).toHaveFocus()
})
