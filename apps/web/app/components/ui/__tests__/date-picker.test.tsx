/**
 * date-picker.test.tsx — task-drop-payout-currency (owner addendum, 2026-08)
 * + calendar-opens-on-selected-month regression (2026-09-01).
 *
 * `DatePickerField` gained optional `minDate`/`maxDate` bounds, rendered as
 * a react-day-picker `disabled` matcher so out-of-range days are greyed out
 * AND genuinely unselectable in the calendar itself — not just a submit-time
 * validation. This pins that behaviour directly against the component (the
 * SettleSeniorPayoutDialog tests only exercise the DEFAULT value, never the
 * bounds), and that every EXISTING caller (no minDate/maxDate passed) keeps
 * its unrestricted picker byte-for-byte.
 *
 * `showOutsideDays` (default true) renders leading/trailing days from the
 * ADJACENT month too, so a locator matching just the day NUMBER is ambiguous
 * (August's grid also shows a September "4" as an outside cell). Each day
 * button's own `aria-label` is the FULL localized date (e.g. "вівторок,
 * 4-е серпня 2026 р." — react-day-picker's `labelDayButton` formats with
 * date-fns' `'PPPP'` token against the active `date-fns/locale`), so
 * matching on "<day>-е серпня" — scoped to the open popover panel via
 * `within` — is both unambiguous AND a proper Testing Library semantic
 * query (no raw node access).
 *
 * task-i18n-stage3a (Task 1): `date-picker.tsx` now calls `useLingui()` and
 * picks its `date-fns` locale (`uk`/`enGB`) from the active catalog locale
 * — every render needs an `I18nProvider` ancestor + `loadCatalog('uk')`
 * (SPEC-H-1), and the month-name / day-label assertions below are uk text.
 *
 * Frozen "today" (2026-09-01 incident): this whole file used to run with the
 * REAL system clock. Every fixture below is dated August 2026, and the suite
 * passed for months purely because CI's real "today" also happened to be
 * August — it never actually verified which month the calendar opens on. The
 * day the real month rolled over to September, all five tests went red with
 * zero code changes. The underlying component bug (calendar always opened on
 * "today", never on the selected value) had been there the whole time,
 * unobserved.
 *
 * Fix has two parts:
 *  1. Product (`date-picker.tsx`): pass `defaultMonth={selected ?? new
 *     Date()}` to the Calendar — react-day-picker's own `defaultMonth`
 *     default is "the current month" per its docs, it does NOT infer the
 *     month from `selected`.
 *  2. Test: freeze "today" via `vi.setSystemTime()` (Date-only mock — no
 *     `vi.useFakeTimers()`, so Radix Popover's real `requestAnimationFrame`
 *     positioning and userEvent's own internals are untouched) to a month
 *     that is DELIBERATELY NOT August, so every existing assertion below
 *     only passes if the calendar truly follows the selected VALUE's month —
 *     not the frozen "today". A dedicated describe block further down covers
 *     the one branch that legitimately SHOULD depend on "today" (no value
 *     passed) and proves it stays green across several different frozen
 *     months, so we are not just relocating the same date-coupling bug.
 */
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { DatePickerField } from '@/components/ui/date-picker'

function renderPicker(props: Parameters<typeof DatePickerField>[0]) {
  return render(<DatePickerField {...props} />, { wrapper: I18nTestProvider })
}

// Deliberately NOT August (the fixtures' month) and NOT the real "today" —
// see file docstring. Individual tests/cases may re-freeze to a different
// month via `vi.setSystemTime()`; `afterEach` always restores the real clock.
const FROZEN_TODAY = new Date(2026, 11, 25, 12, 0, 0) // December 25, 2026

beforeEach(async () => {
  vi.setSystemTime(FROZEN_TODAY)
  await loadCatalog('uk')
})

afterEach(() => {
  vi.useRealTimers()
})

describe('DatePickerField — press', () => {
  it('leaves the focus in the neighbour field, so an error line that moves the button cannot lose the click', () => {
    renderPicker({ value: '2026-08-07', onChange: vi.fn(), 'data-testid': 'picker' })
    expect(fireEvent.mouseDown(screen.getByTestId('picker'))).toBe(false)
  })
})

