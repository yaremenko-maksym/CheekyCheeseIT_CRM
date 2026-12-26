/** Payout details are compared with what the form was opened with, right before they go out. */
import { beforeEach, expect, it, vi } from 'vitest'
import type { UserProfileDto } from '@crm/shared'
import {
  assertSamePayout,
  carriesPayout,
  PAYOUT_FIELDS,
  PayoutMovedError,
  PayoutNotCheckedError,
} from '../payout-check'

const http = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({ api: http }))

const OPENED = { id: 'u1', paymentMethod: 'USDT_ERC20', walletUsdtErc20: '0x1' } as UserProfileDto
const answer = (over: object) =>
  http.get.mockResolvedValue({ data: { user: { ...OPENED, ...over } } })

beforeEach(() => {
  http.get.mockReset()
})

it('the same details pass; no value and an empty one are the same', async () => {
  answer({ walletUsdtLabel: '', bankUahIban: null, displayName: 'Інше імʼя' })
  await expect(assertSamePayout('/users/u1', OPENED)).resolves.toBeUndefined()
  expect(http.get).toHaveBeenCalledExactlyOnceWith('/users/u1')
})

it.each(PAYOUT_FIELDS)(
  'a changed %s is a change, and carries what is stored now',
  async (field) => {
    answer({ [field]: 'other' })
    const error = await assertSamePayout('/users/u1', OPENED).catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(PayoutMovedError)
    expect((error as PayoutMovedError).now).toHaveProperty(field, 'other')
  },
)

it.each([
  ['a failed read', () => http.get.mockRejectedValue(new Error('offline'))],
  ['the details of another person', () => answer({ id: 'u2' })],
])('%s checks nothing', async (_, given) => {
  given()
  await expect(assertSamePayout('/users/u1', OPENED)).rejects.toBeInstanceOf(PayoutNotCheckedError)
})

it('only a request with a payout field carries the payout', () => {
  expect(carriesPayout({})).toBe(false)
  expect(carriesPayout({ bankUahBankName: null })).toBe(true)
})
