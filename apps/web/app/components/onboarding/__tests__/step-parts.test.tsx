/** The parts every step is built from: where the focus goes, and what a state looks like. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { FileText } from 'lucide-react'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { Consent, Step, StepAlert, StepNotice } from '../step-parts'

// eslint-disable-next-line testing-library/no-node-access -- a decorative icon has no role to ask for
const icon = (testId: string) => screen.getByTestId(testId).querySelector('svg')!

beforeEach(() => loadCatalog('uk'))
afterEach(() => vi.restoreAllMocks())

describe('the focus of a step', () => {
  const page = (step: string) => (
    <>
      <input aria-label="elsewhere" />
      <main tabIndex={-1}>
        <Step key={step} title={step}>
          <button>{step}</button>
        </Step>
      </main>
    </>
  )

  it('is left where it is by a step that opens', () => {
    render(page('one'))
    expect(document.body).toHaveFocus()
  })

  it('goes to the card when the step takes its focused button away', async () => {
    const { rerender } = render(page('one'))
    screen.getByRole('button', { name: 'one' }).focus()
    rerender(page('two'))
    await waitFor(() => expect(screen.getByRole('main')).toHaveFocus())
  })

  it('stays with a control outside of the step that goes away', async () => {
    const { rerender } = render(page('one'))
    screen.getByLabelText('elsewhere').focus()
    rerender(page('two'))
    await new Promise((done) => setTimeout(done, 5))
    expect(screen.getByLabelText('elsewhere')).toHaveFocus()
  })
})

describe('an alert', () => {
  it.each([
    ['error', 'destructive', 'lucide-circle-alert'],
    ['warning', 'amber', 'lucide-triangle-alert'],
  ] as const)('%s: its colour and its icon tell it from the other', (tone, colour, name) => {
    render(<StepAlert tone={tone} testId="alert" title="Увага" />)
    const alert = screen.getByRole('alert')
    // the page puts the focus on it, the Tab key does not stop there
    expect(alert).toHaveAttribute('tabindex', '-1')
    expect(alert).toHaveClass('outline-none')
    expect(alert.className).toMatch(new RegExp(`\\bborder-${colour}.* bg-${colour}`))
    expect(icon('alert')).toHaveClass(name)
    expect(icon('alert').getAttribute('class')).toContain(`text-${colour}`)
  })
})

describe('the consent', () => {
  const consent = (locked: boolean, hint?: string) => {
    render(
      <Consent id="c" testId="box" checked={false} locked={locked} hint={hint} onChange={vi.fn()}>
        Згода
      </Consent>,
    )
    const label = screen.getByTestId('box-label')
    // eslint-disable-next-line testing-library/no-node-access -- the row around the label has no role or test id
    return { label, row: label.parentElement! }
  }

  it.each([false, true])('locked: %s, the box is drawn here and looks held only then', (locked) => {
    consent(locked)
    expect(screen.getByTestId('box')).toHaveClass(
      'peer',
      'appearance-none',
      'outline-none',
      'checked:bg-primary',
      'aria-disabled:opacity-45',
      // Without the colours of the page the browser draws its own box, with its own tick.
      'forced-colors:appearance-auto',
    )
    expect(screen.getByTestId('box')).toHaveAttribute('aria-disabled', String(locked))
    expect(icon('box-label')).toHaveClass('opacity-0', 'peer-checked:opacity-100')
    expect(icon('box-label')).toHaveClass('pointer-events-none', 'forced-colors:hidden')
  })

  it('open: the whole row answers the pointer and is as tall as a finger needs', () => {
    const { label, row } = consent(false)
    expect(row).toHaveClass('hover:bg-accent')
    // the box has no ring of its own: the row shows where the keyboard is
    expect(row).toHaveClass('has-focus-visible:ring-2', 'has-focus-visible:ring-ring')
    expect(label).toHaveClass('min-h-12', 'cursor-pointer')
    expect(label).not.toHaveClass('cursor-not-allowed')
    expect(label).not.toHaveClass('text-muted-foreground')
  })

  it('locked: the row is faded and does not answer the pointer', () => {
    const { label, row } = consent(true)
    expect(row).not.toHaveClass('hover:bg-accent')
    expect(row.className).not.toMatch(/true|false/)
    expect(label).toHaveClass('cursor-not-allowed', 'text-muted-foreground')
    expect(label).not.toHaveClass('cursor-pointer')
  })

  it('the hint sits close under the text it explains', () => {
    const { label } = consent(true, 'Спершу відкрийте контракт')
    expect(label).toHaveClass('pb-1')
    expect(screen.getByTestId('box')).toHaveAccessibleDescription('Спершу відкрийте контракт')
  })

  it('without a hint nothing takes its place', () => {
    const { label } = consent(false)
    expect(label).not.toHaveClass('pb-1')
    expect(label.className).not.toMatch(/undefined|true/)
    expect(screen.queryByTestId('consent-hint')).not.toBeInTheDocument()
  })
})

describe('a notice', () => {
  it.each([
    ['is quiet by itself', undefined, 'text-muted-foreground'],
    ['takes the colour of a failure', 'text-destructive', 'text-destructive'],
  ])('its icon %s', (_name, iconClass, expected) => {
    render(
      <I18nTestProvider>
        <StepNotice
          icon={FileText}
          {...(iconClass ? { iconClass } : {})}
          title="Немає умов"
          text="Зачекайте"
          testId="notice"
        />
      </I18nTestProvider>,
    )
    expect(icon('notice')).toHaveClass(expected)
  })
})