describe('DatePickerField — minDate/maxDate bounds (owner addendum, 2026-08)', () => {
  it('a day BEFORE minDate is disabled in the open calendar', async () => {
    const user = userEvent.setup({ delay: null })
    renderPicker({
      value: '2026-08-07',
      onChange: () => {},
      minDate: '2026-08-05',
      maxDate: '2026-08-10',
    })
    await user.click(screen.getByRole('button', { name: /07 серп/i }))
    const panel = within(screen.getByRole('dialog'))
    expect(panel.getByRole('button', { name: /, 4-е серпня 2026/ })).toBeDisabled()
  })

  it('a day AFTER maxDate is disabled in the open calendar', async () => {
    const user = userEvent.setup({ delay: null })
    renderPicker({
      value: '2026-08-07',
      onChange: () => {},
      minDate: '2026-08-05',
      maxDate: '2026-08-10',
    })
    await user.click(screen.getByRole('button', { name: /07 серп/i }))
    const panel = within(screen.getByRole('dialog'))
    expect(panel.getByRole('button', { name: /, 11-е серпня 2026/ })).toBeDisabled()
  })

  it('a day WITHIN [minDate, maxDate] (inclusive of both bounds) is NOT disabled', async () => {
    const user = userEvent.setup({ delay: null })
    renderPicker({
      value: '2026-08-07',
      onChange: () => {},
      minDate: '2026-08-05',
      maxDate: '2026-08-10',
    })
    await user.click(screen.getByRole('button', { name: /07 серп/i }))
    const panel = within(screen.getByRole('dialog'))
    // The bounds themselves are inclusive (before/after are exclusive matchers).
    expect(panel.getByRole('button', { name: /, 5-е серпня 2026/ })).not.toBeDisabled()
    expect(panel.getByRole('button', { name: /, 10-е серпня 2026/ })).not.toBeDisabled()
    expect(panel.getByRole('button', { name: /, 7-е серпня 2026/ })).not.toBeDisabled()
  })

  it('with NEITHER minDate NOR maxDate passed (every pre-existing caller), no day is disabled', async () => {
    const user = userEvent.setup({ delay: null })
    renderPicker({ value: '2026-08-07', onChange: () => {} })
    await user.click(screen.getByRole('button', { name: /07 серп/i }))
    const panel = within(screen.getByRole('dialog'))
    // Far in the past AND far in the future — unrestricted either direction.
    expect(panel.getByRole('button', { name: /, 1-е серпня 2026/ })).not.toBeDisabled()
    expect(panel.getByRole('button', { name: /, 29-е серпня 2026/ })).not.toBeDisabled()
  })

  it('caps the popover to the available viewport height and scrolls inside (short screens)', async () => {
    const user = userEvent.setup({ delay: null })
    renderPicker({ value: '2026-08-07', onChange: () => {} })
    await user.click(screen.getByRole('button', { name: /07 серп/i }))
    expect(screen.getByRole('dialog')).toHaveClass(
      'max-h-[var(--radix-popover-content-available-height)]',
      'overflow-y-auto',
    )
  })

  it('with ONLY minDate passed, there is no upper bound', async () => {
    const user = userEvent.setup({ delay: null })
    renderPicker({ value: '2026-08-07', onChange: () => {}, minDate: '2026-08-05' })
    await user.click(screen.getByRole('button', { name: /07 серп/i }))
    const panel = within(screen.getByRole('dialog'))
    expect(panel.getByRole('button', { name: /, 4-е серпня 2026/ })).toBeDisabled()
    expect(panel.getByRole('button', { name: /, 29-е серпня 2026/ })).not.toBeDisabled()
  })

  it('with a max date, the next arrow is disabled in the max month; without bounds, unchanged', async () => {
    const user = userEvent.setup({ delay: null })

    const { unmount } = renderPicker({
      value: '2026-08-07',
      onChange: () => {},
      maxDate: '2026-08-10',
    })
    await user.click(screen.getByRole('button', { name: /07 серп/i }))
    const panel = within(screen.getByRole('dialog'))
    const nextBtn = panel.getByRole('button', { name: /^(?:next month|наступний місяць)$/i })
    expect(nextBtn).toBeDisabled()
    unmount()

    renderPicker({ value: '2026-08-07', onChange: () => {} })
    await user.click(screen.getByRole('button', { name: /07 серп/i }))
    const unboundPanel = within(screen.getByRole('dialog'))
    const unboundNextBtn = unboundPanel.getByRole('button', {
      name: /^(?:next month|наступний місяць)$/i,
    })
    expect(unboundNextBtn).not.toBeDisabled()
  })

  it('with a min date, the previous arrow is disabled in the min month; without bounds, unchanged', async () => {
    const user = userEvent.setup({ delay: null })

    const { unmount } = renderPicker({
      value: '2026-08-07',
      onChange: () => {},
      minDate: '2026-08-05',
    })
    await user.click(screen.getByRole('button', { name: /07 серп/i }))
    const panel = within(screen.getByRole('dialog'))
    const prevBtn = panel.getByRole('button', { name: /^(?:previous month|попередній місяць)$/i })
    expect(prevBtn).toBeDisabled()
    unmount()

    renderPicker({ value: '2026-08-07', onChange: () => {} })
    await user.click(screen.getByRole('button', { name: /07 серп/i }))
    const unboundPanel = within(screen.getByRole('dialog'))
    const unboundPrevBtn = unboundPanel.getByRole('button', {
      name: /^(?:previous month|попередній місяць)$/i,
    })
    expect(unboundPrevBtn).not.toBeDisabled()
  })

  it('a saved value BEFORE minDate still opens on its own month (SO-2)', async () => {
    const user = userEvent.setup({ delay: null })
    renderPicker({
      value: '2026-06-07',
      onChange: () => {},
      minDate: '2026-08-05',
      maxDate: '2026-08-10',
    })
    await user.click(screen.getByRole('button', { name: /07 черв/i }))
    const panel = within(screen.getByRole('dialog'))
    expect(panel.getByText('червень')).toBeInTheDocument()
    // the bounds still apply: the out-of-range value's day stays disabled
    expect(panel.getByRole('button', { name: /, 7-е червня 2026/ })).toBeDisabled()
  })

  it('a saved value AFTER maxDate still opens on its own month (SO-2)', async () => {
    const user = userEvent.setup({ delay: null })
    renderPicker({
      value: '2026-10-07',
      onChange: () => {},
      minDate: '2026-08-05',
      maxDate: '2026-08-10',
    })
    await user.click(screen.getByRole('button', { name: /07 жовт/i }))
    const panel = within(screen.getByRole('dialog'))
    expect(panel.getByText('жовтень')).toBeInTheDocument()
    expect(panel.getByRole('button', { name: /, 7-е жовтня 2026/ })).toBeDisabled()
  })

  it('both month navigation arrows have a non-empty accessible name', async () => {
    const user = userEvent.setup({ delay: null })
    renderPicker({ value: '2026-08-07', onChange: () => {} })
    await user.click(screen.getByRole('button', { name: /07 серп/i }))
    const panel = within(screen.getByRole('dialog'))
    const prevBtn = panel.getByRole('button', { name: /^(?:previous month|попередній місяць)$/i })
    const nextBtn = panel.getByRole('button', { name: /^(?:next month|наступний місяць)$/i })
    expect(prevBtn).toHaveAccessibleName()
    expect(nextBtn).toHaveAccessibleName()
  })
})

