/** Where the focus goes after the action of a message, with several messages in the corner. */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { clearSnackbars, undoToast } from '@/lib/undo-toast'
import { UploadIndicator } from '../UploadIndicator'

const undone: string[] = []
const button = (name: string) => screen.getByRole('button', { name })
const focus = (name: string) => act(() => button(name).focus())
const show = (...names: string[]) =>
  act(() => {
    for (const name of names)
      undoToast({
        message: { id: `m-${name}`, message: name },
        label: { id: `undo-${name}`, message: `undo ${name}` },
        undo: async () => void undone.push(name),
      })
  })
/** As the browser does it: the focus moves between the press and the click. */
const pressByMouse = (name: string) => {
  fireEvent.pointerDown(button(name))
  focus(name)
  fireEvent.pointerUp(button(name))
  fireEvent.click(button(name), { detail: 1 })
}

beforeEach(async () => {
  await loadCatalog('uk')
  undone.length = 0
  render(
    <I18nTestProvider>
      <button type="button">row</button>
      <main id="app-content" data-testid="content" tabIndex={-1} />
      <UploadIndicator />
    </I18nTestProvider>,
  )
})
afterEach(() => act(() => clearSnackbars()))

it('by keyboard: back to where it was before the messages, not to another message', () => {
  show('first', 'second', 'third')
  focus('row')
  // Tab goes from message to message.
  focus('undo third')
  focus('undo second')
  focus('undo first')
  fireEvent.click(button('undo first'))
  expect(button('row')).toHaveFocus()
  expect(undone).toEqual(['first'])
})

it('by mouse with the focus nowhere: not to the place of an earlier message', () => {
  show('first', 'second')
  focus('row')
  focus('undo first')
  act(() => button('undo first').blur())
  pressByMouse('undo second')
  expect(undone).toEqual(['second'])
  expect(screen.getByTestId('content')).toHaveFocus()
})

it('by mouse with the focus nowhere: not to an old place of the same message', () => {
  show('first')
  focus('row')
  focus('undo first')
  act(() => button('undo first').blur())
  pressByMouse('undo first')
  expect(undone).toEqual(['first'])
  expect(screen.getByTestId('content')).toHaveFocus()
})

it('by mouse on the action that has the focus already: back to where it came from', () => {
  show('first')
  focus('row')
  focus('undo first')
  pressByMouse('undo first')
  expect(button('row')).toHaveFocus()
})

it('a press that began beside the action does not run it', () => {
  show('first')
  fireEvent.pointerDown(button('row'))
  fireEvent.click(button('undo first'), { detail: 1 })
  expect(undone).toEqual([])
  pressByMouse('undo first')
  expect(undone).toEqual(['first'])
})

it('by mouse from a field: back to the field', () => {
  show('first')
  focus('row')
  pressByMouse('undo first')
  expect(button('row')).toHaveFocus()
})
