import { expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { I18nTestProvider } from '@/test/i18n'
import { StaleNotice } from '../components/publish/LoadFailed'

it('a notice that goes away together with its title breaks nothing', () => {
  const { unmount } = render(<StaleNotice onRetry={vi.fn()} />, { wrapper: I18nTestProvider })
  act(() => screen.getByRole('button').focus())
  expect(unmount).not.toThrow()
})
