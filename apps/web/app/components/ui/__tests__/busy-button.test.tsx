/** What waits on a page: the button that sent something, and the place of what is on its way. */
import { expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { BusyButton } from '../busy-button'
import { LoadingSkeleton } from '../loading-skeleton'

it('a button that waits keeps the focus and its words, and takes no second press', () => {
  const onClick = vi.fn()
  const { rerender } = render(
    <BusyButton busy={false} onClick={onClick}>
      Зберегти
    </BusyButton>,
  )
  const button = screen.getByRole('button', { name: 'Зберегти' })
  button.focus()
  fireEvent.click(button)
  expect(onClick).toHaveBeenCalledTimes(1)
  rerender(
    <BusyButton busy onClick={onClick}>
      Зберегти
    </BusyButton>,
  )
  fireEvent.click(button)
  expect(onClick).toHaveBeenCalledTimes(1)
  expect(button).toHaveFocus()
  expect(button).toHaveAttribute('aria-busy', 'true')
  // held, it looks held; a finger has its 44 px
  expect(button).toHaveClass('aria-disabled:opacity-45', 'h-11')
})

it.each([
  ['uk', 'Завантаження'],
  // not «Uploading», which the same Ukrainian word means elsewhere
  ['en', 'Loading'],
] as const)('a page on its way is named for a reader (%s)', async (locale, name) => {
  await loadCatalog(locale)
  render(<LoadingSkeleton />, { wrapper: I18nTestProvider })
  expect(screen.getByRole('status', { name })).toBeInTheDocument()
})
