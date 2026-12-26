/**
 * `HireConfirmDialog` (interviews spec §5 «Найнято», §9 dialog footers): the confirm before a first
 * move to «Найнято». Presentational: «Перемістити» calls `onConfirm`, «Скасувати» only closes.
 * Tablet/desktop: a Radix alert dialog. Phone: the bottom sheet (its popup is `role="dialog"`).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { DeviceClass } from '@/hooks/use-device-class'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

let device: DeviceClass = 'desktop'
vi.mock('@/hooks/use-device-class', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-device-class')>()
  return { ...actual, useDeviceClass: () => device }
})

import { HireConfirmDialog } from '../HireConfirmDialog'

const TITLE = 'Перемістити на стадію «Найнято»?'
const TEXT =
  'Буде створено проєкт, який чекатиме на рішення сеньйора. Картку можна буде повернути на стадію «Оффер», але створений проєкт залишиться.'

function setup(props: { seniorName?: string; pending?: boolean } = {}) {
  const onConfirm = vi.fn<() => void>()
  const onOpenChange = vi.fn<(open: boolean) => void>()
  render(
    <HireConfirmDialog
      open
      onOpenChange={onOpenChange}
      companyName="Atlas Freight"
      seniorName={props.seniorName}
      onConfirm={onConfirm}
      {...(props.pending === undefined ? {} : { pending: props.pending })}
    />,
    { wrapper: I18nTestProvider },
  )
  return { onConfirm, onOpenChange }
}

/** The value next to a key in the key-value grid. */
function valueOf(dialog: HTMLElement, key: string) {
  return within(dialog).getByText(key, { selector: 'dt' }).nextElementSibling?.textContent
}

const ROLE: Record<DeviceClass, 'alertdialog' | 'dialog'> = {
  desktop: 'alertdialog',
  tablet: 'alertdialog',
  mobile: 'dialog',
}

// The cold catalog compile can outlast the default 10 s hook timeout on a busy machine.
beforeAll(async () => {
  await loadCatalog('uk')
}, 30_000)

describe.each<DeviceClass>(['desktop', 'tablet', 'mobile'])('HireConfirmDialog (%s)', (cls) => {
  beforeEach(() => {
    device = cls
  })

  const dialog = () => screen.getByRole(ROLE[cls], { name: TITLE })

  it('shows the title, the warning text, Компанія and Стадія «Найнято»', () => {
    // catches: a confirm that hides the irreversible consequence or names the wrong company.
    setup({ seniorName: 'Андрій Кравчук' })
    expect(within(dialog()).getByText(TEXT)).toBeInTheDocument()
    expect(valueOf(dialog(), 'Компанія')).toBe('Atlas Freight')
    expect(valueOf(dialog(), 'Стадія')).toBe('Найнято')
  })

  it('shows Сеньйор only when given', () => {
    // catches: a SENIOR viewer seeing an empty «Сеньйор» row (the caller omits the name for them).
    setup({ seniorName: 'Андрій Кравчук' })
    expect(valueOf(dialog(), 'Сеньйор')).toBe('Андрій Кравчук')
  })

  it('omits the Сеньйор row without a senior name', () => {
    // catches: a «Сеньйор» key rendered with an empty value.
    setup()
    expect(within(dialog()).queryByText('Сеньйор', { selector: 'dt' })).toBeNull()
  })

  it('«Перемістити» calls onConfirm and does not report a dismiss', async () => {
    // catches: the primary auto-closing via onOpenChange(false), which the caller reads as «Скасувати»
    // and returns the card to its stage while the move is being sent.
    const { onConfirm, onOpenChange } = setup()
    const confirm = within(dialog()).getByRole('button', { name: 'Перемістити' })
    // not pending by default: neither busy nor marked disabled
    expect(confirm).not.toHaveAttribute('aria-busy')
    expect(confirm).not.toHaveAttribute('aria-disabled')
    await userEvent.click(confirm)
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('«Скасувати» calls onOpenChange(false) and not onConfirm', async () => {
    // catches: the dismiss button sending the move.
    const { onConfirm, onOpenChange } = setup()
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Скасувати' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('pending: both buttons are disabled and «Перемістити» keeps its label, busy', async () => {
    // catches: a double submit (two drafts, two approval requests) or a cancel mid-request.
    const { onConfirm, onOpenChange } = setup({ pending: true })
    const confirm = within(dialog()).getByRole('button', { name: 'Перемістити' })
    const cancel = within(dialog()).getByRole('button', { name: 'Скасувати' })
    expect(confirm).toHaveAttribute('aria-disabled', 'true')
    expect(confirm).toHaveAttribute('aria-busy', 'true')
    expect(cancel).toBeDisabled()
    await userEvent.click(confirm)
    await userEvent.click(cancel)
    await userEvent.keyboard('{Escape}')
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('orders the footer per spec §9', () => {
    // catches: the primary on the wrong side: tablet/desktop = secondary left, phone = primary on top.
    setup()
    const labels = within(dialog())
      .getAllByRole('button', { name: /^(Перемістити|Скасувати)$/ })
      .map((b) => b.textContent)
    expect(labels).toEqual(
      cls === 'mobile' ? ['Перемістити', 'Скасувати'] : ['Скасувати', 'Перемістити'],
    )
  })
})
