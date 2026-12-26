/** /finance and the edits (Task 1.3, slice 3): what the page itself wires up. */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import userEvent from '@testing-library/user-event'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { afterQuietStart } from '@/test/quiet-start'

const { env, apiGet } = vi.hoisted(() => ({
  env: { role: 'ADMIN', device: 'desktop', wide: false, rows: [] as object[] },
  apiGet: vi.fn(),
}))
vi.mock('@/hooks/use-device-class', async (orig) => ({
  ...(await orig<object>()),
  useDeviceClass: () => env.device,
}))
vi.mock('@/hooks/use-media-query', async (orig) => ({
  ...(await orig<object>()),
  useMediaQuery: () => env.wide,
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: { id: 'adm', role: env.role, displayName: 'Віктор' },
    isLoading: false,
  }),
}))
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<object>()),
  useNavigate: () => vi.fn(),
  useBlocker: () => ({ status: 'idle' }),
  useRouterState: () => '/finance',
  Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
  createFileRoute: () => (options: unknown) => ({ options, useSearch: () => ({}) }),
}))
vi.mock('@/lib/axios', () => ({ api: { get: apiGet } }))

import { resetCreateDrafts } from '../create-drafts'
import { editFormOf, type EditKind } from '../edit-request'
import { openEdit, resetEdits, sendEdit } from '../edit-writes'
import { resetRowWrites } from '../row-writes'
import { http, tx } from './draft-fixtures'
import { Route } from '../index'

const ROW = tx({ id: 'one', type: 'EXPENSE', amount: '7.00', notes: 'Перша' })
const OTHER = tx({ id: 'two', type: 'EXPENSE', amount: '8.00', notes: 'Друга' })

beforeAll(async () => {
  await loadCatalog('uk')
  Element.prototype.scrollIntoView = () => {}
})
beforeEach(() => {
  localStorage.clear()
  resetCreateDrafts()
  resetEdits()
  resetRowWrites()
  Object.assign(env, { role: 'ADMIN', device: 'desktop', wide: false, rows: [ROW, OTHER] })
  apiGet.mockReset().mockImplementation((url: string) =>
    Promise.resolve({
      data:
        url === '/transactions'
          ? env.rows
          : url.startsWith('/transactions/')
            ? env.rows.find((r) => url.endsWith((r as TransactionDto).id))
            : [],
    }),
  )
})

async function page() {
  const { component: Page } = (Route as unknown as { options: { component: React.ComponentType } })
    .options
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Page />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  await screen.findByTestId(env.device === 'desktop' ? 'tx-row-one' : 'finance-list-row')
}

/** An edit that was refused after its form closed. */
const refuse = (kind: EditKind, row: TransactionDto) =>
  act(async () => {
    await sendEdit('adm', {
      kind,
      tx: row,
      request: { notes: 'Нове' },
      form: { ...editFormOf(row), notes: 'Нове' },
      run: () => Promise.reject(http(400)),
      refresh: () => {},
      onSaved: () => {},
      onGone: () => {},
      isFirstSend: true,
    })
  })

const notes = () => screen.getByLabelText('Опис')

describe('«Відкрити» of the pill', () => {
  it.each([
    ['admin', 'admin-edit-save'],
    ['senior', 'edit-senior-income-resubmit'],
    ['receipt', 'attach-receipt-sheet-submit'],
  ] as const)('%s: opens the form that edit was sent from', async (kind, testId) => {
    await page()
    await refuse(
      kind,
      kind === 'senior'
        ? { ...ROW, type: 'SENIOR_INCOME', status: 'REJECTED', receiverId: 'adm' }
        : ROW,
    )
    act(() => openEdit('one'))
    expect(await screen.findByTestId(testId)).toBeInTheDocument()
  })

  it('brings back what was typed, and a closed form is not opened again by itself', async () => {
    await page()
    await refuse('admin', ROW)
    act(() => openEdit('one'))
    expect(await screen.findByLabelText('Опис')).toHaveValue('Нове')
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    fireEvent.click(await screen.findByTestId('edit-dirty-close-act'))
    await waitFor(() => expect(screen.queryByTestId('admin-edit-save')).not.toBeInTheDocument())
  })
})

