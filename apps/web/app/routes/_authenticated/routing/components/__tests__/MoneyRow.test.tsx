/* eslint-disable testing-library/no-node-access -- an icon has no role or label to query by */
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
    expect(screen.queryByRole('button', { name: 'Оплатити' }).querySelector('svg')).toBeNull()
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
      expect(track(date)).toHaveClass('basis-28')
      expect(type(date)).toHaveClass('@min-[552px]:basis-32')
    }
    expect(track('never')).toHaveClass('basis-15')
    expect(type('never')).toHaveClass('@min-[552px]:basis-28')
  })

  it('the row and its skeleton show the icon tile from the same list width, 640 px', () => {
    const { container } = row()
    const skeleton = render(<MoneyRowSkeleton />).container
    const grid = (root: HTMLElement) => root.querySelector('[data-slot="list-row-grid"]')!

    expect(grid(container)).toHaveClass('@min-[640px]:grid-cols-[36px_minmax(0,1fr)_max-content]')
    expect(grid(container).firstElementChild).toHaveClass('hidden', '@min-[640px]:flex')
    expect(grid(skeleton).className).toBe(grid(container).className)
    expect(grid(skeleton).firstElementChild).toHaveClass('hidden', '@min-[640px]:flex')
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
