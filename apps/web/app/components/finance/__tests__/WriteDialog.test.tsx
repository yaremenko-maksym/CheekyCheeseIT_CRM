import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nTestProvider } from '@/test/i18n'
import { WriteButton } from '../WriteDialog'

const button = () => screen.getByRole('button', { name: 'Зберегти' })
const show = (isPending: boolean, onClick = vi.fn(), onSubmit = vi.fn()) => {
  const view = (pending: boolean) => (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <WriteButton type="submit" isPending={pending} onClick={onClick}>
        Зберегти
      </WriteButton>
    </form>
  )
  const { rerender } = render(view(isPending), { wrapper: I18nTestProvider })
  return { onClick, onSubmit, set: (pending: boolean) => rerender(view(pending)) }
}

describe('WriteButton', () => {
  it('at rest: a press acts, nothing is announced', async () => {
    const { onClick, onSubmit } = show(false)
    await userEvent.click(button())
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(button()).toHaveAttribute('aria-busy', 'false')
    expect(button()).toHaveAttribute('aria-disabled', 'false')
    expect(screen.queryByTestId('write-spinner')).toBeNull()
    expect(screen.getByTestId('write-live')).toBeEmptyDOMElement()
  })

  it('while the answer is awaited: the same label, the focus stays, a press does nothing', () => {
    const { onClick, onSubmit, set } = show(false)
    button().focus()
    set(true)
    fireEvent.click(button())
    expect(onClick).not.toHaveBeenCalled()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(button()).toHaveFocus()
    expect(button()).toHaveTextContent(/^Зберегти$/)
    expect(button()).toHaveAttribute('aria-busy', 'true')
    expect(button()).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByTestId('write-spinner')).toBeInTheDocument()
    expect(screen.getByTestId('write-live')).toHaveTextContent('Зберігаємо')
  })
})
