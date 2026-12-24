/** A question of the project screens stays the top layer when the sheet under it mounts anew. */
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { ProjectConfirm } from '../components/ProjectConfirm'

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