describe('DatePickerField — calendar opens on the SELECTED month, not "today" (regression, 2026-09-01)', () => {
  it('opens on the VALUE month even though "today" is frozen to a different month (December)', async () => {
    const user = userEvent.setup({ delay: null })
    renderPicker({ value: '2026-08-07', onChange: () => {} })
    await user.click(screen.getByRole('button', { name: /07 серп/i }))
    const panel = within(screen.getByRole('dialog'))
    expect(panel.getByText('серпень')).toBeInTheDocument()
    expect(panel.getByText('2026')).toBeInTheDocument()
    // Frozen "today" (December) must NOT be what's showing.
    expect(panel.queryByText('грудень')).not.toBeInTheDocument()
  })

  it('with NO value, opens on "today" — with no value there is nothing else to follow', async () => {
    const user = userEvent.setup({ delay: null })
    renderPicker({ value: '', onChange: () => {} })
    await user.click(screen.getByRole('button', { name: /Виберіть дату/i }))
    const panel = within(screen.getByRole('dialog'))
    expect(panel.getByText('грудень')).toBeInTheDocument()
    expect(panel.getByText('2026')).toBeInTheDocument()
  })

  // The "no value" branch is the one case that legitimately still depends on
  // "today" — react-day-picker's own default. Proven stable across several
  // unrelated frozen months (not just the one above) so this suite cannot
  // pass by coincidence the way the pre-fix version did for a year.
  it.each([
    { frozen: new Date(2026, 7, 15, 12, 0, 0), monthLabel: 'серпень', year: '2026' },
    { frozen: new Date(2026, 11, 25, 12, 0, 0), monthLabel: 'грудень', year: '2026' },
    { frozen: new Date(2027, 0, 5, 12, 0, 0), monthLabel: 'січень', year: '2027' },
  ])(
    'with NO value, opens on $monthLabel $year when that is the frozen "today"',
    async ({ frozen, monthLabel, year }) => {
      vi.setSystemTime(frozen)
      const user = userEvent.setup({ delay: null })
      renderPicker({ value: '', onChange: () => {} })
      await user.click(screen.getByRole('button', { name: /Виберіть дату/i }))
      const panel = within(screen.getByRole('dialog'))
      expect(panel.getByText(monthLabel)).toBeInTheDocument()
      expect(panel.getByText(year)).toBeInTheDocument()
    },
  )
})

