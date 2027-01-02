/** What blocks the user form and what it sends (slice 4b): requests, create steps, money changes. */
import { beforeEach, describe, expect, it } from 'vitest'
import { i18n } from '@lingui/core'
import type { UserProfileDto } from '@crm/shared'
import { translateZodCode } from '@/lib/axios-utils'
import { loadCatalog } from '@/test/i18n'
import { firstBrokenStep, issuesUpTo } from '../create-steps'
import { buildUserDialogDefaults } from '../form-defaults'
import { moneyChanges, type MoneyChange } from '../money-changes'
import { createRequest, editRequest, mergeEdits, type UserFormValue } from '../requests'

const HR = '11111111-1111-4111-8111-111111111111'
const TEAM = '22222222-2222-4222-8222-222222222222'
const WALLET = `0x${'a'.repeat(40)}`
const IBAN = `UA${'1'.repeat(27)}`
const RATES = { usdUah: '40', usdtUah: '40', eurUah: '44', date: '20261222' }

beforeEach(() => loadCatalog('uk'))

const filled = (over: Partial<UserFormValue> = {}): UserFormValue => ({
  ...buildUserDialogDefaults(null, { hrOnly: false }),
  email: 'daryna@example.com',
  displayName: 'Дарина Ярошенко',
  legalFullName: 'Ярошенко Дарина Іванівна',
  monthlySalary: '1000',
  bankUahRecipient: 'Ярошенко Дарина',
  bankUahIban: IBAN,
  bankUahRnokpp: '1234567890',
  walletUsdtErc20: WALLET,
  technicalRoles: ['BACKEND_ENGINEER'] as unknown as UserFormValue['technicalRoles'],
  ...over,
})
const create = (over: Partial<UserFormValue> = {}, hrIds = [HR], managerViewer = false) =>
  createRequest(filled(over), { hrIds, exchangeRates: RATES, managerViewer })

describe('createRequest', () => {
  it.each(['JUNIOR', 'HR', 'SENIOR'] as const)('%s: a filled form is a user request', (role) => {
    const { issues, request } = create({ role })
    expect(issues).toEqual({})
    expect(request).toMatchObject({ kind: 'user', body: { role, email: 'daryna@example.com' } })
  })

  it('DROP: a filled form is a drop request with his HR', () => {
    expect(create({ role: 'DROP' }).request).toMatchObject({ kind: 'drop', body: { hrIds: [HR] } })
  })

  it('names every empty required field of a new JUNIOR at once', () => {
    const { issues, request } = createRequest(buildUserDialogDefaults(null, { hrOnly: false }), {
      hrIds: [],
      exchangeRates: RATES,
      managerViewer: false,
    })
    expect(request).toBeNull()
    expect(issues).toEqual({
      email: translateZodCode('EMAIL_REQUIRED'),
      displayName: translateZodCode('DISPLAY_NAME_MIN'),
      legalFullName: translateZodCode('LEGAL_FULL_NAME_REQUIRED_FOR_CONTRACT'),
      monthlySalary: translateZodCode('MONTHLY_SALARY_REQUIRED'),
      bankUahRecipient: translateZodCode('RECIPIENT_NAME_MIN'),
      bankUahIban: translateZodCode('IBAN_FORMAT'),
      bankUahRnokpp: translateZodCode('RNOKPP_FORMAT'),
    })
  })

  it.each([
    ['SENIOR', {}, true],
    ['DROP', {}, true],
    ['SENIOR', { teamMode: 'JOIN_DROP_TEAM', dropTeamId: TEAM }, false],
    ['JUNIOR', {}, false],
    ['HR', {}, false],
  ] as const)('%s %o without an HR: blocked %s', (role, over, blocked) => {
    const { issues } = create({ role, ...over }, [])
    expect(issues.hrIds).toBe(blocked ? translateZodCode('HR_REQUIRED_MIN') : undefined)
  })

  it('joining a drop team needs the team, and only then', () => {
    const message = translateZodCode('DROP_TEAM_ID_REQUIRED')
    expect(create({ role: 'SENIOR', teamMode: 'JOIN_DROP_TEAM' }).issues).toEqual({
      dropTeamId: message,
    })
    // The mode picked before the role was changed back does not count.
    expect(create({ role: 'JUNIOR', teamMode: 'JOIN_DROP_TEAM' }).issues).toEqual({})
  })

  it('a SENIOR needs a technical role', () => {
    expect(create({ role: 'SENIOR', technicalRoles: [] }).issues).toEqual({
      technicalRoles: translateZodCode('SENIOR_MIN_ROLES'),
    })
  })

  it('a MANAGER target needs a share above zero, and no legal name', () => {
    expect(create({ role: 'MANAGER', legalFullName: '' }).issues).toEqual({
      managerSharePercent: translateZodCode('MANAGER_SHARE_REQUIRED'),
    })
    expect(create({ role: 'MANAGER', legalFullName: '', managerSharePercent: 40 }).issues).toEqual(
      {},
    )
  })

  it.each(['JUNIOR', 'DROP'] as const)('a MANAGER viewer sends no payout details (%s)', (role) => {
    const { issues, request } = create(
      { role, personalEmail: 'own@example.com', bankUahIban: '' },
      [HR],
      true,
    )
    expect(issues).toEqual({})
    for (const key of ['paymentMethod', 'bankUahRecipient', 'personalEmail']) {
      expect(request?.body).not.toHaveProperty(key)
    }
  })

  it('a phone that is not a number is refused; a bare country code is an empty field', () => {
    expect(create({ phone: '+380123' as UserFormValue['phone'] }).issues).toEqual({
      phone: translateZodCode('PHONE_INVALID'),
    })
    expect(create({ phone: '+380' as UserFormValue['phone'] }).issues).toEqual({})
  })
})

