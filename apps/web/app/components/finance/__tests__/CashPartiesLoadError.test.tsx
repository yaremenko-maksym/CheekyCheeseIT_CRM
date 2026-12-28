import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { CashPartiesLoadError } from '../CashPartiesLoadError'

beforeEach(async () => {
  await loadCatalog('uk')
})

it('says what failed and retries with a button of 44 px below 1024 px', () => {
  const onRetry = vi.fn()
  render(<CashPartiesLoadError message="Не вдалося" onRetry={onRetry} testId="load-error" />, {
    wrapper: I18nTestProvider,
  })
  expect(screen.getByTestId('load-error')).toHaveTextContent('Не вдалося')
  const retry = screen.getByRole('button', { name: 'Спробувати ще раз' })
  expect(retry).toHaveClass('max-lg:min-h-11')
  fireEvent.click(retry)
  expect(onRetry).toHaveBeenCalledOnce()
})
