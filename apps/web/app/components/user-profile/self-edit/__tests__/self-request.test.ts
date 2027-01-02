import { describe, expect, it } from 'vitest'
import type { UserProfileDto } from '@crm/shared'
import { buildUserDialogDefaults } from '@/components/users/user-dialog/form-defaults'
import { selfRequest } from '../self-request'

it.each([
  ['JUNIOR', 'techStack'],
  ['SENIOR', 'technicalRoles'],
])('%s without a stored %s and an empty field: nothing to send', (role, field) => {
  const user = { role, displayName: 'Ірина Лис', [field]: null } as unknown as UserProfileDto
  const value = buildUserDialogDefaults(user, { hrOnly: false })
  expect(selfRequest('work', value, user)).toEqual({ issues: {}, request: null })
})

describe('outer spaces in a stored value', () => {
  const WALLET = `0x${'a'.repeat(40)}`
  const IBAN = `UA${'1'.repeat(27)}`
  const person = (stored: object) =>
    ({
      role: 'JUNIOR',
      displayName: 'Ірина Лис',
      phone: null,
      ...stored,
    }) as unknown as UserProfileDto
  const CONTACTS = person({ displayName: ' Ірина Лис ', telegram: ' @iryna ' })
  const NO_TELEGRAM = person({ telegram: ' ' })
  const USDT = person({
    paymentMethod: 'USDT_ERC20',
    walletUsdtErc20: ` ${WALLET}`,
    walletUsdtLabel: ' ',
  })
  const BANK = person({
    role: 'DROP',
    paymentMethod: 'BANK_UAH_FOP',
    bankUahRecipient: ' Лис Ірина ',
    bankUahIban: `${IBAN} `,
    bankUahRnokpp: ' 1234567890',
    bankUahBankName: 'Банк ',
  })
  const request = (
    group: 'contacts' | 'requisites',
    user: UserProfileDto,
    typed: Partial<ReturnType<typeof buildUserDialogDefaults>> = {},
  ) => selfRequest(group, { ...buildUserDialogDefaults(user, { hrOnly: false }), ...typed }, user)

  it.each([
    ['the name and Telegram', 'contacts', CONTACTS],
    ['an empty Telegram', 'contacts', NO_TELEGRAM],
    ['the wallet', 'requisites', USDT],
    ['the bank details', 'requisites', BANK],
  ] as const)('%s: an untouched form sends nothing', (_, group, user) => {
    expect(request(group, user)).toEqual({ issues: {}, request: null })
  })

  it('one changed contact goes alone', () => {
    expect(request('contacts', CONTACTS, { telegram: ' iryna_new ' }).request).toEqual({
      path: '/users/me',
      body: { telegram: '@iryna_new' },
    })
  })

  it('a changed bank name goes with the other details, all without outer spaces', () => {
    expect(request('requisites', BANK, { bankUahBankName: ' Новий банк ' }).request).toEqual({
      path: '/users/me/requisites',
      body: {
        paymentMethod: 'BANK_UAH_FOP',
        bankUahRecipient: 'Лис Ірина',
        bankUahIban: IBAN,
        bankUahRnokpp: '1234567890',
        bankUahBankName: 'Новий банк',
      },
    })
  })
})