const stored = (over: Partial<UserProfileDto> = {}) =>
  ({
    id: 'u1',
    email: 'oleh@example.com',
    displayName: 'Олег Ткач',
    role: 'JUNIOR',
    telegram: null,
    phone: null,
    techStack: [],
    technicalRoles: [],
    seniorSharePercent: 26,
    monthlySalary: '1000.00',
    salaryCurrency: 'USD',
    paymentMethod: 'BANK_UAH_FOP',
    bankUahRecipient: 'Ткач Олег',
    bankUahIban: IBAN,
    bankUahRnokpp: '1234567890',
    legalFullName: 'Ткач Олег Петрович',
    ...over,
  }) as unknown as UserProfileDto

const edit = (user: UserProfileDto, over: Partial<UserFormValue> = {}, admin = true) => {
  const value = { ...buildUserDialogDefaults(user, { hrOnly: false }), ...over }
  const checked = editRequest(value, {
    editingUser: user,
    hrIds: [],
    exchangeRates: RATES,
    seededTeam: null,
    canSetManagerShare: admin,
  })
  return { ...checked, value, user }
}

const MONEY_KEYS = [
  'monthlySalary',
  'salaryCurrency',
  'seniorSharePercent',
  'dropSharePercent',
  'managerSharePercent',
  'paymentMethod',
  'email',
] as const

// CR-L-1 (PR #1857): the server cannot clear it, so an emptied one was left out and «saved».
describe('an emptied legal name', () => {
  it.each(['', '   '])('%j over a stored one is refused', (legalFullName) => {
    expect(edit(stored(), { legalFullName })).toMatchObject({
      issues: { legalFullName: translateZodCode('LEGAL_FULL_NAME_REQUIRED_FOR_CONTRACT') },
      request: null,
    })
  })

  it('blocks nothing where none is stored, or where the field is not on the screen', () => {
    expect(edit(stored({ legalFullName: null })).issues).toEqual({})
    for (const role of ['ADMIN', 'MANAGER'] as const) {
      const user = stored({ role, managerSharePercent: 10 })
      expect(edit(user, { legalFullName: '' }).issues).toEqual({})
    }
  })
})

