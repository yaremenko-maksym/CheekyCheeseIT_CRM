import { render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { ContractStep } from '../ContractStep'

beforeEach(() => loadCatalog('uk'))

it('takes the focus to its heading from code only, never as a stop of its own', () => {
  render(
    <ContractStep
      body={null}
      loadFailed={false}
      onRetry={vi.fn()}
      onBodyChange={vi.fn()}
      readOnly={false}
      final={false}
      unsaved={false}
    />,
    { wrapper: I18nTestProvider },
  )
  const heading = screen.getByRole('heading', { name: 'Контракт' })
  expect(heading).toHaveFocus()
  expect(heading).toHaveAttribute('tabindex', '-1')
})
