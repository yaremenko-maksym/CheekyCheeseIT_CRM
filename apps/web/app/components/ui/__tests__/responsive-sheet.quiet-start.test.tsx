/** A sheet that appears under the hand that opened it: the press after it neither answers nor closes. */
import { createEvent, fireEvent, render, screen } from '@testing-library/react'
import userEvent, { PointerEventsCheckLevel } from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeviceClass } from '@/hooks/use-device-class'
import { QUIET_MS } from '@/hooks/use-quiet-start'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { ResponsiveSheet } from '../responsive-sheet'

let deviceClass: DeviceClass = 'mobile'
vi.mock('@/hooks/use-device-class', () => ({ useDeviceClass: () => deviceClass }))

const onOpenChange = vi.fn()
const onDelete = vi.fn()
let now = 0

async function open(quietStart?: boolean, side?: 'center') {
  render(
    <ResponsiveSheet open onOpenChange={onOpenChange} title="T" side={side} quietStart={quietStart}>
      <button type="button" onClick={onDelete}>
        Delete
      </button>
    </ResponsiveSheet>,
    { wrapper: I18nTestProvider },
  )
  const sheet = await screen.findByRole('dialog', { name: 'T' })
  // The frame that shows the sheet has passed.
  await new Promise((done) => requestAnimationFrame(done))
  const button = screen.getByRole('button', { name: 'Delete' })
  const user = userEvent.setup({ delay: null, pointerEventsCheck: PointerEventsCheckLevel.Never })
  const isEnterHeard = () => {
    const enter = createEvent.keyDown(button, { key: 'Enter' })
    fireEvent(button, enter)
    return !enter.defaultPrevented
  }
  return { sheet, button, user, isEnterHeard }
}

beforeAll(() => loadCatalog('uk'), 60_000)
beforeEach(() => {
  now = 10_000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
})
afterEach(() => {
  vi.restoreAllMocks()
  onOpenChange.mockClear()
  onDelete.mockClear()
})

describe.each([
  ['a phone', 'mobile', undefined],
  ['a side panel', 'desktop', undefined],
  ['a window', 'desktop', 'center'],
] as const)('on %s', (_name, device, side) => {
  beforeEach(() => {
    deviceClass = device
  })

  it('a quiet start hears no press for its first moments, then every one', async () => {
    const { sheet, button, user, isEnterHeard } = await open(true, side)
    expect(sheet).toHaveClass('quiet-start')
    now += QUIET_MS - 1
    await user.click(button)
    await user.click(document.body)
    expect(isEnterHeard()).toBe(false)
    expect(onDelete).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()

    now += 1
    expect(isEnterHeard()).toBe(true)
    await user.click(button)
    expect(onDelete).toHaveBeenCalledTimes(1)
    await user.click(document.body)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('without it the first press counts', async () => {
    const { sheet, button, user, isEnterHeard } = await open(undefined, side)
    expect(sheet).not.toHaveClass('quiet-start')
    expect(isEnterHeard()).toBe(true)
    await user.click(button)
    expect(onDelete).toHaveBeenCalledTimes(1)
    await user.click(document.body)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

it('Escape closes a sheet on a phone from the start', async () => {
  deviceClass = 'mobile'
  const { user } = await open(true)
  await user.keyboard('{Escape}')
  expect(onOpenChange).toHaveBeenCalledWith(false)
})