// H-2: 48 000 UAH was saved as 48 000 USD while the rates were missing.
describe('a salary that needs a rate, without one', () => {
  const LOADING = 'Курс валют ще завантажується. Зачекайте або вкажіть суму в USD.'
  const FAILED = 'Не вдалося завантажити курс валют. Спробуйте ще раз або вкажіть суму в USD.'
  const bare = (ratesFailed: boolean) => ({
    hrIds: [HR],
    exchangeRates: undefined,
    ratesFailed,
    managerViewer: false,
  })

  it.each([
    ['UAH', false, LOADING],
    ['UAH', true, FAILED],
    ['EUR', false, LOADING],
    ['EUR', true, FAILED],
  ] as const)('create in %s, failed %s: nothing to send', (salaryCurrency, failed, message) => {
    const value = filled({ monthlySalary: '48000', salaryCurrency })
    expect(createRequest(value, bare(failed))).toEqual({
      issues: { monthlySalary: message },
      request: null,
      rateMissing: true,
    })
  })

  it('a USD salary over the limit is refused for its amount, not for the rate', () => {
    const { issues, request, rateMissing } = createRequest(
      filled({ monthlySalary: '500001', salaryCurrency: 'USD' }),
      bare(true),
    )
    expect(issues.monthlySalary?.replace(/\s/g, ' ')).toBe('Сума не може перевищувати 500 000')
    expect(request).toBeNull()
    expect(rateMissing).toBe(false)
  })

  it.each(['USD', 'USDT'] as const)('%s needs no rate', (salaryCurrency) => {
    const { request, rateMissing } = createRequest(filled({ salaryCurrency }), bare(true))
    expect(rateMissing).toBe(false)
    expect(request?.body).toMatchObject({ monthlySalary: 1000 })
  })

  it('an unreadable rate is no rate', () => {
    const { request, issues } = createRequest(filled({ salaryCurrency: 'UAH' }), {
      ...bare(true),
      exchangeRates: { ...RATES, usdUah: '0' },
    })
    expect([request, issues.monthlySalary]).toEqual([null, FAILED])
  })

  it('a wrong amount is named before the rate', () => {
    const value = filled({ monthlySalary: '', salaryCurrency: 'UAH' })
    expect(createRequest(value, bare(true))).toEqual({
      issues: { monthlySalary: translateZodCode('MONTHLY_SALARY_REQUIRED') },
      request: null,
      rateMissing: false,
    })
  })

  it.each(['SENIOR', 'DROP', 'MANAGER'] as const)(
    'a salary typed before the role became %s blocks nothing',
    (role) => {
      const over = { role, managerSharePercent: 30, salaryCurrency: 'UAH' } as const
      for (const monthlySalary of ['48000', '1,000']) {
        expect(createRequest(filled({ ...over, monthlySalary }), bare(true))).toMatchObject({
          issues: {},
          rateMissing: false,
        })
      }
    },
  )

  it('edit: only a changed salary waits for the rate', () => {
    const user = stored({ salaryCurrency: 'UAH' })
    const run = (over: Partial<UserFormValue>) =>
      editRequest(
        { ...buildUserDialogDefaults(user, { hrOnly: false }), ...over },
        { ...bare(true), editingUser: user, seededTeam: null, canSetManagerShare: true },
      )
    expect(run({ displayName: 'Олег Т' })).toMatchObject({ issues: {}, rateMissing: false })
    expect(run({ role: 'DROP', monthlySalary: '48000' })).toMatchObject({
      issues: {},
      rateMissing: false,
    })
    expect(run({ monthlySalary: '48000' })).toEqual({
      issues: { monthlySalary: FAILED },
      request: null,
      rateMissing: true,
    })
    expect(run({ monthlySalary: '1,000' }).rateMissing).toBe(false)
  })
})

