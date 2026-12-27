/** Desktop «…» menu (§6.3, P11, A-4): one order, the primary money action first, key hints. */
import { useState } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { TransactionDto } from '@crm/shared'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { RowActionMenu, type RowActionHandlers } from '../RowActionButtons'

beforeAll(async () => {
  await loadCatalog('uk')
})

function tx(over: Partial<TransactionDto>): TransactionDto {
  return {
    id: 'tx-1',
    type: 'EXPENSE',
    status: 'PAID',
    amount: '10',
    currency: 'USD',
    senderId: null,
    receiverId: null,
    payoutRequestId: null,
    deletedAt: null,
    createdBy: 'other',
    receiptDocumentId: null,
    receiptExternalUrl: null,
    ...over,
  } as TransactionDto
}

function handlers(): Required<RowActionHandlers> {
  return {
    onValidate: vi.fn(),
    onInitiatePayout: vi.fn(),
    onOpenPayoutDetail: vi.fn(),
    onConfirmPayout: vi.fn(),
    onEdit: vi.fn(),
    onPaySalary: vi.fn(),
    onAddSalaryPart: vi.fn(),
    onSettleSeniorPayout: vi.fn(),
    onAdminEdit: vi.fn(),
    onDelete: vi.fn(),
    onRestore: vi.fn(),
    onAttachReceipt: vi.fn(),
    onEditManagerAttribution: vi.fn(),
  }
}

async function openMenu(t: TransactionDto, role: string, h: RowActionHandlers, onOpen = vi.fn()) {
  const user = userEvent.setup()
  render(
    <I18nTestProvider>
      <RowActionMenu tx={t} role={role} currentUserId="me" onOpen={onOpen} {...h} />
    </I18nTestProvider>,
  )
  await user.click(screen.getByRole('button', { name: 'Інші дії' }))
  return { user, onOpen }
}

const items = () => screen.getAllByTestId('row-menu-label').map((l) => l.textContent)

describe('RowActionMenu', () => {
  it('ADMIN pending salary: primary first, then part, open, receipt, edit, delete last', async () => {
    const h = handlers()
    const t = tx({ type: 'SALARY', status: 'PENDING' })
    const { user } = await openMenu(t, 'ADMIN', h)
    expect(items()).toEqual([
      'Розрахуватися',
      'Додати частину зарплати',
      'Відкрити',
      'Прикріпити чек',
      'Редагувати',
      'Видалити',
    ])
    // Key hints: A on the primary, Enter on «Відкрити», E on «Редагувати».
    const menu = screen.getAllByRole('menuitem')
    expect(menu[0]).toHaveTextContent('A')
    expect(menu[2]).toHaveTextContent('Enter')
    expect(menu[4]).toHaveTextContent('E')
    expect(screen.getAllByRole('separator')).toHaveLength(1)
    await user.click(menu[0]!)
    expect(h.onPaySalary).toHaveBeenCalledWith(t)
  })

  it('«Відкрити» opens the detail; the old row test ids survive on the items', async () => {
    const h = handlers()
    const t = tx({ type: 'SENIOR_INCOME', status: 'PENDING' })
    const { user, onOpen } = await openMenu(t, 'ADMIN', h)
    expect(screen.getByTestId('tx-row-validate-tx-1')).toBeInTheDocument()
    await user.click(screen.getByRole('menuitem', { name: /Відкрити/ }))
    expect(onOpen).toHaveBeenCalledWith(t)
  })

  it('closed with Escape: the focus goes back to its button', async () => {
    const { user } = await openMenu(tx({}), 'ADMIN', handlers())
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Інші дії' })).toHaveFocus())
  })

  it('a dialog opened from the menu gives the focus back to its button', async () => {
    const user = userEvent.setup()
    function Row() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <RowActionMenu
            tx={tx({})}
            role="ADMIN"
            currentUserId="me"
            {...handlers()}
            onOpen={() => setOpen(true)}
          />
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent aria-describedby={undefined}>
              <DialogTitle>Деталі</DialogTitle>
            </DialogContent>
          </Dialog>
        </>
      )
    }
    render(<Row />, { wrapper: I18nTestProvider })
    await user.click(screen.getByRole('button', { name: 'Інші дії' }))
    await user.click(screen.getByRole('menuitem', { name: /Відкрити/ }))
    await screen.findByRole('dialog', { name: 'Деталі' })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Інші дії' })).toHaveFocus())
  })

  it('a press on the menu or in it is not a press on the row it stands in', async () => {
    const onRow = vi.fn()
    const user = userEvent.setup()
    const h = handlers()
    render(
      <I18nTestProvider>
        <table>
          <tbody>
            <tr onClick={onRow}>
              <td>
                <RowActionMenu
                  tx={tx({})}
                  role="ADMIN"
                  currentUserId="me"
                  onOpen={vi.fn()}
                  {...h}
                />
              </td>
            </tr>
          </tbody>
        </table>
      </I18nTestProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'Інші дії' }))
    await user.click(screen.getByRole('menuitem', { name: /^Редагувати/ }))
    expect(h.onAdminEdit).toHaveBeenCalledOnce()
    expect(onRow).not.toHaveBeenCalled()
  })

  it('a row with no action of its own still offers «Відкрити» only', async () => {
    await openMenu(tx({}), 'SENIOR', handlers())
    expect(items()).toEqual(['Відкрити'])
  })
})

describe('RowActionMenu names (§7 Names)', () => {
  it('«…» is «Інші дії» with aria-haspopup="menu"; the menu is «Дії з транзакцією»', async () => {
    await openMenu(tx({ type: 'SALARY', status: 'PENDING' }), 'ADMIN', handlers())
    expect(screen.getByRole('button', { name: 'Інші дії' })).toHaveAttribute(
      'aria-haspopup',
      'menu',
    )
    expect(await screen.findByRole('menu', { name: 'Дії з транзакцією' })).toBeInTheDocument()
  })
})
