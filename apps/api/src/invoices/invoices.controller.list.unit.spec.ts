/** Backlog 94: the normal path of `GET /api/invoices`, which no unit test ran. */
import '../test/__test-helpers__/stub-heavy-packages'
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { InvoicesController } from './invoices.controller'
import type { InvoicesService } from './invoices.service'

const CALLER = { id: 'caller-1', role: 'ADMIN' } as SessionUser

describe('InvoicesController.list, normal path', () => {
  it.each([
    ['both filters', 'SIGNED', 'SALARY', { status: 'SIGNED', type: 'SALARY' }],
    ['an empty query value means no filter', '', '', {}],
  ])('%s', async (_name, status, type, filters) => {
    const invoices = [{ id: 'invoice-1' }]
    const listInvoices = vi.fn(async () => invoices)
    const ctrl = new InvoicesController({ listInvoices } as unknown as InvoicesService)
    await expect(ctrl.list(CALLER, status, type)).resolves.toBe(invoices)
    expect(listInvoices.mock.calls).toEqual([[CALLER, filters]])
  })
})
