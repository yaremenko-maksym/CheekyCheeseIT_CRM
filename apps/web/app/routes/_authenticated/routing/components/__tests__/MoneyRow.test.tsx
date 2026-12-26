/* eslint-disable testing-library/no-node-access, testing-library/no-container -- an icon and a placeholder have no role or label to query by */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Wallet } from 'lucide-react'
import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import type { DeviceClass } from '@/hooks/use-device-class'

const device = vi.hoisted(() => ({ value: 'desktop' as DeviceClass }))
vi.mock('@/hooks/use-device-class', () => ({ useDeviceClass: () => device.value }))

import { MoneyRow, MoneyRowSkeleton } from '../MoneyRow'

const run = vi.fn()
const row = (over: Partial<TransactionDto> = {}, withAction = true, project?: string) =>
  render(
    <ul>
      <MoneyRow
        tx={{
          type: 'SALARY',
          status: 'PENDING',
          amount: '1200',
          currency: 'USD',
          projectName: null,
          ...over,
        }}
        title="Ігор Сидоренко"
        name="Ігор Сидоренко"
        project={project ?? 'Альфа'}
        date="01.06.26"
        action={withAction ? { label: 'Оплатити', icon: Wallet, testId: 'pay', run } : undefined}
        testId="row"
        statusTestId="status"
      />
    </ul>,
    { wrapper: I18nTestProvider },
  )
const text = (testId: string) => screen.getByTestId(testId).textContent.replace(/\s/g, ' ')

beforeEach(async () => {
  await loadCatalog('uk')
  device.value = 'desktop'
  run.mockReset()
})

