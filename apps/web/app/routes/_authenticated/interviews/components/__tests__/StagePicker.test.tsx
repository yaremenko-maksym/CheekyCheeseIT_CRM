/**
 * `StagePicker` (interviews spec §5 stage list, §9 dialog footers): the presentational stage list
 * the menu, the detail and the desktop drop open. It never sends a move: it calls `onPick`.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { InterviewStage } from '@crm/shared'
import type { DeviceClass } from '@/hooks/use-device-class'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

let device: DeviceClass = 'desktop'
vi.mock('@/hooks/use-device-class', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-device-class')>()
  return { ...actual, useDeviceClass: () => device }
})

import { StagePicker } from '../StagePicker'

const UK_LABELS = [
  'Надіслано',
  'HR-скринінг',
  'Англійська',
  'Технічна',
  'Фінальна',
  'З клієнтом',
  'Оффер',
  'Найнято',
  'Відмова',
]

function setup(current: InterviewStage = 'TECH_INTERVIEW', companyName?: string) {
  const onPick = vi.fn<(stage: InterviewStage) => void>()
  const onOpenChange = vi.fn<(open: boolean) => void>()
  render(
    <StagePicker
      open
      onOpenChange={onOpenChange}
      current={current}
      onPick={onPick}
      companyName={companyName}
    />,
    {
      wrapper: I18nTestProvider,
    },
  )
  return { onPick, onOpenChange }
}

function stageList() {
  return within(screen.getByRole('dialog')).getByRole('list')
}

// The cold catalog compile can outlast the default 10 s hook timeout on a busy machine.
beforeAll(async () => {
  await loadCatalog('uk')
}, 30_000)

describe.each<DeviceClass>(['desktop', 'mobile'])('StagePicker (%s)', (cls) => {
  beforeEach(() => {
    device = cls
  })

  it('names the card being moved under the title when companyName is given', () => {
    // catches: the company line from the frames missing, so the user cannot see which card the picker moves.
    setup('TECH_INTERVIEW', 'Northwind Pay')
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription('Northwind Pay')
  })

  it('has no description without companyName', () => {
    // catches: an empty description node read out as a blank line by a screen reader.
    setup()
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription('')
  })

  it('titles the dialog «Перемістити на стадію»', () => {
    // catches: a picker without an accessible name, so a screen reader announces a bare "dialog".
    setup()
    expect(screen.getByRole('dialog', { name: 'Перемістити на стадію' })).toBeInTheDocument()
  })

  it('lists all 10 stages in ALL_STAGES order, ARCHIVED last', () => {
    // catches: a hand-written subset (the frames draw nine) that drops ARCHIVED or reorders stages.
    setup()
    const rows = within(stageList()).getAllByRole('button')
    expect(rows).toHaveLength(10)
    UK_LABELS.forEach((label, i) => expect(rows[i]).toHaveTextContent(label))
    expect(rows[9]).not.toHaveTextContent('зараз')
  })

  it('marks only the current stage with «зараз» and aria-current', () => {
    // catches: the marker on the wrong row, or a visual-only marker a screen reader cannot hear.
    setup('TECH_INTERVIEW')
    const rows = within(stageList()).getAllByRole('button')
    const marked = rows.filter((row) => row.getAttribute('aria-current') === 'true')
    expect(marked).toHaveLength(1)
    expect(marked[0]).toHaveTextContent('Технічна')
    expect(marked[0]).toHaveTextContent('зараз')
    expect(rows.filter((row) => row.textContent?.includes('зараз'))).toHaveLength(1)
  })

  it('starts focus on the current row', () => {
    // catches: focus landing on the first row or the close control, so Enter picks the wrong stage.
    setup('FINAL_INTERVIEW')
    expect(screen.getByRole('button', { current: true })).toHaveFocus()
  })

  it('picking another stage calls onPick with it once and closes', async () => {
    // catches: a picker that stays open after a pick, or reports the pick twice (two moves sent).
    const { onPick, onOpenChange } = setup('TECH_INTERVIEW')
    await userEvent.click(within(stageList()).getByRole('button', { name: /Найнято/ }))
    expect(onPick).toHaveBeenCalledTimes(1)
    expect(onPick).toHaveBeenCalledWith('HIRED')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('picking the current stage only closes', async () => {
    // catches: a no-op move to the same stage being sent to the API.
    const { onPick, onOpenChange } = setup('TECH_INTERVIEW')
    await userEvent.click(screen.getByRole('button', { current: true }))
    expect(onPick).not.toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('«Скасувати» closes without onPick', async () => {
    // catches: the dismiss button reporting a pick, or not closing the picker.
    const { onPick, onOpenChange } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(onPick).not.toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('keyboard: Enter on a focused row picks it', async () => {
    // catches: rows built from non-button elements that a keyboard user cannot activate.
    const { onPick } = setup('TECH_INTERVIEW')
    within(stageList())
      .getByRole('button', { name: /Відмова/ })
      .focus()
    await userEvent.keyboard('{Enter}')
    expect(onPick).toHaveBeenCalledWith('REJECTED')
  })
})