// QA-LOW-1: the trigger shows the date the way every other date in the app does (`formatDate`),
// so November is «лист.» here as in «Вільно з 28 лист.», never date-fns' «листоп.»
describe('DatePickerField — the trigger reads like the rest of the app (QA-LOW-1)', () => {
  it('uk: «28 лист. 2026 р.»', () => {
    renderPicker({ value: '2026-11-28', onChange: vi.fn() })
    expect(screen.getByRole('button')).toHaveTextContent(/^28 лист\. 2026 р\.$/)
  })

  it('en: «28 Nov 2026»', async () => {
    await loadCatalog('en')
    renderPicker({ value: '2026-11-28', onChange: vi.fn() })
    expect(screen.getByRole('button')).toHaveTextContent(/^28 Nov 2026$/)
  })

  it('a single-digit day keeps two digits: «05 бер. 2026 р.»', () => {
    renderPicker({ value: '2026-03-05', onChange: vi.fn() })
    expect(screen.getByRole('button')).toHaveTextContent(/^05 бер\. 2026 р\.$/)
  })
})

describe('«Сьогодні» under the month', () => {
  // 01:00 of the 6th in Kyiv is still the 5th in UTC: the business day decides.
  beforeEach(() => vi.setSystemTime(new Date('2026-12-05T23:00:00Z')))
  afterEach(() => vi.useRealTimers())

  const today = async (bounds: { minDate?: string; maxDate?: string }) => {
    const onChange = vi.fn()
    renderPicker({ value: '2026-08-15', onChange, ...bounds })
    await userEvent.setup({ delay: null }).click(screen.getByRole('button'))
    return { onChange, button: screen.getByRole('button', { name: 'Сьогодні' }) }
  }

  it('is not offered where today is never the answer', async () => {
    renderPicker({ value: '1990-08-15', onChange: vi.fn(), hasToday: false })
    await userEvent.setup({ delay: null }).click(screen.getByRole('button'))
    expect(screen.getByRole('grid')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Сьогодні' })).toBeNull()
  })

  it('takes the day of Kyiv and closes the calendar', async () => {
    const { onChange, button } = await today({})
    await userEvent.setup({ delay: null }).click(button)
    expect(onChange.mock.calls).toEqual([['2026-12-06']])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('a chosen yesterday stays yesterday just after midnight, over the end of a year too', async () => {
    // 00:30 of 1 January in Kyiv.
    vi.setSystemTime(new Date('2026-12-31T22:30:00Z'))
    const onChange = vi.fn()
    renderPicker({ value: '2026-12-30', onChange })
    const user = userEvent.setup({ delay: null })
    await user.click(screen.getByRole('button'))
    await user.click(screen.getByRole('button', { name: /, 31-е грудня 2026/ }))
    expect(onChange.mock.calls).toEqual([['2026-12-31']])
  })

  it.each([
    ['the first allowed day', { minDate: '2026-12-06' }, true],
    ['the last allowed day', { maxDate: '2026-12-06' }, true],
    ['before the first allowed day', { minDate: '2026-12-07' }, false],
    ['after the last allowed day', { maxDate: '2026-12-05' }, false],
  ])('today is %s', async (_name, bounds, isAllowed) => {
    const { button } = await today(bounds)
    expect(button.hasAttribute('disabled')).toBe(!isAllowed)
  })
})
