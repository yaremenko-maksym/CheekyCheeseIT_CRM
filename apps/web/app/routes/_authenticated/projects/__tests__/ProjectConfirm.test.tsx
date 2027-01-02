/** A question of the project screens stays the top layer when the sheet under it mounts anew. */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { pressAt } from '@/test/press-at'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { PRESS_GUARD } from '@/lib/press-guard'
import { keepClosing } from '@/test/slow-exit'
import { ProjectConfirm, WasBecomes } from '../components/ProjectConfirm'

let width = 1440
const listeners = new Set<() => void>()
const resize = (next: number) =>
  act(() => {
    width = next
    listeners.forEach((tell) => tell())
  })

beforeEach(async () => {
  await loadCatalog('uk')
  width = 1440
  listeners.clear()
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query) =>
      ({
        get matches() {
          const [, size, unit] = /min-width: (\d+)(px|rem)/.exec(query) ?? []
          return size !== undefined && width >= Number(size) * (unit === 'rem' ? 16 : 1)
        },
        addEventListener: (_: string, tell: () => void) => listeners.add(tell),
        removeEventListener: (_: string, tell: () => void) => listeners.delete(tell),
      }) as unknown as MediaQueryList,
  )
})
afterEach(() => vi.restoreAllMocks())

it.each([[[375, 1440]], [[375, 768]], [[768, 375]], [[1200, 1440]]])(
  'after the widths %j the question lies over the form and takes the press',
  async (widths) => {
    const onAct = vi.fn()
    render(
      <>
        <ResponsiveSheet open onOpenChange={vi.fn()} title="Форма">
          <p>поля</p>
        </ResponsiveSheet>
        <ProjectConfirm
          open
          title="Зберегти нову ставку?"
          description="Стане 2 700"
          act="Зберегти"
          onBack={vi.fn()}
          onAct={onAct}
          testId="question"
        />
      </>,
      { wrapper: I18nTestProvider },
    )
    for (const next of widths) {
      resize(next)
      // The question follows the sheet a frame later.
      await act(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))))
    }
    const question = await screen.findByTestId('question')
    const form = screen.getByText('поля')
    expect(form.compareDocumentPosition(question)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }))
    expect(onAct).toHaveBeenCalledTimes(1)
  },
)

const ask = (over: Partial<React.ComponentProps<typeof ProjectConfirm>> = {}) =>
  render(
    <ProjectConfirm
      open
      title="Питання"
      description="Опис"
      act="Так"
      testId="question"
      onBack={vi.fn()}
      onAct={vi.fn()}
      {...over}
    />,
    { wrapper: I18nTestProvider },
  )

it('the way back is held only while the answer is on its way', () => {
  const { unmount } = ask()
  expect(screen.getByRole('button', { name: 'Скасувати' })).not.toHaveAttribute('aria-disabled')
  unmount()
  ask({ pending: true })
  expect(screen.getByRole('button', { name: 'Скасувати' })).toHaveAttribute('aria-disabled', 'true')
})

it('only a quiet question has the wider card', () => {
  const { unmount } = ask()
  expect(screen.getByTestId('question')).toHaveClass('sm:max-w-[440px]')
  unmount()
  ask({ quiet: true })
  expect(screen.getByTestId('question')).toHaveClass('sm:max-w-[520px]')
  expect(screen.getByTestId('question')).not.toHaveClass('sm:max-w-[440px]')
})

it('a question that is gone leaves no frame behind', () => {
  const stop = vi.spyOn(window, 'cancelAnimationFrame')
  const { unmount } = ask()
  stop.mockClear()
  unmount()
  expect(stop).toHaveBeenCalled()
})

it('a field to focus that is not there does no harm', () => {
  const thrown = vi.fn()
  window.addEventListener('error', thrown)
  ask({ focus: { current: null } })
  window.removeEventListener('error', thrown)
  expect(screen.getByTestId('question')).toBeInTheDocument()
  expect(thrown).not.toHaveBeenCalled()
})

it('the numbers stand under what was and what will be', () => {
  const rows = [
    { key: 'rate', label: 'Ставка', was: '1 USD', becomes: '2 USD' },
    { key: 'senior-share', label: 'Частка', was: '3%', becomes: '4%' },
  ]
  render(<WasBecomes rows={rows} />, { wrapper: I18nTestProvider })
  // Only a sum is kept on one line: what a share becomes may be a sentence.
  const kept = screen
    .getAllByRole('cell')
    .filter((cell) => cell.classList.contains('min-[360px]:whitespace-nowrap'))
  expect(kept.map((cell) => cell.textContent)).toEqual(['1 USD', '2 USD'])
  expect(screen.getByRole('cell', { name: '4%' })).toHaveClass('font-semibold')
  expect(screen.getByRole('columnheader', { name: 'Було' })).toBeInTheDocument()
  expect(screen.getByRole('columnheader', { name: 'Стане' })).toBeInTheDocument()
})

it('an answered question that is still fading takes no second answer', () => {
  keepClosing()
  const onAct = vi.fn()
  const card = (open: boolean) => (
    <ProjectConfirm
      open={open}
      title="Прибрати?"
      description="Одне"
      act="Так"
      onBack={vi.fn()}
      onAct={onAct}
      testId="question"
    />
  )
  const { rerender } = render(card(true), { wrapper: I18nTestProvider })
  rerender(card(false))
  fireEvent.click(screen.getByTestId('question-act'))
  expect(onAct).not.toHaveBeenCalled()
})

it.each([true, false])('only a loss has a red button: %s', (destructive) => {
  ask({ destructive })
  const act = screen.getByRole('button', { name: 'Так' })
  expect(act.classList.contains('bg-red-700')).toBe(destructive)
})

it('a press beside the question leaves the focus in it, and a gone question holds nothing', () => {
  render(<p>сторінка</p>)
  const view = ask()
  expect(screen.getByRole('button', { name: 'Скасувати' })).toHaveFocus()
  // `fireEvent` says whether the browser would still move the focus.
  expect(fireEvent.mouseDown(screen.getByText('сторінка'))).toBe(false)
  expect(fireEvent.mouseDown(screen.getByRole('button', { name: 'Скасувати' }))).toBe(true)
  view.unmount()
  expect(fireEvent.mouseDown(screen.getByText('сторінка'))).toBe(true)
})

it('a question that has just appeared takes no press, and a moment later it does', async () => {
  PRESS_GUARD.ms = 500
  let now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const onAct = vi.fn()
  const onBack = vi.fn()
  render(
    <ProjectConfirm
      open
      title="Архівувати?"
      description="Acme"
      act="Архівувати"
      onBack={onBack}
      onAct={onAct}
      testId="question"
    />,
    { wrapper: I18nTestProvider },
  )
  const press = (name: string, ms: number) => pressAt(screen.getByRole('button', { name }), ms)
  now = 1200
  expect(screen.getByRole('button', { name: 'Скасувати' })).toHaveFocus()
  press('Архівувати', 1450)
  press('Скасувати', 1450)
  expect(onAct).not.toHaveBeenCalled()
  expect(onBack).not.toHaveBeenCalled()
  press('Архівувати', 1500)
  expect(onAct).toHaveBeenCalledTimes(1)
  PRESS_GUARD.ms = 0
})
