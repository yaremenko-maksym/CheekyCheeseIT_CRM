import { render, screen } from '@testing-library/react'
import { describe, expect, it, beforeEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { CreateWizardStepper } from '../CreateWizardStepper'

describe('CreateWizardStepper', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
  })

  it.each([
    [1, 'Крок 1 з 3Особа', ['done', 'upcoming', 'upcoming']],
    [2, 'Крок 2 з 3Роль і команда', ['done', 'done', 'upcoming']],
    [3, 'Крок 3 з 3Виплати', ['done', 'done', 'done']],
  ] as const)('step %i: its number and name in the heading, and the bars', (step, name, bars) => {
    render(<CreateWizardStepper current={step} />, { wrapper: I18nTestProvider })
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(name)
    expect([1, 2, 3].map((n) => screen.getByTestId(`wizard-step-${n}`).dataset.state)).toEqual(bars)
  })

  it('a changed step takes the focus; the first render does not', () => {
    const view = render(<CreateWizardStepper current={1} />, { wrapper: I18nTestProvider })
    const heading = screen.getByRole('heading', { level: 2 })
    expect(heading).not.toHaveFocus()
    // Reached by the form, never by Tab.
    expect(heading).toHaveAttribute('tabindex', '-1')
    view.rerender(<CreateWizardStepper current={2} />)
    expect(heading).toHaveFocus()
  })
})
