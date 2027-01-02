import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { ClampedText } from '../components/ClampedText'

/** happy-dom lays nothing out: the heights are given. */
const full = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
const box = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get')

beforeEach(async () => {
  await loadCatalog('uk')
  full.mockReturnValue(200)
  box.mockReturnValue(66)
})
afterEach(() => vi.clearAllMocks())

const show = (text = 'Notes') => render(<ClampedText text={text} />, { wrapper: I18nTestProvider })

it('a text that fits has no button', () => {
  full.mockReturnValue(66)
  show()
  expect(screen.getByText('Notes')).toHaveClass('line-clamp-3')
  expect(screen.queryByRole('button')).toBeNull()
})

it('a cut text opens and folds again', async () => {
  show()
  const button = screen.getByRole('button', { name: 'Читати повністю' })
  expect(button).toHaveAttribute('aria-expanded', 'false')
  await userEvent.click(button)
  expect(screen.getByText('Notes')).not.toHaveClass('line-clamp-3')
  // Open, nothing is cut any more, and the way back must not vanish.
  full.mockReturnValue(66)
  act(() => void window.dispatchEvent(new Event('resize')))
  expect(screen.getByRole('button', { name: 'Згорнути' })).toHaveAttribute('aria-expanded', 'true')
  full.mockReturnValue(200)
  await userEvent.click(screen.getByRole('button', { name: 'Згорнути' }))
  expect(screen.getByText('Notes')).toHaveClass('line-clamp-3')
})

it('measures again when the window or the text changes, and stops listening when gone', () => {
  const view = show()
  full.mockReturnValue(66)
  act(() => void window.dispatchEvent(new Event('resize')))
  expect(screen.queryByRole('button')).toBeNull()
  full.mockReturnValue(200)
  view.rerender(<ClampedText text="Longer notes" />)
  expect(screen.getByRole('button', { name: 'Читати повністю' })).toBeInTheDocument()

  const stop = vi.spyOn(window, 'removeEventListener')
  view.unmount()
  expect(stop).toHaveBeenCalledWith('resize', expect.any(Function))
})