describe('beside the docked form', () => {
  const editRow = async (id: string) => {
    const user = userEvent.setup()
    await user.click(screen.getByTestId(`tx-row-menu-${id}`))
    await user.click(await screen.findByTestId(`tx-row-admin-edit-${id}`))
  }
  beforeEach(() => {
    env.wide = true
  })

  it('another row takes the place of an untouched form', async () => {
    await page()
    await editRow('one')
    await waitFor(() => expect(notes()).toHaveValue('Перша'))
    await editRow('two')
    await waitFor(() => expect(notes()).toHaveValue('Друга'))
  })

  it('the row whose changed form is open: its form takes the focus, nothing is asked', async () => {
    await page()
    await editRow('one')
    await waitFor(() => expect(notes()).toHaveValue('Перша'))
    fireEvent.change(notes(), { target: { value: 'Правка' } })
    await editRow('one')
    await waitFor(() => expect(screen.getByTestId('admin-edit')).toHaveFocus())
    expect(screen.queryByTestId('edit-dirty-close')).not.toBeInTheDocument()
    expect(notes()).toHaveValue('Правка')
  })

  it('another edit of that row still asks', async () => {
    await page()
    await editRow('one')
    await waitFor(() => expect(notes()).toHaveValue('Перша'))
    fireEvent.change(notes(), { target: { value: 'Правка' } })
    const user = userEvent.setup()
    await user.click(screen.getByTestId('tx-row-menu-one'))
    await user.click(await screen.findByTestId('tx-row-attach-receipt-one'))
    expect(await screen.findByTestId('edit-dirty-close')).toBeInTheDocument()
  })

  it('a changed form asks first; staying keeps it as it was', async () => {
    await page()
    await editRow('one')
    await waitFor(() => expect(notes()).toHaveValue('Перша'))
    fireEvent.change(notes(), { target: { value: 'Правка' } })
    await editRow('two')
    const stay = await screen.findByTestId('edit-dirty-close-safe')
    await afterQuietStart()
    fireEvent.click(stay)
    expect(notes()).toHaveValue('Правка')
    await editRow('two')
    fireEvent.click(await screen.findByTestId('edit-dirty-close-act'))
    await waitFor(() => expect(notes()).toHaveValue('Друга'))
  })
})

describe('from the detail of a row', () => {
  const attach = async () => fireEvent.click(await screen.findByTestId('row-action-receipt'))
  const receipt = () => screen.findByTestId('attach-receipt-sheet-submit')

  it('«Прикріпити чек»: the form replaces the detail that lay over the list', async () => {
    await page()
    fireEvent.click(screen.getByTestId('tx-row-one'))
    expect(await screen.findByTestId('finance-detail-overlay')).toBeInTheDocument()
    await attach()
    expect(await receipt()).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await waitFor(() =>
      expect(screen.queryByTestId('attach-receipt-sheet-submit')).not.toBeInTheDocument(),
    )
    expect(screen.queryByTestId('finance-detail-overlay')).not.toBeInTheDocument()
  })

  it('the detail beside the list is back once the form closes', async () => {
    env.wide = true
    await page()
    fireEvent.click(screen.getByTestId('tx-row-one'))
    expect(await screen.findByTestId('finance-detail-docked')).toBeInTheDocument()
    await attach()
    expect(await receipt()).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(await screen.findByTestId('finance-detail-docked')).toBeInTheDocument()
  })

  it.each([
    ['tablet', 'row-action-receipt', 'attach-receipt-sheet-submit'],
    ['mobile', 'row-action-receipt', 'attach-receipt-sheet-submit'],
    ['tablet with a pane', 'row-action-receipt', 'attach-receipt-sheet-submit'],
    ['tablet', 'row-action-fix', 'edit-senior-income-resubmit'],
    ['tablet', 'row-action-edit', 'admin-edit-save'],
  ])('%s: %s opens %s', async (device, action, form) => {
    const isFix = action === 'row-action-fix'
    env.device = device.split(' ')[0]!
    env.wide = device.includes('pane')
    env.role = isFix ? 'SENIOR' : 'ADMIN'
    env.rows = [
      isFix ? { ...ROW, type: 'SENIOR_INCOME', status: 'REJECTED', receiverId: 'adm' } : ROW,
    ]
    await page()
    fireEvent.click(within(screen.getByTestId('finance-list-row')).getAllByRole('button')[0]!)
    fireEvent.click(await screen.findByTestId(action))
    expect(await screen.findByTestId(form)).toBeInTheDocument()
  })
})
