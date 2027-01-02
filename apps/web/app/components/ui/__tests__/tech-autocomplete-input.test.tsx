import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../dialog'
import { TechAutocompleteInput } from '../tech-autocomplete-input'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

beforeEach(async () => {
  await loadCatalog('uk')
})

/**
 * Controlled wrapper so state updates propagate correctly.
 *
 * task-i18n-stage3a (Task 1): wraps with `I18nTestProvider` here (not at
 * every `render()` call site below) — `TechAutocompleteInput` now calls
 * `useLingui()` (SPEC-H-1).
 */
function Controlled({
  initial = [] as string[],
  onChange,
  maxItems,
}: {
  initial?: string[]
  onChange?: (v: string[]) => void
  maxItems?: number
}) {
  const [value, setValue] = React.useState<string[]>(initial)
  return (
    <I18nTestProvider>
      <TechAutocompleteInput
        value={value}
        onChange={(next) => {
          setValue(next)
          onChange?.(next)
        }}
        {...(maxItems !== undefined ? { maxItems } : {})}
      />
    </I18nTestProvider>
  )
}

/** Find the autocomplete text input (role=textbox, no explicit combobox role). */
function getInput() {
  return screen.getByRole('textbox')
}

// ---------------------------------------------------------------------------
// Escape key behaviour — bug fix
// ---------------------------------------------------------------------------

describe('TechAutocompleteInput — Escape key behaviour', () => {
  it('closes dropdown on Escape when open, and does NOT propagate the event to parent', async () => {
    const user = userEvent.setup({ delay: null })
    const parentKeyDown = vi.fn()

    render(
      // Wrap in a div that listens for keydown at the bubble phase.
      // If stopPropagation is NOT called the spy will fire.
      <div onKeyDown={parentKeyDown}>
        <Controlled />
      </div>,
    )

    const input = getInput()
    await user.click(input)
    await user.type(input, 'Re')

    // Deterministic gate: aria-expanded="true" is set in the same React commit
    // that mounts the listbox, so this is race-free.
    expect(input).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('listbox')).toBeInTheDocument()

    // Clear spy calls accumulated during user.type() — R and e keydowns bubble
    // to the parent too, so we only care about the Escape event.
    parentKeyDown.mockClear()

    await user.keyboard('{Escape}')

    // Dropdown must be gone — input cleared → no suggestions → aria-expanded false.
    expect(input).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()

    // The Escape event must NOT have bubbled to the parent (stopPropagation was called).
    expect(parentKeyDown).not.toHaveBeenCalled()
  })

  it('does NOT propagate Escape to parent even when dropdown is already closed (empty input)', async () => {
    const user = userEvent.setup({ delay: null })
    const parentKeyDown = vi.fn()

    render(
      <div onKeyDown={parentKeyDown}>
        <Controlled />
      </div>,
    )

    const input = getInput()
    await user.click(input)

    // Input is empty → no suggestions → dropdown closed.
    expect(input).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()

    await user.keyboard('{Escape}')

    // Escape must NEVER propagate to parent from inside the tech input — the parent
    // Radix Dialog would otherwise close and discard unsaved chips.
    expect(parentKeyDown).not.toHaveBeenCalled()
  })

  it('does NOT propagate Escape to parent when dropdown is closed and input is non-empty', async () => {
    const user = userEvent.setup({ delay: null })
    const parentKeyDown = vi.fn()

    render(
      <div onKeyDown={parentKeyDown}>
        <Controlled />
      </div>,
    )

    const input = getInput()
    await user.click(input)
    // Type something that yields no suggestions (unlikely tech name).
    await user.type(input, 'zzzzz_no_match')
    expect(input).toHaveAttribute('aria-expanded', 'false')
    parentKeyDown.mockClear()

    await user.keyboard('{Escape}')

    // Input cleared, but event still does NOT bubble.
    expect(input).toHaveValue('')
    expect(parentKeyDown).not.toHaveBeenCalled()
  })

  // The real host: Radix hears Escape on the document in the capture phase, before any React
  // handler, so a parent's `onKeyDown` spy above cannot stand in for it.
  it('keeps a Radix dialog open: the first Escape clears the text, a second one does nothing', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    render(
      <I18nTestProvider>
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogTitle>host</DialogTitle>
            <DialogDescription>host</DialogDescription>
            <Controlled initial={['Go']} />
            <input aria-label="other" />
          </DialogContent>
        </Dialog>
      </I18nTestProvider>,
    )
    const input = screen.getByRole('textbox', { name: '' })
    await user.type(input, 'Re')
    expect(await screen.findByRole('listbox')).toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(input).toHaveValue('')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(onOpenChange).not.toHaveBeenCalled()

    // Every other control of the dialog leaves Escape to it, and other keys reach the dialog.
    await user.click(screen.getByRole('textbox', { name: 'other' }))
    await user.keyboard('{Escape}')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it.each([{ isComposing: true }, { keyCode: 229 }])(
    'Escape that cancels an input method candidate keeps the text and the dialog: %o',
    (ime) => {
      const parentKeyDown = vi.fn()
      document.addEventListener('keydown', parentKeyDown, true)
      render(<Controlled />)
      const input = getInput()
      fireEvent.change(input, { target: { value: 'Re' } })
      // `true`: the default action is left to the input method.
      expect(fireEvent.keyDown(input, { key: 'Escape', ...ime })).toBe(true)
      document.removeEventListener('keydown', parentKeyDown, true)
      expect(input).toHaveValue('Re')
      expect(parentKeyDown).not.toHaveBeenCalled()
    },
  )

  it.each(
    ['Enter', 'Tab'].flatMap((key) => [
      { key, isComposing: true },
      { key, keyCode: 229 },
    ]),
  )('a key that accepts an input method candidate adds no tag: %o', (press) => {
    const onChange = vi.fn()
    render(<Controlled onChange={onChange} />)
    const input = getInput()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'Re' } })
    // `true`: the default action is left to the input method.
    expect(fireEvent.keyDown(input, press)).toBe(true)
    expect(onChange).not.toHaveBeenCalled()
    expect(input).toHaveValue('Re')
    // The same key once the word is composed takes the suggestion.
    fireEvent.keyDown(input, { key: press.key })
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('prevents the default action of Escape', () => {
    render(<Controlled />)
    // `false`: the default action was prevented.
    expect(fireEvent.keyDown(getInput(), { key: 'Escape' })).toBe(false)
  })

  it('leaves no key listener behind when it unmounts', () => {
    const { unmount } = render(<Controlled />)
    const removed = vi.spyOn(window, 'removeEventListener')
    unmount()
    expect(removed).toHaveBeenCalledWith('keydown', expect.any(Function), true)
    removed.mockRestore()
  })

  it('Escape with empty input leaves chips unchanged (no-op on value)', async () => {
    const user = userEvent.setup({ delay: null })
    const onChange = vi.fn()

    render(<Controlled initial={['React', 'TypeScript']} onChange={onChange} />)

    const input = getInput()
    await user.click(input)

    // Input is already empty, dropdown closed.
    expect(input).toHaveValue('')

    await user.keyboard('{Escape}')

    // onChange must NOT be called — chips are untouched.
    expect(onChange).not.toHaveBeenCalled()
  })

  it('input is cleared after Escape when input is non-empty', async () => {
    const user = userEvent.setup({ delay: null })
    render(<Controlled />)

    const input = getInput()
    await user.click(input)
    await user.type(input, 'Re')
    expect(input).toHaveValue('Re')

    await user.keyboard('{Escape}')

    expect(input).toHaveValue('')
  })
})

