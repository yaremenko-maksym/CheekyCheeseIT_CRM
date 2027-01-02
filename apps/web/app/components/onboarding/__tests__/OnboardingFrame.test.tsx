/** What the frame tells about the steps at each width: which is done, open or still ahead. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { installMatchMedia } from '@/components/shell/__tests__/shell-test-utils'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import type { OnboardingStep } from '@/context/onboarding'
import { OnboardingFrame } from '../OnboardingFrame'
import { person } from './onboarding-server'

vi.mock('@/lib/use-logout', () => ({ useLogout: () => vi.fn() }))

const PHONE = 390
const TABLET = 800

const nothing = { contract: false, tos: false }
/** The items of the progress list: the contract, then the terms. */
function openFrame(width: number, step: OnboardingStep | null, done = nothing) {
  installMatchMedia(width)
  render(
    <I18nTestProvider>
      <OnboardingFrame user={person()} step={step} done={done}>
        {null}
      </OnboardingFrame>
    </I18nTestProvider>,
  )
  const list = screen.getByRole('list', { name: 'Кроки онбордингу' })
  return within(list).getAllByRole('listitem') as [HTMLElement, HTMLElement]
}

beforeEach(() => loadCatalog('uk'))

it.each([
  [PHONE, 'truncate', '[overflow-wrap:anywhere]'],
  [TABLET, 'truncate', '[overflow-wrap:anywhere]'],
  [1024, '[overflow-wrap:anywhere]', 'truncate'],
])('%i: a long email is cut in the bar and wraps in the side panel', (width, has, not) => {
  openFrame(width, 'contract')
  expect(screen.getByTestId('onboarding-user-email')).toHaveClass(has, 'min-w-0')
  expect(screen.getByTestId('onboarding-user-email')).not.toHaveClass(not)
})

describe('on a phone', () => {
  it.each([
    ['nothing is known yet', null, nothing, [false, false]],
    ['the first step is open', 'contract', nothing, [true, false]],
    ['the second step is open first', 'tos', nothing, [false, true]],
    ['the first is behind, the second open', 'tos', { contract: true, tos: false }, [true, true]],
    [
      'the second is behind, the first open',
      'contract',
      { contract: false, tos: true },
      [true, true],
    ],
    ['a step behind stays filled', null, { contract: true, tos: false }, [true, false]],
  ] as const)('%s: the bars that are filled', (_name, step, done, filled) => {
    const bars = openFrame(PHONE, step, done)
    expect(bars.map((bar) => bar.classList.contains('bg-primary'))).toEqual(filled)
    expect(bars.map((bar) => bar.classList.contains('bg-accent'))).toEqual(filled.map((on) => !on))
  })

  it('a bar has no text to see, its step is there for a reader only', () => {
    const [contract] = openFrame(PHONE, 'contract')
    expect(contract).toHaveTextContent(/^Контракт$/)
    expect(within(contract).getByText('Контракт')).toHaveClass('sr-only')
  })

  it('the step number lies over the bar and lets the tap through to the way out', () => {
    openFrame(PHONE, 'contract')
    const indicator = screen.getByTestId('onboarding-step-indicator')
    expect(indicator).toHaveTextContent('Крок 1 з 2')
    expect(indicator).toHaveClass('pointer-events-none', 'absolute')
  })

  it('the way out is as tall as a finger needs', () => {
    openFrame(PHONE, 'contract')
    expect(screen.getByRole('button', { name: 'Вийти' })).toHaveClass('h-11')
  })
})

describe('on a wider screen', () => {
  // eslint-disable-next-line testing-library/no-node-access -- the circle is hidden from readers, so it has no role
  const circle = (item: HTMLElement) => item.querySelector<HTMLElement>('[aria-hidden]')!

  it('numbers the steps that are not done and shows their names', () => {
    const steps = openFrame(TABLET, 'contract')
    expect(steps.map((step) => step.textContent)).toEqual(['1Контракт', '2Умови використання'])
    expect(within(steps[0]).getByText('Контракт')).not.toHaveClass('sr-only')
  })

  it('sets the open step apart from the one ahead', () => {
    const [open, ahead] = openFrame(TABLET, 'contract')
    expect(open).toHaveClass('font-semibold')
    expect(open).not.toHaveClass('text-muted-foreground')
    expect(circle(open)).toHaveClass('border-primary', 'text-primary')
    expect(circle(open)).not.toHaveClass('border-border')
    expect(ahead).toHaveClass('text-muted-foreground')
    expect(ahead).not.toHaveClass('font-semibold')
    expect(circle(ahead)).toHaveClass('border-border')
    expect(circle(ahead)).not.toHaveClass('border-primary')
  })

  it('a step behind has a tick instead of its number and is neither open nor faded', () => {
    const [behind] = openFrame(TABLET, 'tos', { contract: true, tos: false })
    expect(behind).toHaveTextContent(/^Контракт\s*виконано$/)
    // eslint-disable-next-line testing-library/no-node-access -- a decorative icon has no role to ask for
    expect(circle(behind).querySelector('svg')).toBeInTheDocument()
    expect(circle(behind)).toHaveClass('text-emerald-400')
    expect(behind).not.toHaveClass('font-semibold')
    expect(behind).not.toHaveClass('text-muted-foreground')
    // the class list holds what it is meant to and no leftover of a condition
    expect(behind.className).not.toMatch(/true|false|undefined/)
  })
})
