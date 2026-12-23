/** /admin/contracts: one row per contract target role, in schema order. ADMIN never signs one. */
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ContractTemplateRow } from '@crm/shared'
import { loadCatalog } from '@/test/i18n'
import { expectRoutePendingPhases } from '@/test/route-pending'
import { api, refused, renderAt, row } from './contracts-harness'

vi.mock('@/lib/axios', async () => ({ api: (await import('./contracts-harness')).api }))

import { Route } from '../contracts.index'

const show = (width: number) =>
  renderAt('/admin/contracts', width, {
    list: Route.options.component!,
    editor: () => <p>editor</p>,
  })
const rows = () => screen.getAllByTestId(/^contract-template-row-/)

const TEMPLATES: ContractTemplateRow[] = [
  row({ id: 'old', version: 2, isActive: false }),
  row({ version: 4 }),
  row({ id: 'hr', targetRole: 'HR', version: 2, createdAt: '2026-10-03T10:00:00.000Z' }),
]

beforeEach(async () => {
  await loadCatalog('uk')
  api.get.mockReset().mockResolvedValue({ data: TEMPLATES })
})

describe('/admin/contracts', () => {
  it('is a table from 640 px: every role, its active version, date, status and one action', async () => {
    await show(640)

    await screen.findByRole('table')
    expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
      'Роль',
      'Версія',
      'Оновлено',
      'Статус',
      'Дії',
    ])
    expect(
      rows().map((tr) =>
        [within(tr).getByRole('rowheader'), ...within(tr).getAllByRole('cell')].map(
          (cell) => cell.textContent,
        ),
      ),
    ).toEqual([
      ['HR', '2', '03.10.2026', 'Активний', 'ВідкритиHR'],
      ['Сеньйор', '4', '12.11.2026', 'Активний', 'ВідкритиСеньйор'],
      ['Джуніор', '', '', 'Не налаштовано', 'НалаштуватиДжуніор'],
      ['Дроп', '', '', 'Не налаштовано', 'НалаштуватиДроп'],
      ['Менеджер', '', '', 'Не налаштовано', 'НалаштуватиМенеджер'],
    ])
    expect(within(rows()[1]!).getByRole('link')).toHaveAttribute('href', '/admin/contracts/senior')
    expect(api.get).toHaveBeenCalledExactlyOnceWith('/contracts/templates')
  })

  it('is a list of rows on the phone, each row one link', async () => {
    const { router } = await show(375)

    await screen.findByText('Активний', { selector: 'li:first-child span' })
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(rows().map((item) => item.textContent)).toEqual([
      'HRВерсія 2, 03.10.2026Активний',
      'СеньйорВерсія 4, 12.11.2026Активний',
      'ДжуніорНалаштуватиНе налаштовано',
      'ДропНалаштуватиНе налаштовано',
      'МенеджерНалаштуватиНе налаштовано',
    ])
    await userEvent.setup().click(screen.getByTestId('contract-template-edit-manager'))
    expect(await screen.findByText('editor')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/admin/contracts/manager')
  })

  it('names itself while it loads, with no skeleton before the pending delay', async () => {
    api.get.mockReturnValue(new Promise(() => {}))
    await show(1024)

    expect(screen.getByRole('heading', { level: 2, name: 'Шаблони договорів' })).toBeInTheDocument()
    await expectRoutePendingPhases()
    expect(screen.queryByTestId(/^contract-template-row-/)).not.toBeInTheDocument()
  })

  it('a failed load says so instead of «Не налаштовано», and can be repeated', async () => {
    api.get.mockRejectedValueOnce(refused(500))
    await show(1024)

    expect(await screen.findByRole('alert')).toHaveTextContent('Не вдалося завантажити шаблони')
    expect(screen.queryByText('Не налаштовано')).not.toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Спробувати ще' }))
    expect(await screen.findByRole('table')).toBeInTheDocument()
  })
})
