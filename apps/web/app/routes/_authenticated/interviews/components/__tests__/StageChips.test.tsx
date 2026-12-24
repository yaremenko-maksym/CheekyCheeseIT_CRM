import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { InterviewStage } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { ALL_STAGES } from '../../constants'
import { StageChips } from '../StageChips'

const COUNTS = Object.fromEntries(ALL_STAGES.map((stage, i) => [stage, i])) as Record<
  InterviewStage,
  number
>

function Controlled({
  initial,
  onChange,
}: {
  initial: InterviewStage
  onChange: (s: InterviewStage) => void
}) {
  const [value, setValue] = useState(initial)
  return (
    <StageChips
      value={value}
      counts={COUNTS}
      onChange={(stage) => {
        onChange(stage)
        setValue(stage)
      }}
    />
  )
}

function renderChips(initial: InterviewStage, onChange = vi.fn()) {
  render(<Controlled initial={initial} onChange={onChange} />, { wrapper: I18nTestProvider })
  return onChange
}

// one load per file, with headroom: a cold catalog load under machine load can pass the 10 s hook default
beforeAll(async () => {
  await loadCatalog('uk')
}, 30_000)

describe('StageChips', () => {
  it('is a radiogroup named «Стадія» with one radio per stage, each with its count', () => {
    // catches: a missing stage chip (ARCHIVED cards vanish on the phone) or a chip without its count
    renderChips('SUBMITTED')
    const group = screen.getByRole('radiogroup', { name: 'Стадія' })
    expect(group).toBeInTheDocument()
    const radios = screen.getAllByRole('radio')
    expect(radios).toHaveLength(10)
    expect(screen.getByRole('radio', { name: 'Надіслано 0' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Архів 9' })).toBeInTheDocument()
    // the label and its count read as two words, not «Надіслано0»
    expect(screen.getByRole('radio', { name: /Надіслано/ }).textContent).toBe('Надіслано 0')
  })

  it('marks only the value chip as checked', () => {
    // catches: the selected chip not exposed to assistive tech (aria-checked stuck on the first chip)
    renderChips('TECH_INTERVIEW')
    expect(screen.getByRole('radio', { name: /Технічна/ })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getAllByRole('radio', { checked: true })).toHaveLength(1)
  })

  it('keeps only the checked chip in the tab order', () => {
    // catches: ten tab stops in the chip row instead of one roving stop
    renderChips('ENGLISH_CHECK')
    const tabbable = screen.getAllByRole('radio').filter((r) => r.tabIndex === 0)
    expect(tabbable).toHaveLength(1)
    expect(tabbable[0]).toHaveAccessibleName(/Англійська/)
    expect(screen.getAllByRole('radio').filter((r) => r.tabIndex === -1)).toHaveLength(9)
  })

  it('ArrowRight selects the next stage, moves focus to it and scrolls it into view', async () => {
    // catches: arrow keys that move focus without selecting, or select a chip left off-screen
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    const user = userEvent.setup()
    const onChange = renderChips('SUBMITTED')
    await user.click(screen.getByRole('radio', { name: /Надіслано/ }))
    onChange.mockClear()
    await user.keyboard('{ArrowRight}')
    expect(onChange).toHaveBeenCalledWith('HR_SCREEN')
    const next = screen.getByRole('radio', { name: /HR-скринінг/ })
    expect(next).toHaveFocus()
    expect(next).toHaveAttribute('aria-checked', 'true')
    expect(scroll.mock.contexts).toContain(next)
    scroll.mockRestore()
  })

  it('ArrowLeft from the first stage wraps to the last; Home and End jump to the ends', async () => {
    // catches: keyboard navigation stopping (or throwing) at the ends of the row
    const user = userEvent.setup()
    const onChange = renderChips('SUBMITTED')
    screen.getByRole('radio', { name: /Надіслано/ }).focus()
    await user.keyboard('{ArrowLeft}')
    expect(onChange).toHaveBeenLastCalledWith('ARCHIVED')
    expect(screen.getByRole('radio', { name: /Архів/ })).toHaveFocus()
    await user.keyboard('{Home}')
    expect(onChange).toHaveBeenLastCalledWith('SUBMITTED')
    await user.keyboard('{End}')
    expect(onChange).toHaveBeenLastCalledWith('ARCHIVED')
  })

  it('ArrowUp selects the previous stage and ArrowDown the next one', async () => {
    // catches: the vertical arrows of the APG radiogroup moving the wrong way
    const user = userEvent.setup()
    const onChange = renderChips('ENGLISH_CHECK')
    screen.getByRole('radio', { name: /Англійська/ }).focus()
    await user.keyboard('{ArrowUp}')
    expect(onChange).toHaveBeenLastCalledWith('HR_SCREEN')
    await user.keyboard('{ArrowDown}')
    expect(onChange).toHaveBeenLastCalledWith('ENGLISH_CHECK')
  })

  it('ignores keys that are not arrows, Home or End', async () => {
    // catches: typing in the chip row jumping to a stage
    const user = userEvent.setup()
    const onChange = renderChips('ENGLISH_CHECK')
    screen.getByRole('radio', { name: /Англійська/ }).focus()
    await user.keyboard('x')
    await user.keyboard('{PageDown}')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('scrolls the stage picked by the page into view, without moving focus', () => {
    // catches: a default stage late in the row that opens off-screen on a phone
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    renderChips('OFFER_RECEIVED')
    expect(scroll.mock.contexts).toEqual([screen.getByRole('radio', { checked: true })])
    // nearest: a chip already in view does not make the page or the row jump
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
    expect(document.body).toHaveFocus()
    scroll.mockRestore()
  })

  it('scrolls the selected chip into view again when the counts arrive', () => {
    // catches: the counts widening the chips before it and pushing the selected one off-screen
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    const { rerender } = render(<StageChips value="OFFER_RECEIVED" onChange={vi.fn()} />, {
      wrapper: I18nTestProvider,
    })
    scroll.mockClear()
    rerender(<StageChips value="OFFER_RECEIVED" counts={COUNTS} onChange={vi.fn()} />)
    expect(scroll.mock.contexts).toEqual([screen.getByRole('radio', { checked: true })])
    scroll.mockRestore()
  })

  it('without counts names a chip by its stage alone', () => {
    // catches: a false «0» in every chip while the board loads or after it failed
    render(<StageChips value="SUBMITTED" onChange={vi.fn()} />, { wrapper: I18nTestProvider })
    expect(screen.getByRole('radio', { name: 'Надіслано' })).toBeInTheDocument()
    expect(screen.getByRole('radiogroup')).not.toHaveTextContent(/\d/)
  })

  it('clicking a chip selects that stage', async () => {
    // catches: a pointer tap that does not change the stage on touch devices
    const user = userEvent.setup()
    const onChange = renderChips('SUBMITTED')
    await user.click(screen.getByRole('radio', { name: /Відмова/ }))
    expect(onChange).toHaveBeenCalledWith('REJECTED')
  })
})