describe('editRequest', () => {
  it('an untouched form is a request without email or payout details', () => {
    const { issues, request } = edit(stored())
    expect(issues).toEqual({})
    expect(request).not.toHaveProperty('email')
    expect(request).not.toHaveProperty('paymentMethod')
    expect(request?.managerSharePercent).toBeUndefined()
  })

  // R4-H-3, P-H-2: from the first save on. An untouched phone must not go over a newer one.
  it('only what differs from the user the form was filled from is sent', () => {
    const user = stored({
      telegram: 'oleh_tkach',
      phone: '+380671234567',
      techStack: ['React', 'Go'],
    })
    const run = (over: Partial<UserFormValue>, of = user) => {
      const { issues, request } = editRequest(
        { ...buildUserDialogDefaults(of, { hrOnly: false }), ...over },
        {
          editingUser: of,
          hrIds: [],
          exchangeRates: RATES,
          seededTeam: null,
          canSetManagerShare: true,
        },
      )
      expect(issues).toEqual({})
      return Object.fromEntries(
        Object.entries(request ?? {}).filter(([, one]) => one !== undefined),
      )
    }
    expect(run({})).toEqual({})
    expect(run({ techStack: ['Go', 'React'] })).toEqual({})
    const senior = stored({ role: 'SENIOR', technicalRoles: ['BACKEND_ENGINEER'] })
    expect(run({}, senior)).toEqual({})
    expect(run({ phone: '', legalFullName: 'Ткач Олег Іванович' })).toEqual({
      phone: null,
      legalFullName: 'Ткач Олег Іванович',
    })
    expect(run({ bankUahRecipient: 'Інший Олег' })).toEqual({
      paymentMethod: 'BANK_UAH_FOP',
      bankUahRecipient: 'Інший Олег',
      bankUahIban: IBAN,
      bankUahRnokpp: '1234567890',
      bankUahBankName: null,
    })
  })

  // H-1: a save of another field must never write over money that changed since the form was opened.
  it.each([
    ['JUNIOR', {}],
    ['DROP', { dropSharePercent: 7 }],
    ['DROP', { dropSharePercent: null }],
    ['MANAGER', { managerSharePercent: 30 }],
    ['SENIOR', { paymentMethod: 'USDT_ERC20', walletUsdtErc20: WALLET }],
  ] as const)('%s %o: a new name alone sends no money', (role, over) => {
    const { issues, request } = edit(stored({ role, ...over } as never), { displayName: 'Олег Т' })
    expect(issues).toEqual({})
    expect(request).toMatchObject({ displayName: 'Олег Т' })
    for (const key of MONEY_KEYS) expect(request?.[key], key).toBeUndefined()
  })

  it.each([
    ['typed back in another form', { monthlySalary: '1000' }],
    ['the same with a decimal comma', { monthlySalary: '1000,00' }],
  ])('the salary %s is no change', (_, over) => {
    expect(edit(stored(), over).request).not.toHaveProperty('monthlySalary')
  })

  it('an empty salary stays no change, whatever the currency beside it', () => {
    const { request } = edit(stored({ role: 'ADMIN', monthlySalary: null }), {
      salaryCurrency: 'EUR',
    })
    expect(request).not.toHaveProperty('monthlySalary')
    expect(request).not.toHaveProperty('salaryCurrency')
  })

  it('a changed amount and a changed currency are sent', () => {
    expect(edit(stored(), { monthlySalary: '1200' }).request).toMatchObject({
      monthlySalary: 1200,
      salaryCurrency: 'USD',
    })
    expect(edit(stored(), { salaryCurrency: 'UAH' }).request).toMatchObject({ monthlySalary: 25 })
  })

  // #1892: the API never shows it, so an empty field does not say that there is none.
  it('a cleared salary of an ADMIN is not sent', () => {
    const { request } = edit(stored({ role: 'ADMIN' }), { monthlySalary: '' })
    expect(request).not.toBeNull()
    expect(request).not.toHaveProperty('monthlySalary')
  })

  it('a stored currency that is missing counts as USD', () => {
    const user = stored({ salaryCurrency: undefined as never })
    expect(edit(user).request).not.toHaveProperty('monthlySalary')
  })

  it('a changed share of a DROP is sent', () => {
    const user = stored({ role: 'DROP', dropSharePercent: 5 })
    expect(edit(user, { dropSharePercent: 7 }).request?.dropSharePercent).toBe(7)
  })

  it('a cleared email, name and salary are named', () => {
    expect(edit(stored(), { email: ' ', displayName: '', monthlySalary: '' })).toMatchObject({
      request: null,
      issues: {
        email: translateZodCode('EMAIL_REQUIRED'),
        displayName: translateZodCode('DISPLAY_NAME_MIN'),
        monthlySalary: translateZodCode('MONTHLY_SALARY_REQUIRED'),
      },
    })
  })

  it('legacy rows without a salary or roles still save other fields', () => {
    expect(edit(stored({ monthlySalary: null })).issues).toEqual({})
    expect(edit(stored({ role: 'SENIOR', paymentMethod: 'USDT_ERC20' })).issues).toEqual({})
  })

  it('a SENIOR who had roles cannot lose them all', () => {
    const user = stored({ role: 'SENIOR', technicalRoles: ['BACKEND_ENGINEER'] as never })
    expect(edit(user, { technicalRoles: [] }).issues).toEqual({
      technicalRoles: translateZodCode('SENIOR_MIN_ROLES'),
    })
  })

  it('the salary rule rests while the form shows a share instead', () => {
    expect(edit(stored(), { role: 'DROP', monthlySalary: '' }).issues).toEqual({})
    const roles = ['BACKEND_ENGINEER'] as unknown as UserFormValue['technicalRoles']
    expect(
      edit(stored(), { role: 'SENIOR', monthlySalary: '', technicalRoles: roles }).issues,
    ).toEqual({})
  })

  it('a manager share: an ADMIN must set it, another viewer never sees or sends it', () => {
    const user = stored({ role: 'MANAGER', managerSharePercent: null })
    expect(edit(user).issues).toEqual({
      managerSharePercent: translateZodCode('MANAGER_SHARE_REQUIRED'),
    })
    expect(edit(user, {}, false).issues).toEqual({})
    expect(edit(user, { managerSharePercent: 30 }).request?.managerSharePercent).toBe(30)
  })
})

