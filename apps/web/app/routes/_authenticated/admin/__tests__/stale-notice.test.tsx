import { expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { I18nTestProvider } from '@/test/i18n'
import { LoadFailed, StaleNotice } from '../components/publish/LoadFailed'

it('a notice that goes away together with its title breaks nothing', () => {
  const { unmount } = render(<StaleNotice onRetry={vi.fn()} />, { wrapper: I18nTestProvider })
  act(() => screen.getByRole('button').focus())
  expect(unmount).not.toThrow()
})

it('a list that failed has its icon in a tile', () => {
  render(<LoadFailed title="Title" busy={false} onRetry={vi.fn()} />, { wrapper: I18nTestProvider })
  // eslint-disable-next-line testing-library/no-node-access -- the icon says nothing to a screen reader, so it has no role
  const tile = screen.getByRole('alert').querySelector('svg')?.parentElement
  expect(tile).toHaveClass('h-[52px]', 'w-[52px]', 'rounded-xl')
})
