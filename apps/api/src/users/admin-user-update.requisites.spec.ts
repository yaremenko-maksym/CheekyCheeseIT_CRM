/**
 * `AdminUserUpdateService.updateRequisites`: the exact column set it writes. The chosen method's
 * fields are written (a missing one as `null`, never `undefined`), the other method's are cleared.
 */
import { describe, expect, it, vi } from 'vitest'
import { AdminUserUpdateService } from './admin-user-update.service'

function harness(rows: unknown[] = [{ id: 'u-1' }]) {
  const set = vi.fn((_values: Record<string, unknown>) => ({
    where: () => ({ returning: async () => rows }),
  }))
  const db = { db: { update: vi.fn(() => ({ set })) } }
  const svc = new AdminUserUpdateService(db as never, {} as never)
  return { svc, set }
}

const USDT = { walletUsdtErc20: '0xabc', walletUsdtLabel: 'main' }
const BANK = {
  bankUahRecipient: 'R',
  bankUahIban: 'UA00',
  bankUahRnokpp: '123',
  bankUahBankName: 'B',
}
const nulls = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.keys(o).map((k) => [k, null]))

describe('AdminUserUpdateService.updateRequisites', () => {
  it('USDT: the wallet is written, the bank fields are cleared', async () => {
    const h = harness()
    await h.svc.updateRequisites('u-1', { paymentMethod: 'USDT_ERC20', ...USDT, ...BANK } as never)
    expect(h.set.mock.calls[0]![0]).toStrictEqual({
      paymentMethod: 'USDT_ERC20',
      updatedAt: expect.any(Date),
      ...USDT,
      ...nulls(BANK),
    })
  })

  it('USDT without a wallet: the wallet fields are null, not undefined', async () => {
    const h = harness()
    await h.svc.updateRequisites('u-1', { paymentMethod: 'USDT_ERC20' } as never)
    expect(h.set.mock.calls[0]![0]).toStrictEqual({
      paymentMethod: 'USDT_ERC20',
      updatedAt: expect.any(Date),
      ...nulls(USDT),
      ...nulls(BANK),
    })
  })

  it('bank: the bank fields are written, the wallet is cleared', async () => {
    const h = harness()
    await h.svc.updateRequisites('u-1', {
      paymentMethod: 'BANK_UAH_FOP',
      ...BANK,
      ...USDT,
    } as never)
    expect(h.set.mock.calls[0]![0]).toStrictEqual({
      paymentMethod: 'BANK_UAH_FOP',
      updatedAt: expect.any(Date),
      ...BANK,
      ...nulls(USDT),
    })
  })

  it('bank without details: the bank fields are null, not undefined', async () => {
    const h = harness()
    await h.svc.updateRequisites('u-1', { paymentMethod: 'BANK_UAH_FOP' } as never)
    expect(h.set.mock.calls[0]![0]).toStrictEqual({
      paymentMethod: 'BANK_UAH_FOP',
      updatedAt: expect.any(Date),
      ...nulls(BANK),
      ...nulls(USDT),
    })
  })

  it('no such user: 404 USER_NOT_FOUND', async () => {
    const h = harness([])
    await expect(
      h.svc.updateRequisites('u-1', { paymentMethod: 'USDT_ERC20' } as never),
    ).rejects.toMatchObject({ status: 404 })
  })
})
