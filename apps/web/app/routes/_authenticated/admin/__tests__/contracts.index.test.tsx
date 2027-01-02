/** /admin/contracts: one row per role that signs a contract. ADMIN and MANAGER never sign one. */
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ContractTemplateRow } from '@crm/shared'
import { loadCatalog } from '@/test/i18n'
import { expectRoutePendingPhases } from '@/test/route-pending'
import { api, noAnswer, refused, renderAt, row, setOnline } from './contracts-harness'

vi.mock('@/lib/axios', async () => ({ api: (await import('./contracts-harness')).api }))

import { Route } from '../contracts.index'

const show = (width: number) =>
  renderAt('/admin/contracts', width, {
    list: Route.options.component!,
    editor: () => <p>editor</p>,
  })
const IDS = ['hr', 'senior', 'junior', 'drop']
const rows = () => screen.getAllByTestId(/^contract-template-row-/)

const TEMPLATES: ContractTemplateRow[] = [
  row({ id: 'old', version: 2, isActive: false }),
  row({ version: 4 }),
  row({ id: 'hr', targetRole: 'HR', version: 2, createdAt: '2026-10-03T10:00:00.000Z' }),
  row({ id: 'hr-old', targetRole: 'HR', version: 1, isActive: false }),
  // Saved once, but a MANAGER signs no contract: no row.
  row({ id: 'manager', targetRole: 'MANAGER' }),
]

beforeEach(async () => {
  await loadCatalog('uk')
  api.get.mockReset().mockResolvedValue({ data: TEMPLATES })
})

afterEach(() => setOnline(true))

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
    ])
    expect(screen.queryByText('Менеджер')).not.toBeInTheDocument()
    IDS.forEach((id, index) => {
      expect(rows()[index]).toHaveAttribute('data-testid', `contract-template-row-${id}`)
      expect(within(rows()[index]!).getByTestId(`contract-template-edit-${id}`)).toHaveAttribute(
        'href',
        `/admin/contracts/${id}`,
      )
    })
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
    ])
    expect(rows().map((item) => item.getAttribute('data-testid'))).toEqual(
      IDS.map((id) => `contract-template-row-${id}`),
    )
    await userEvent.setup().click(screen.getByTestId('contract-template-edit-drop'))
    expect(await screen.findByText('editor')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/admin/contracts/drop')
  })

  it('names itself while it loads, with no skeleton before the pending delay', async () => {
    api.get.mockReturnValue(new Promise(() => {}))
    await show(1024)

    // The bar of the shell shows the section on a phone.
    expect(screen.getByRole('heading', { level: 2, name: 'Шаблони договорів' })).toHaveClass(
      'max-sm:sr-only',
    )
    await expectRoutePendingPhases()
    // As many rows as there will be, so nothing under them moves.
    expect(screen.getAllByTestId('contract-templates-loading-row')).toHaveLength(4)
    expect(screen.getByRole('status', { name: 'Завантаження' })).toBeInTheDocument()
    expect(screen.queryByTestId(/^contract-template-row-/)).not.toBeInTheDocument()
  })

  it('a failed load says so instead of «Не налаштовано», and can be repeated', async () => {
    api.get.mockRejectedValueOnce(refused(500))
    await show(1024)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Не вдалося завантажити шаблони')
    // The connection is there, so it is not blamed.
    expect(alert).toHaveTextContent('Спробуйте ще раз трохи пізніше.')
    expect(alert).not.toHaveTextContent('з’єднання')
    expect(screen.queryByText('Не налаштовано')).not.toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByRole('table')).toBeInTheDocument()
  })

  it('a failed refresh keeps the rows, says that they are old, and offers another try', async () => {
    const { client } = await show(1024)
    await screen.findByRole('table')
    api.get.mockRejectedValue(refused(500))
    await act(() => client.refetchQueries({ queryKey: ['contract-templates-all'] }))
    expect(client.getQueryState(['contract-templates-all'])?.status).toBe('error')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Не вдалося оновити. Показано дані, завантажені раніше.',
    )
    expect(screen.getByRole('table')).toBeInTheDocument()

    api.get.mockResolvedValue({ data: [row({ version: 7 })] })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByText('7')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })

  it('opened offline says it could not load, and loads when the connection returns', async () => {
    setOnline(false)
    api.get.mockRejectedValue(noAnswer())
    await show(1024)
    expect(await screen.findByTestId('load-failed')).toBeInTheDocument()
    expect(screen.queryByText('Не налаштовано')).not.toBeInTheDocument()

    api.get.mockResolvedValue({ data: TEMPLATES })
    act(() => setOnline(true))
    expect(await screen.findByRole('table')).toBeInTheDocument()
  })
})

it('says what a new version changes, and what it does not', async () => {
  await show(1024)
  expect(
    screen.getByText(
      'Один активний шаблон на роль. Нову версію отримають контракти, створені після публікації. Уже підготовлені контракти зберігають свій текст.',
    ),
  ).toBeInTheDocument()
})

it('another try keeps the failure on the screen with its button busy', async () => {
  api.get.mockRejectedValueOnce(refused(500))
  await show(1024)
  const retry = await screen.findByRole('button', { name: 'Повторити' })
  api.get.mockReturnValue(new Promise(() => {}))
  act(() => retry.focus())
  await userEvent.setup().click(retry)
  await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
  expect(screen.getByTestId('load-failed')).toBeInTheDocument()
  expect(retry).toHaveFocus()
})

it('a load that failed offline names the connection', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  api.get.mockRejectedValue(noAnswer())
  await show(1024)
  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent('Перевірте з’єднання і спробуйте ще раз.')
  expect(alert).not.toHaveTextContent('трохи пізніше')
  online.mockRestore()
})