describe('MoneyRow', () => {
  it('says who, how much, which kind, project, date and status', () => {
    row()
    expect(text('row')).toBe(
      'Ігор Сидоренко1 200,00 USDЗарплатаАльфа01.06.26Очікує валідаціїОплатити',
    )
    expect(screen.getByTestId('status')).toHaveTextContent('Очікує валідації')
    // The label alone: with an icon the longest one is cut.
    expect(screen.getByRole('button', { name: 'Оплатити' }).children).toHaveLength(0)
  })

  it.each([
    ['Альфа', 'Ігор Сидоренко, Зарплата, Альфа, 1 200,00 USD, Очікує валідації'],
    // The title may be the project itself: it is not said twice.
    ['', 'Ігор Сидоренко, Зарплата, 1 200,00 USD, Очікує валідації'],
  ])('a screen reader hears the row as one name (project "%s")', (project, name) => {
    row({ projectName: 'Альфа' }, true, project)
    expect(screen.getByRole('listitem').getAttribute('aria-label')?.replace(/\s/g, ' ')).toBe(name)
  })

  it('a row without a project keeps the track of its list; a list without projects has a narrower one', () => {
    const common = { title: 'x', name: 'x', testId: 'row', statusTestId: 'status' }
    const tx = {
      type: 'SALARY',
      status: 'PENDING',
      amount: '1',
      currency: 'USD',
      projectName: null,
    } as const
    render(
      <ul>
        <MoneyRow {...common} tx={tx} date="with" project="Альфа" />
        <MoneyRow {...common} tx={tx} date="none" project={null} />
        <MoneyRow {...common} tx={tx} date="never" />
      </ul>,
      { wrapper: I18nTestProvider },
    )

    const track = (date: string) => screen.getByText(date).parentElement

    const type = (date: string) => track(date)!.previousElementSibling
    for (const date of ['with', 'none']) {
      expect(track(date)).toHaveClass('basis-28', '@min-[540px]:flex')
      expect(type(date)).toHaveClass('@min-[540px]:basis-32')
    }
    expect(track('never')).toHaveClass('basis-15', '@min-[552px]:flex')
    expect(type('never')).toHaveClass('@min-[552px]:basis-28')
  })

  it('the tile of the row and of its skeleton measure one box, as wide as the list', () => {
    const list = row().container.firstElementChild!
    const box = render(<MoneyRowSkeleton />).container
    const grid = (root: Element) => root.querySelector('[data-slot="list-row-grid"]')!
    const tile = (root: Element) => grid(root).firstElementChild!

    for (const root of [list, box]) {
      expect(tile(root)).toHaveClass('hidden', '@min-[640px]:flex')
      // The width in the class is the width of the nearest container, not of the list.
      expect(tile(root).closest('.\\@container')).toBe(root.firstElementChild)
    }
    expect(grid(box).className).toBe(grid(list).className)
  })

  it('narrow list: the date has its own line, and the skeleton has that line too', () => {
    row()
    const own = '@max-[540px]:order-2'
    expect(screen.getByText('01.06.26')).toHaveClass(own, 'tabular-nums')

    const { container } = render(<MoneyRowSkeleton />)
    const lines = container.querySelector('.flex-wrap')!.children
    expect(lines).toHaveLength(2)
    expect(lines[1]).toHaveClass(own)
  })

  it('the grey row has two lines of facts where a loaded one with a project does', () => {
    const second = (root: Element) => root.querySelector('.flex-wrap')!.children[1]
    const bar = 'sm:@min-[540px]:@max-[720px]:basis-full'
    expect(second(render(<MoneyRowSkeleton />).container)).toHaveClass(bar)
    expect(second(render(<MoneyRowSkeleton short />).container)).not.toHaveClass(bar)
  })

  it('only the long old status may break into lines', () => {
    row({ status: 'PENDING_CASH_CONFIRM' })
    expect(screen.getByTestId('status')).toHaveClass('whitespace-normal')
    expect(screen.getByTestId('status').parentElement).not.toHaveClass('h-5')
    expect(screen.getByTestId('status').parentElement).toHaveClass('min-h-5')
    expect(screen.getByTestId('status').parentElement).toHaveClass('@max-[540px]:shrink')
  })

  it('the status shares the cell of line 2, so a wide amount takes no room from it', () => {
    const grid = row().container.querySelector('[data-slot="list-row-grid"]')!
    expect(grid).toHaveClass(
      "[grid-template-areas:'title_amount'_'line2_line2']",
      "@max-[320px]:[grid-template-areas:'title_title'_'amount_amount'_'line2_line2']",
    )
    expect(grid.querySelector('[class*="grid-area:amount"]')).toHaveClass(
      'font-semibold',
      '@max-[320px]:text-left',
    )
    const cell = grid.querySelector('[class~="[grid-area:line2]"]')!
    expect(cell).toHaveClass('items-start')
    expect(cell.children).toHaveLength(2)
    expect(cell.firstElementChild).toHaveClass('min-w-0', 'flex-1', 'items-start')
    expect(cell.lastElementChild).toContainElement(screen.getByTestId('status'))
    expect(cell.lastElementChild).toHaveClass('shrink-0', 'justify-self-end')
  })

  it('narrow list: the status stands beside the date at the end of the row, and keeps its width', () => {
    row()
    const status = screen.getByTestId('status').parentElement
    expect(status).toHaveClass('@max-[540px]:order-2', '@max-[540px]:ml-auto')
    expect(status).not.toHaveClass('@max-[540px]:shrink')
  })

  it('every other status keeps the height of its line', () => {
    row()
    expect(screen.getByTestId('status')).not.toHaveClass('whitespace-normal')
    expect(screen.getByTestId('status').parentElement).toHaveClass('h-5')
  })

  it.each<[TransactionDto['type'], string]>([
    ['SALARY', 'lucide-banknote'],
    ['PAYOUT', 'lucide-wallet'],
    ['EXPENSE', 'lucide-arrow-left-right'],
  ])('%s has its own icon', (type, icon) => {
    row({ type }, false)
    const icons = screen.getByRole('listitem').querySelectorAll('svg')
    expect(icons).toHaveLength(1)
    expect(icons[0]).toHaveClass(icon)
  })

  it('is a row the focus can move to when a payment takes the row before it away', () => {
    row()
    expect(screen.getByRole('listitem')).toHaveAttribute('data-list-row')
  })

  it('the status has its colour', () => {
    row()
    expect(screen.getByTestId('status')).toHaveClass('text-amber-400')
  })

  it.each<DeviceClass>(['tablet', 'desktop'])('%s: the action is a button', async (value) => {
    device.value = value
    row()
    await userEvent.click(screen.getByRole('button', { name: 'Оплатити' }))
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('phone: the same action in a menu that names the row', async () => {
    device.value = 'mobile'
    row()
    expect(screen.queryByRole('button', { name: 'Оплатити' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Дії: Ігор Сидоренко' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Оплатити' }))
    expect(run).toHaveBeenCalledTimes(1)
  })

  it.each<DeviceClass>(['mobile', 'desktop'])('%s: no action, no control', (value) => {
    device.value = value
    row({}, false)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})
