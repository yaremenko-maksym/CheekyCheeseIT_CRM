import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, vi, type Mock } from 'vitest'

/**
 * Amounts a person copies from a statement, and what a money field must send: the amount, or
 * `null` = it refuses. The same for each key typed and for a paste; every money form runs this table.
 */
export const ENTERED_AMOUNTS = (
  [
    ['1,000', null],
    ['1.000', null],
    ['45,500', null],
    ['12,345,678', null],
    ['1 50', null],
    ['1,000.50', 1000.5],
  ] as const
).flatMap(([text, sent]) => (['typed', 'pasted'] as const).map((how) => [text, how, sent] as const))

/** Replaces the field's text, key by key or in one paste. */
export async function enterAmount(
  input: HTMLElement,
  text: string,
  how: 'typed' | 'pasted',
): Promise<void> {
  const user = userEvent.setup()
  await user.clear(input)
  if (how === 'typed') await user.type(input, text)
  else {
    // A select closed just before gives the focus back to its trigger late, and a paste goes to the focus.
    act(() => input.focus())
    await user.paste(text)
  }
}

/** After the submit: the form sent this very amount, or sent nothing and says how to write it. */
export async function expectAmountSent(
  send: Mock,
  key: string,
  sent: number | null,
): Promise<void> {
  if (sent === null) {
    expect(await screen.findByText(/Напишіть/)).toBeInTheDocument()
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(send).not.toHaveBeenCalled()
    return
  }
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  // the body is the last argument: (id, body), (url, body) or (body)
  expect(send.mock.calls[0]?.at(-1)).toMatchObject({ [key]: sent })
}

/**
 * CR-M-5: a mouse press on the submit button leaves the focus in the amount (`keepFieldFocus`), so
 * no blur ends the typing. One click must still name the half-typed amount, and send nothing.
 */
export async function expectHalfTypedAmountRefused(
  input: HTMLElement,
  submit: HTMLElement,
  send: Mock,
): Promise<void> {
  await enterAmount(input, '1 50', 'typed')
  expect(input).not.toHaveAttribute('aria-invalid')
  const blurred = vi.fn()
  input.addEventListener('blur', blurred)
  await userEvent.setup().click(submit)
  expect(blurred).not.toHaveBeenCalled()
  expect(input).toHaveAttribute('aria-invalid', 'true')
  expect(input).toHaveAccessibleDescription(/Напишіть/)
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  expect(send).not.toHaveBeenCalled()
}