describe('moneyChanges', () => {
  const changes = (user: UserProfileDto, over: Partial<UserFormValue> = {}) => {
    const { request, value, issues } = edit(user, over)
    expect(issues).toEqual({})
    const text = (v: MoneyChange['was']) => (v !== null && typeof v === 'object' ? i18n._(v) : v)
    return moneyChanges(request!, value, user).map((c) => [c.field, text(c.was), text(c.now)])
  }
  // Intl puts a no-break space in amounts.
  const plain = (rows: unknown[][]) =>
    rows.map((row) => row.map((c) => (typeof c === 'string' ? c.replace(/\s/g, ' ') : c)))

  it('nothing money-like changed: no question', () => {
    expect(changes(stored(), { displayName: 'Олег Ткаченко', phone: '' })).toEqual([])
    // Typed back to the same number.
    expect(changes(stored(), { monthlySalary: '1000' })).toEqual([])
  })

  it('the salary as typed, in its own currency', () => {
    const [row] = plain(changes(stored(), { monthlySalary: '48000', salaryCurrency: 'UAH' }))
    expect(row?.[0]).toBe('monthlySalary')
    expect(row?.[1]).toMatch(/1 ?000/)
    // H-2: the amount that is saved stands beside the typed one.
    expect(row?.[2]).toMatch(/48 ?000.*\(.*1 ?200.*\)/)
  })

  it('an amount typed in USD needs no second number', () => {
    expect(changes(stored(), { monthlySalary: '1500' })[0]?.[2]).not.toMatch(/\(/)
  })

  it('a row says in words what it is', () => {
    const { request, value } = edit(stored(), { monthlySalary: '1500' })
    const user = stored({ salaryCurrency: null as never })
    const [row] = moneyChanges(request!, value, user)
    expect(i18n._(row!.label)).toBe('Місячна зарплата')
    // No stored currency means the default one.
    expect(row!.was).toBe(moneyChanges(request!, value, stored())[0]!.was)
    const all = moneyChanges(
      {
        monthlySalary: 1,
        seniorSharePercent: 41,
        dropSharePercent: 42,
        managerSharePercent: 43,
        paymentMethod: 'USDT_ERC20',
        walletUsdtErc20: WALLET,
      } as never,
      value,
      stored(),
    )
    expect(all.map((c) => i18n._(c.label))).toEqual([
      'Місячна зарплата',
      'Частка сеньйора',
      'Частка дропа',
      'Частка менеджера',
      'Спосіб виплати',
      'Гаманець USDT (ERC-20)',
    ])
    const bank = moneyChanges(
      {
        paymentMethod: 'BANK_UAH_FOP',
        bankUahRecipient: 'а',
        bankUahIban: 'б',
        bankUahRnokpp: 'в',
      } as never,
      value,
      stored(),
    )
    expect(bank.map((c) => i18n._(c.label))).toEqual(['ПІБ отримувача (ФОП)', 'IBAN', 'РНОКПП'])
  })

  // A difference is shown only between two known numbers that are not the same.
  it.each([
    ['nothing stored', { seniorSharePercent: null }, { seniorSharePercent: 30 }, null, '30%'],
    ['nothing any more', { dropSharePercent: 5 }, { dropSharePercent: null }, '5%', null],
    ['two numbers', { dropSharePercent: 5 }, { dropSharePercent: 7 }, '5%', '7%', '+2%'],
    ['two numbers', { dropSharePercent: 7 }, { dropSharePercent: 5 }, '7%', '5%', '-2%'],
  ] as const)('a share, %s: %o to %o', (_, of, request, was, now, diff?: string) => {
    const { value } = edit(stored(), { monthlySalary: '1500' })
    const [row] = moneyChanges(request as never, value, stored(of as never))
    expect(row).toMatchObject({ was, now })
    expect(row?.diff).toBe(diff)
  })

  it('a salary with the same USD amount in another currency, or with none stored, has no difference', () => {
    const typed = edit(stored(), { monthlySalary: '40000', salaryCurrency: 'UAH' }).value
    for (const monthlySalary of ['1000.00', null]) {
      const rows = moneyChanges({ monthlySalary: 1000 } as never, typed, stored({ monthlySalary }))
      expect(rows.map((row) => [row.field, row.diff])).toEqual([['monthlySalary', undefined]])
    }
  })

  it('the wallet label and the bank name can change alone, each under its own name', () => {
    const { value } = edit(stored(), { monthlySalary: '1500' })
    const rows = moneyChanges(
      { walletUsdtLabel: 'Binance', bankUahBankName: 'Монобанк' } as never,
      value,
      stored(),
    )
    expect(rows.map((row) => [i18n._(row.label), row.now])).toEqual([
      ['Мітка гаманця', 'Binance'],
      ['Банк', 'Монобанк'],
    ])
  })

  it('money that is not in the request is not a question', () => {
    const { value } = edit(stored(), { monthlySalary: '1500' })
    const user = stored({ dropSharePercent: 5, managerSharePercent: 30 })
    expect(moneyChanges({} as never, value, user)).toEqual([])
  })

  it('a salary that was never set', () => {
    expect(changes(stored({ monthlySalary: null }), { monthlySalary: '500' })[0]?.[1]).toBeNull()
  })

  it('shares: senior, drop and manager', () => {
    expect(
      changes(stored({ role: 'SENIOR', paymentMethod: 'USDT_ERC20' }), { seniorSharePercent: 40 }),
    ).toEqual([['seniorSharePercent', '26%', '40%']])
    expect(changes(stored({ role: 'DROP', dropSharePercent: 5 }), { dropSharePercent: 7 })).toEqual(
      [['dropSharePercent', '5%', '7%']],
    )
    expect(
      changes(stored({ role: 'MANAGER', managerSharePercent: null }), { managerSharePercent: 30 }),
    ).toEqual([['managerSharePercent', null, '30%']])
  })

  it('another payout method: the method and where the money now goes', () => {
    expect(changes(stored(), { paymentMethod: 'USDT_ERC20', walletUsdtErc20: WALLET })).toEqual([
      ['paymentMethod', 'ФОП (UAH)', 'USDT ERC-20'],
      ['walletUsdtErc20', null, WALLET],
    ])
  })

  it('bank details one by one', () => {
    const other = `UA${'2'.repeat(27)}`
    expect(
      changes(stored(), {
        bankUahRecipient: 'Ткач О. П.',
        bankUahIban: other,
        bankUahRnokpp: '0987654321',
      }),
    ).toEqual([
      ['bankUahRecipient', 'Ткач Олег', 'Ткач О. П.'],
      ['bankUahIban', IBAN, other],
      ['bankUahRnokpp', '1234567890', '0987654321'],
    ])
  })

  it('a salary and a share say how much more or less, with a sign', () => {
    const diffs = (user: UserProfileDto, over: Partial<UserFormValue>) => {
      const { request, value } = edit(user, over)
      return moneyChanges(request!, value, user).map((c) => c.diff?.replace(/\s/g, ' '))
    }
    expect(diffs(stored(), { monthlySalary: '1150' })).toEqual(['+150,00 USD'])
    expect(diffs(stored(), { monthlySalary: '850,50' })).toEqual(['-149,50 USD'])
    const drop = stored({ role: 'DROP', dropSharePercent: 5 })
    expect(diffs(drop, { dropSharePercent: 7 })).toEqual(['+2%'])
    expect(diffs(drop, { dropSharePercent: 3 })).toEqual(['-2%'])
    // Nothing to compare with: no first amount, or it is stored in another currency.
    expect(diffs(stored({ monthlySalary: null }), { monthlySalary: '1000' })).toEqual([undefined])
    expect(diffs(stored({ salaryCurrency: 'UAH' }), { monthlySalary: '1150' })).toEqual([undefined])
    expect(diffs(stored(), { bankUahBankName: 'Інший' })).toEqual([undefined])
  })

  // SP-M-3: the payout goes where they say.
  it('the bank name or the label of the wallet alone asks too; the same one does not', () => {
    const bank = stored({ bankUahBankName: 'Банк' })
    expect(changes(bank, { bankUahBankName: 'Інший' })).toEqual([
      ['bankUahBankName', 'Банк', 'Інший'],
    ])
    expect(changes(bank, { bankUahBankName: '' })).toEqual([['bankUahBankName', 'Банк', null]])
    expect(changes(bank, { bankUahBankName: 'Банк' })).toEqual([])
    const wallet = stored({
      paymentMethod: 'USDT_ERC20',
      walletUsdtErc20: `0x${'a'.repeat(40)}`,
      walletUsdtLabel: 'основний',
    })
    expect(changes(wallet, { walletUsdtLabel: 'другий' })).toEqual([
      ['walletUsdtLabel', 'основний', 'другий'],
    ])
    expect(changes(wallet, { walletUsdtLabel: '' })).toEqual([
      ['walletUsdtLabel', 'основний', null],
    ])
    expect(changes(wallet, { walletUsdtLabel: 'основний' })).toEqual([])
  })

  it('the first method and details of a user who had none', () => {
    const user = stored({
      paymentMethod: null,
      bankUahRecipient: null,
      bankUahIban: null,
      bankUahRnokpp: null,
    })
    expect(
      changes(user, {
        bankUahRecipient: 'Ткач Олег',
        bankUahIban: IBAN,
        bankUahRnokpp: '1234567890',
      }),
    ).toEqual([
      ['paymentMethod', null, 'ФОП (UAH)'],
      ['bankUahRecipient', null, 'Ткач Олег'],
      ['bankUahIban', null, IBAN],
      ['bankUahRnokpp', null, '1234567890'],
    ])
  })
})

describe('create steps', () => {
  const all = Object.fromEntries(
    [
      'displayName',
      'email',
      'personalEmail',
      'locale',
      'telegram',
      'phone',
      'role',
      'teamMode',
      'dropTeamId',
      'hrIds',
      'projectId',
      'techStack',
      'technicalRoles',
      'monthlySalary',
      'form',
    ].map((field) => [field, 'x']),
  )

  it('a step shows its own issues and those before it', () => {
    expect(Object.keys(issuesUpTo(all, 1))).toEqual(Object.keys(all).slice(0, 6))
    expect(Object.keys(issuesUpTo(all, 2))).toEqual(Object.keys(all).slice(0, 13))
    expect(issuesUpTo(all, 3)).toEqual(all)
  })

  it('the flow goes back to the first step with an issue', () => {
    expect(firstBrokenStep({})).toBeNull()
    expect(firstBrokenStep({ monthlySalary: 'x' })).toBe(3)
    expect(firstBrokenStep({ monthlySalary: 'x', hrIds: 'x' })).toBe(2)
    expect(firstBrokenStep(all)).toBe(1)
  })
})

describe('mergeEdits', () => {
  const ok = (request: object) => ({ issues: {}, request, rateMissing: false }) as never
  const blocked = { issues: { email: 'x' }, request: null, rateMissing: false }

  it('sends what differs from any state the server may be in', () => {
    expect(
      mergeEdits(
        ok({ displayName: 'A', managerSharePercent: 45 }),
        ok({ displayName: 'A', monthlySalary: 1000, managerSharePercent: undefined }),
      ).request,
    ).toEqual({ displayName: 'A', monthlySalary: 1000, managerSharePercent: 45 })
  })

  it('one alone is itself; any blocked one blocks', () => {
    expect(mergeEdits(ok({ displayName: 'A' }))).toEqual(ok({ displayName: 'A' }))
    expect(mergeEdits(ok({}), blocked)).toBe(blocked)
    expect(mergeEdits(blocked, ok({}))).toBe(blocked)
  })
})