// ---------------------------------------------------------------------------
// Chip interactions (ArrowDown/Enter, Tab, Backspace)
// ---------------------------------------------------------------------------

describe('TechAutocompleteInput — chip interactions', () => {
  it('adds a chip when ArrowDown + Enter is pressed on a highlighted suggestion', async () => {
    const user = userEvent.setup({ delay: null })
    const onChange = vi.fn()
    render(<Controlled onChange={onChange} />)

    const input = getInput()
    await user.click(input)
    await user.type(input, 'Re')

    expect(input).toHaveAttribute('aria-expanded', 'true')
    await user.keyboard('{ArrowDown}')
    await user.keyboard('{Enter}')

    expect(onChange).toHaveBeenCalled()
    const lastCall = onChange.mock.calls.at(-1)?.[0] as string[]
    expect(lastCall.length).toBeGreaterThan(0)
    // Input cleared after commit.
    expect(input).toHaveValue('')
  })

  it('adds a chip via Tab on highlighted suggestion', async () => {
    const user = userEvent.setup({ delay: null })
    const onChange = vi.fn()
    render(<Controlled onChange={onChange} />)

    const input = getInput()
    await user.click(input)
    await user.type(input, 'Ja')

    expect(input).toHaveAttribute('aria-expanded', 'true')
    await user.keyboard('{Tab}')

    expect(onChange).toHaveBeenCalled()
    expect(input).toHaveValue('')
  })

  it('removes the last chip on Backspace when input is empty', async () => {
    const user = userEvent.setup({ delay: null })
    const onChange = vi.fn()
    render(<Controlled initial={['React', 'TypeScript']} onChange={onChange} />)

    const input = getInput()
    await user.click(input)
    await user.keyboard('{Backspace}')

    expect(onChange).toHaveBeenCalledWith(['React'])
  })
})

// MUT-1 (fix-round 2): placeholder text and the per-chip remove button's
// aria-label had no assertions at all before this round.
describe('TechAutocompleteInput — placeholder + chip remove button labels', () => {
  it('shows the default placeholder when no chips are entered', () => {
    render(<Controlled />)
    expect(getInput()).toHaveAttribute('placeholder', 'Почніть вводити технологію')
  })

  it('shows the limit-reached placeholder (and disables the input) once maxItems is hit', () => {
    render(<Controlled initial={['React']} maxItems={1} />)
    const input = getInput()
    expect(input).toHaveAttribute('placeholder', 'Досягнуто ліміту: 1 тегів')
    expect(input).toBeDisabled()
  })

  it('each chip’s remove button names the specific chip in aria-label', () => {
    render(<Controlled initial={['React', 'TypeScript']} />)
    expect(screen.getByLabelText('Видалити React')).toBeInTheDocument()
    expect(screen.getByLabelText('Видалити TypeScript')).toBeInTheDocument()
  })
})

describe('TechAutocompleteInput — invalid state (UX-M-1)', () => {
  it('with an errorId the input takes the same destructive border as neighbouring inputs', () => {
    render(<TechAutocompleteInput value={[]} onChange={() => {}} errorId="err-1" />, {
      wrapper: I18nTestProvider,
    })
    const input = screen.getByRole('textbox')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input).toHaveClass('border-destructive')
    expect(input.className).toContain('focus-visible:ring-destructive/30')
  })

  it('without an errorId it keeps the neutral border', () => {
    render(<TechAutocompleteInput value={[]} onChange={() => {}} />, {
      wrapper: I18nTestProvider,
    })
    const input = screen.getByRole('textbox')
    expect(input.getAttribute('aria-invalid')).toBeNull()
    // The bare class only: the shared Input also carries the inert `aria-invalid:` variant.
    expect(input).not.toHaveClass('border-destructive')
  })
})
