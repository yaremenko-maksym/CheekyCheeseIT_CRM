/** `KindPicker`: the pill, its picker per device, and what each kind says about itself. */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeviceClass } from '@/hooks/use-device-class'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const env = vi.hoisted(() => ({ device: 'mobile' as DeviceClass, fine: false }))
vi.mock('@/hooks/use-device-class', async (original) => ({
  ...(await original<object>()),
  useDeviceClass: () => env.device,
}))
vi.mock('@/hooks/use-media-query', async (orig) => ({
  ...(await orig<object>()),
  useMediaQuery: () => env.fine,
}))

import { KindPicker } from '../KindPicker'
import type { DialogTxType } from '../shared'

const ADMIN: DialogTxType[] = ['ADMIN_INCOME', 'EXPENSE', 'SALARY', 'MANAGER_PAYOUT']
const pill = () => screen.getByTestId('create-transaction-kind-trigger')
const option = (kind: string) => screen.getByTestId(`create-transaction-type-${kind}`)

function open(device: DeviceClass, fine: boolean, isAdmin = true) {
  Object.assign(env, { device, fine })
  const onSelectType = vi.fn()
  render(
    <KindPicker
      availableTypes={ADMIN}
      type="EXPENSE"
      onSelectType={onSelectType}
      isAdmin={isAdmin}
    />,
    { wrapper: I18nTestProvider },
  )
  fireEvent.click(pill())
  return onSelectType
}

beforeEach(async () => {
  await loadCatalog('uk')
})

describe.each([
  ['phone', 'mobile'],
  ['tablet', 'tablet'],
] as const)('KindPicker on a %s under a finger', (_name, device) => {
  it('the pill names the chosen kind', () => {
    open(device, false)
    expect(pill()).toHaveTextContent('Витрата')
    expect(pill()).toHaveAttribute('aria-label', 'Тип: Витрата')
  })

  it('every kind has its label and its subtitle, in 56 px rows', () => {
    open(device, false)
    for (const [kind, label, subtitle] of [
      ['admin_income', 'Дохід з проєкту', 'Дохід із власного проєкту'],
      ['expense', 'Витрата', 'Витрата компанії або спільна з менеджером'],
      ['salary', 'Зарплата', 'Зарплата співробітнику'],
      ['manager_payout', 'Виплата менеджеру', 'Виплата менеджеру з власних коштів'],
    ] as const) {
      expect(within(option(kind)).getByText(label)).toBeInTheDocument()
      expect(within(option(kind)).getByText(subtitle)).toBeInTheDocument()
      expect(option(kind)).toHaveClass('min-h-14')
    }
  })

  it('a MANAGER reads the expense as a project expense', () => {
    open(device, false, false)
    expect(within(option('expense')).getByText('Витрата за проєктом або без проєкту')).toBeVisible()
    expect(option('expense')).not.toHaveTextContent('спільна з менеджером')
  })

  it('picking another kind reports it and closes the picker', () => {
    const onSelectType = open(device, false)
    fireEvent.click(option('salary'))
    expect(onSelectType.mock.calls).toEqual([['SALARY']])
    expect(pill()).toBeInTheDocument()
  })

  it('picking the same kind again changes nothing', () => {
    const onSelectType = open(device, false)
    fireEvent.click(option('expense'))
    expect(onSelectType).not.toHaveBeenCalled()
  })
})

describe('KindPicker on a phone', () => {
  it('opens a picker sheet and marks the current kind', () => {
    open('mobile', false)
    const sheet = screen.getByRole('dialog', { name: 'Тип' })
    expect(within(sheet).getAllByRole('button', { current: true })).toEqual([option('expense')])
  })
})

describe('KindPicker under a mouse', () => {
  it('shows compact rows with their number keys and no subtitles', () => {
    open('desktop', true)
    const rows = screen.getAllByRole('option')
    expect(rows.map((row) => row.textContent)).toEqual([
      'Дохід з проєкту1',
      'Витрата2',
      'Зарплата3',
      'Виплата менеджеру4',
    ])
    expect(rows[0]).toHaveClass('h-9')
    expect(screen.queryByText('Зарплата співробітнику')).not.toBeInTheDocument()
  })

  it('a number key picks its row; a number without a row does nothing', () => {
    const onSelectType = open('desktop', true)
    fireEvent.keyDown(screen.getByRole('listbox'), { key: '9' })
    expect(onSelectType).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('listbox'), { key: '4' })
    expect(onSelectType.mock.calls).toEqual([['MANAGER_PAYOUT']])
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })
})
