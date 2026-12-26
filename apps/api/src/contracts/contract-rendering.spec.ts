/**
 * Unit tests for `renderContractTemplate` — the shared rendering helper used
 * both at sign-time and preview-time.
 *
 * These tests target the pure function directly to guarantee standalone
 * coverage and to document the public contract of the extracted helper.
 */
import { describe, expect, it } from 'vitest'
import { COMPANY_DETAIL_KEYS } from '@crm/shared'
import {
  buildContractVariableMap,
  renderContractSnapshot,
  renderContractTemplate,
  type ContractRenderUserContext,
} from './contract-rendering'
import { LEGACY_COMPANY_DETAILS, type ContractCompanyDetails } from './company-details.store'
import { CONTRACT_BODY } from '../database/seed/contract-bodies'
import { HR_CONTRACT } from '../database/seed-templates/contract-hr'
import { JUNIOR_CONTRACT } from '../database/seed-templates/contract-junior'
import { MANAGER_CONTRACT } from '../database/seed-templates/contract-manager'

// ---------------------------------------------------------------------------
// Fixture helpers
// ---------------------------------------------------------------------------

function makeUser(overrides: Partial<ContractRenderUserContext> = {}): ContractRenderUserContext {
  return {
    displayName: 'Test User',
    legalFullName: null,
    email: 'test@cc.com',
    role: 'SENIOR',
    walletUsdtErc20: '0x1234567890123456789012345678901234567890',
    walletUsdtLabel: 'Main',
    bankUahRecipient: null,
    bankUahIban: null,
    bankUahRnokpp: null,
    bankUahBankName: null,
    paymentMethod: 'USDT_ERC20',
    monthlySalary: null,
    salaryCurrency: 'USD',
    seniorSharePercent: 26,
    dropSharePercent: null,
    phone: null,
    registrationAddress: null,
    ...overrides,
  }
}

const ALL_PLACEHOLDERS =
  '{{employeeName}}\n' +
  '{{employeeEmail}}\n' +
  '{{role}}\n' +
  '{{onboardingDate}}\n' +
  '{{companyName}}\n' +
  '{{walletUsdt}}\n' +
  '{{bankUahFop}}\n' +
  '{{preferredMethod}}\n' +
  '{{salary}}'

const FIXED_DATE = new Date('2026-06-04T00:00:00Z')

/** Stored details with every field filled (fake values). */
const STORED_COMPANY: Required<ContractCompanyDetails> = {
  companyName: 'Test Company',
  companyLegalName: 'Test Company B.V.',
  companyAddress: 'Test Street 1, Test City',
  companyCountry: 'Testland',
  companyContactEmail: 'contracts@example.com',
  companyRegNumber: 'TEST-REG-000',
  companyVat: 'TEST-VAT-000',
  companyBank: 'Test Bank\nTEST-IBAN-000',
  companyAuthorityBasis: 'test statute',
}

// ---------------------------------------------------------------------------
// Core substitution
// ---------------------------------------------------------------------------

describe('renderContractTemplate', () => {
  describe('all 8 interpolatable variables', () => {
    it('substitutes {{employeeName}} from displayName', () => {
      const { body } = renderContractTemplate(
        '{{employeeName}}',
        makeUser({ displayName: 'Alice' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('Alice')
    })

    it('substitutes {{employeeEmail}} from email', () => {
      const { body } = renderContractTemplate(
        '{{employeeEmail}}',
        makeUser({ email: 'alice@cc.com' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('alice@cc.com')
    })

    it('substitutes {{role}} with human-readable label for each enum value', () => {
      const cases: Array<[ContractRenderUserContext['role'], string]> = [
        ['HR', 'HR'],
        ['SENIOR', 'Senior'],
        ['JUNIOR', 'Junior'],
        ['DROP', 'Drop'],
        ['MANAGER', 'Manager'],
      ]
      for (const [role, label] of cases) {
        const { body } = renderContractTemplate(
          '{{role}}',
          makeUser({ role }),
          LEGACY_COMPANY_DETAILS,
          FIXED_DATE,
        )
        expect(body, `role=${role}`).toBe(label)
      }
    })

    it('substitutes {{onboardingDate}} as YYYY-MM-DD (UTC)', () => {
      const { body } = renderContractTemplate(
        '{{onboardingDate}}',
        makeUser(),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('2026-06-04')
    })

    it('substitutes {{companyName}} as literal "Cheeky Cheese IT"', () => {
      const { body } = renderContractTemplate(
        '{{companyName}}',
        makeUser(),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('Cheeky Cheese IT')
    })

    it('substitutes {{walletUsdt}} from walletUsdtErc20', () => {
      const wallet = '0xabcdef1234567890abcdef1234567890abcdef12'
      const { body } = renderContractTemplate(
        '{{walletUsdt}}',
        makeUser({ walletUsdtErc20: wallet }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe(wallet)
    })

    it('substitutes {{bankUahFop}} by joining all 4 bank fields with ", "', () => {
      const user = makeUser({
        bankUahRecipient: 'Ivan Shevchenko',
        bankUahIban: 'UA111111111111111111111111111',
        bankUahRnokpp: '1234567890',
        bankUahBankName: 'PrivatBank',
      })
      const { body } = renderContractTemplate(
        '{{bankUahFop}}',
        user,
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('Ivan Shevchenko, UA111111111111111111111111111, 1234567890, PrivatBank')
    })

    it('substitutes {{bankUahFop}} with only the non-null bank fields', () => {
      const user = makeUser({
        bankUahRecipient: 'Ivan Shevchenko',
        bankUahIban: null,
        bankUahRnokpp: '1234567890',
        bankUahBankName: null,
      })
      const { body } = renderContractTemplate(
        '{{bankUahFop}}',
        user,
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('Ivan Shevchenko, 1234567890')
    })

    it('substitutes {{preferredMethod}} with USDT (ERC-20) for USDT_ERC20', () => {
      const { body } = renderContractTemplate(
        '{{preferredMethod}}',
        makeUser({ paymentMethod: 'USDT_ERC20' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('USDT (ERC-20)')
    })

    it('substitutes {{preferredMethod}} with ФОП (UAH) for BANK_UAH_FOP', () => {
      const { body } = renderContractTemplate(
        '{{preferredMethod}}',
        makeUser({ paymentMethod: 'BANK_UAH_FOP' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('ФОП (UAH)')
    })
  })

  // ---------------------------------------------------------------------------
  // Null / missing values → "не вказано"
  // ---------------------------------------------------------------------------

  describe('"не вказано" fallbacks', () => {
    it('uses "не вказано" for null walletUsdtErc20', () => {
      const { body } = renderContractTemplate(
        '{{walletUsdt}}',
        makeUser({ walletUsdtErc20: null }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('не вказано')
    })

    it('uses "не вказано" for whitespace-only walletUsdtErc20', () => {
      const { body } = renderContractTemplate(
        '{{walletUsdt}}',
        makeUser({ walletUsdtErc20: '   ' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('не вказано')
    })

    it('uses "не вказано" for all-null bank fields', () => {
      const { body } = renderContractTemplate(
        '{{bankUahFop}}',
        makeUser({
          bankUahRecipient: null,
          bankUahIban: null,
          bankUahRnokpp: null,
          bankUahBankName: null,
        }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('не вказано')
    })

    it('uses "не вказано" once for {{requisites}} without a payment method, and for a missing email', () => {
      const { body } = renderContractTemplate(
        '{{requisites}} / {{employeeEmail}}',
        makeUser({ paymentMethod: null, email: null as never }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('не вказано / не вказано')
    })

    it('uses "не вказано" for null paymentMethod', () => {
      const { body } = renderContractTemplate(
        '{{preferredMethod}}',
        makeUser({ paymentMethod: null }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('не вказано')
    })

    it('uses "не вказано" for null displayName', () => {
      const { body } = renderContractTemplate(
        '{{employeeName}}',
        makeUser({ displayName: null as unknown as string }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('не вказано')
    })
  })

  // ---------------------------------------------------------------------------
  // AC1: legalFullName fallback chain (spec §4.3 Option A)
  // Priority: legalFullName?.trim() → displayName → 'не вказано'
  // ---------------------------------------------------------------------------

  describe('AC1: legalFullName priority chain for {{employeeName}}', () => {
    it('uses legalFullName when both legalFullName and displayName are present', () => {
      const { body } = renderContractTemplate(
        '{{employeeName}}',
        makeUser({ legalFullName: 'Шевченко Іван Миколайович', displayName: 'Ivan Shevchenko' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      // legalFullName takes priority over displayName (AC1)
      expect(body).toBe('Шевченко Іван Миколайович')
    })

    it('falls back to displayName when legalFullName is null', () => {
      const { body } = renderContractTemplate(
        '{{employeeName}}',
        makeUser({ legalFullName: null, displayName: 'Ivan Shevchenko' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('Ivan Shevchenko')
    })

    it('falls back to displayName when legalFullName is empty string', () => {
      const { body } = renderContractTemplate(
        '{{employeeName}}',
        makeUser({ legalFullName: '', displayName: 'Ivan Shevchenko' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('Ivan Shevchenko')
    })

    it('falls back to displayName when legalFullName is whitespace-only', () => {
      const { body } = renderContractTemplate(
        '{{employeeName}}',
        makeUser({ legalFullName: '   ', displayName: 'Ivan Shevchenko' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('Ivan Shevchenko')
    })

    it('uses "не вказано" when both legalFullName and displayName are null', () => {
      const { body } = renderContractTemplate(
        '{{employeeName}}',
        makeUser({ legalFullName: null, displayName: null as unknown as string }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('не вказано')
    })

    it('trims leading/trailing whitespace from legalFullName before using it', () => {
      const { body } = renderContractTemplate(
        '{{employeeName}}',
        makeUser({ legalFullName: '  Коваленко Олена  ', displayName: 'Olena' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('Коваленко Олена')
    })

    it('variables snapshot uses legalFullName value for employeeName key', () => {
      const { variables } = renderContractTemplate(
        '{{employeeName}}',
        makeUser({ legalFullName: 'Бойко Петро Іванович', displayName: 'Petro Boiko' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(variables.employeeName).toBe('Бойко Петро Іванович')
    })
  })

  // ---------------------------------------------------------------------------
  // {{salary}} placeholder (monthlySalary + salaryCurrency)
  // ---------------------------------------------------------------------------

  describe('{{salary}} placeholder', () => {
    it('renders "<amount> <currency>" from monthlySalary + salaryCurrency', () => {
      const { body } = renderContractTemplate(
        '{{salary}}',
        makeUser({ monthlySalary: '800.00', salaryCurrency: 'USD' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('800 USD')
    })

    it('strips trailing .00 from integer amounts', () => {
      const { body } = renderContractTemplate(
        '{{salary}}',
        makeUser({ monthlySalary: '1200.00', salaryCurrency: 'EUR' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('1200 EUR')
    })

    it('keeps decimal part when it is non-zero (e.g. 1234.50)', () => {
      const { body } = renderContractTemplate(
        '{{salary}}',
        makeUser({ monthlySalary: '1234.50', salaryCurrency: 'USD' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('1234.50 USD')
    })

    it('uses fallback "не вказано" when monthlySalary is null', () => {
      const { body } = renderContractTemplate(
        '{{salary}}',
        makeUser({ monthlySalary: null, salaryCurrency: 'USD' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('не вказано')
    })

    it('uses fallback "не вказано" when monthlySalary is empty string', () => {
      const { body } = renderContractTemplate(
        '{{salary}}',
        // Drizzle numeric can return empty string for null in some paths
        makeUser({ monthlySalary: '' as unknown as null, salaryCurrency: 'USD' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('не вказано')
    })

    it('defaults to USD currency when salaryCurrency is null', () => {
      const { body } = renderContractTemplate(
        '{{salary}}',
        makeUser({ monthlySalary: '500.00', salaryCurrency: null }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('500 USD')
    })

    it('salary key is present in variables snapshot', () => {
      const { variables } = renderContractTemplate(
        '{{salary}}',
        makeUser({ monthlySalary: '800.00', salaryCurrency: 'USD' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(variables.salary).toBe('800 USD')
    })
  })

  // ---------------------------------------------------------------------------
  // Variables snapshot returned
  // ---------------------------------------------------------------------------

  describe('variables snapshot', () => {
    it('returns all interpolatable keys in the variables map (including salary)', () => {
      const { variables } = renderContractTemplate(
        ALL_PLACEHOLDERS,
        makeUser(),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      const keys = Object.keys(variables)
      expect(keys).toContain('employeeName')
      expect(keys).toContain('employeeEmail')
      expect(keys).toContain('role')
      expect(keys).toContain('onboardingDate')
      expect(keys).toContain('companyName')
      expect(keys).toContain('walletUsdt')
      expect(keys).toContain('bankUahFop')
      expect(keys).toContain('preferredMethod')
      expect(keys).toContain('salary')
      // contractNumber is generated server-side, NOT part of interpolatable variables
      expect(keys).not.toContain('contractNumber')
    })

    it('variables snapshot matches rendered values', () => {
      const user = makeUser({ displayName: 'Olena Kovalenko', email: 'olena@cc.com' })
      const { body, variables } = renderContractTemplate(
        '{{employeeName}} / {{employeeEmail}}',
        user,
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe(`${variables.employeeName} / ${variables.employeeEmail}`)
    })
  })

  // ---------------------------------------------------------------------------
  // Unknown tokens
  // ---------------------------------------------------------------------------

  describe('unknown tokens', () => {
    it('leaves unrecognised {{token}} intact (visible to admin for debugging)', () => {
      const { body } = renderContractTemplate(
        'Hello {{unknownToken}} world',
        makeUser(),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('Hello {{unknownToken}} world')
    })

    it('substitutes known tokens even when unknown tokens are present in the same body', () => {
      const { body } = renderContractTemplate(
        '{{employeeName}} / {{unknownToken}}',
        makeUser({ displayName: 'Alice' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('Alice / {{unknownToken}}')
    })
  })

  // ---------------------------------------------------------------------------
  // SECURITY: single-pass substitution prevents second-round injection
  // ---------------------------------------------------------------------------

  describe('SECURITY: single-pass substitution (template injection prevention)', () => {
    it('user-controlled value "{{walletUsdt}}" in displayName is NOT re-substituted', () => {
      // Malicious user sets displayName = '{{walletUsdt}}' hoping to inject
      // another field's value. Single-pass regex prevents this.
      const user = makeUser({
        displayName: '{{walletUsdt}}',
        walletUsdtErc20: '0xSECRET',
      })
      const { body } = renderContractTemplate(
        'Name: {{employeeName}}\nWallet: {{walletUsdt}}',
        user,
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      // employeeName slot = literal string '{{walletUsdt}}' (NOT re-resolved)
      // walletUsdt slot = real wallet
      expect(body).toBe('Name: {{walletUsdt}}\nWallet: 0xSECRET')
    })

    it('user-controlled value "{{companyName}}" in email is NOT re-substituted', () => {
      const user = makeUser({ email: '{{companyName}}' })
      const { body } = renderContractTemplate(
        'Email: {{employeeEmail}}\nCompany: {{companyName}}',
        user,
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('Email: {{companyName}}\nCompany: Cheeky Cheese IT')
    })

    it('customValues containing "{{employeeName}}" are NOT re-substituted (single-pass)', () => {
      const user = makeUser({ displayName: 'Alice' })
      const customValues = { contractSubject: '{{employeeName}} contract' }
      const { body } = renderContractTemplate(
        'Name: {{employeeName}}\nSubject: {{contractSubject}}',
        user,
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
        customValues,
      )
      // contractSubject is substituted as literal string — NOT re-interpolated
      expect(body).toBe('Name: Alice\nSubject: {{employeeName}} contract')
    })
  })

  // ---------------------------------------------------------------------------
  // {{sharePercent}} and {{companySharePercent}} — role-dependent split
  // ---------------------------------------------------------------------------

  describe('{{sharePercent}} and {{companySharePercent}}', () => {
    it('SENIOR: sharePercent = seniorSharePercent, companySharePercent = 100 − seniorSharePercent', () => {
      const user = makeUser({ role: 'SENIOR', seniorSharePercent: 26 })
      const { body } = renderContractTemplate(
        '{{sharePercent}} / {{companySharePercent}}',
        user,
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('26 / 74')
    })

    it('SENIOR with custom seniorSharePercent=30: sharePercent=30, companySharePercent=70', () => {
      const user = makeUser({ role: 'SENIOR', seniorSharePercent: 30 })
      const { body } = renderContractTemplate(
        '{{sharePercent}} / {{companySharePercent}}',
        user,
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('30 / 70')
    })

    it('DROP: sharePercent = dropSharePercent, companySharePercent = 100 − dropSharePercent', () => {
      const user = makeUser({ role: 'DROP', dropSharePercent: 5, seniorSharePercent: 26 })
      const { body } = renderContractTemplate(
        '{{sharePercent}} / {{companySharePercent}}',
        user,
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('5 / 95')
    })

    it('DROP with custom dropSharePercent=10: sharePercent=10, companySharePercent=90', () => {
      const user = makeUser({ role: 'DROP', dropSharePercent: 10, seniorSharePercent: 26 })
      const { body } = renderContractTemplate(
        '{{sharePercent}} / {{companySharePercent}}',
        user,
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('10 / 90')
    })

    it('DROP with null dropSharePercent: sharePercent="" and companySharePercent="" (empty fallback)', () => {
      const user = makeUser({ role: 'DROP', dropSharePercent: null, seniorSharePercent: 26 })
      const { body } = renderContractTemplate(
        '{{sharePercent}} / {{companySharePercent}}',
        user,
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      // null dropSharePercent → treated as not applicable → '' empty string
      expect(body).toBe(' / ')
    })

    it('HR: sharePercent="" (empty string — not applicable)', () => {
      const user = makeUser({ role: 'HR', seniorSharePercent: 26, dropSharePercent: null })
      const { body } = renderContractTemplate(
        '{{sharePercent}}',
        user,
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('')
    })

    it('JUNIOR: sharePercent="" (empty string)', () => {
      const user = makeUser({ role: 'JUNIOR', seniorSharePercent: 26, dropSharePercent: null })
      const { body } = renderContractTemplate(
        '{{sharePercent}}',
        user,
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('')
    })

    it('sharePercent and companySharePercent sum to 100 for SENIOR', () => {
      const user = makeUser({ role: 'SENIOR', seniorSharePercent: 26 })
      const { variables } = renderContractTemplate('', user, LEGACY_COMPANY_DETAILS, FIXED_DATE)
      const share = Number(variables.sharePercent)
      const company = Number(variables.companySharePercent)
      expect(share + company).toBe(100)
    })

    it('sharePercent and companySharePercent sum to 100 for DROP', () => {
      const user = makeUser({ role: 'DROP', dropSharePercent: 7, seniorSharePercent: 26 })
      const { variables } = renderContractTemplate('', user, LEGACY_COMPANY_DETAILS, FIXED_DATE)
      const share = Number(variables.sharePercent)
      const company = Number(variables.companySharePercent)
      expect(share + company).toBe(100)
    })
  })

  // ---------------------------------------------------------------------------
  // New simple field variables: rnokpp, phone, salaryCurrency,
  // registrationAddress
  // ---------------------------------------------------------------------------

  describe('new simple field variables', () => {
    it('{{rnokpp}} resolves from bankUahRnokpp', () => {
      const { body } = renderContractTemplate(
        '{{rnokpp}}',
        makeUser({ bankUahRnokpp: '1234567890' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('1234567890')
    })

    it('{{rnokpp}} resolves to "" when bankUahRnokpp is null', () => {
      const { body } = renderContractTemplate(
        '{{rnokpp}}',
        makeUser({ bankUahRnokpp: null }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('')
    })

    it('{{phone}} resolves from phone', () => {
      const { body } = renderContractTemplate(
        '{{phone}}',
        makeUser({ phone: '+380501234567' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('+380501234567')
    })

    it('{{phone}} resolves to "" when phone is null', () => {
      const { body } = renderContractTemplate(
        '{{phone}}',
        makeUser({ phone: null }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('')
    })

    it('{{salaryCurrency}} resolves from salaryCurrency', () => {
      const { body } = renderContractTemplate(
        '{{salaryCurrency}}',
        makeUser({ salaryCurrency: 'EUR' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('EUR')
    })

    it('{{salaryCurrency}} resolves to "" when salaryCurrency is null', () => {
      const { body } = renderContractTemplate(
        '{{salaryCurrency}}',
        makeUser({ salaryCurrency: null }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('')
    })

    it('{{registrationAddress}} resolves from registrationAddress', () => {
      const { body } = renderContractTemplate(
        '{{registrationAddress}}',
        makeUser({ registrationAddress: 'м. Київ, вул. Хрещатик, 1' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('м. Київ, вул. Хрещатик, 1')
    })

    it('{{registrationAddress}} resolves to "" when null', () => {
      const { body } = renderContractTemplate(
        '{{registrationAddress}}',
        makeUser({ registrationAddress: null }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('')
    })

    it('{{usrRecord}} in legacy contract body is left as-is (unknown token, no crash)', () => {
      // usrRecord was removed from the system; old saved contract bodies may still
      // contain {{usrRecord}}. The single-pass regex must leave unknown tokens unchanged.
      const { body } = renderContractTemplate(
        '{{usrRecord}}',
        makeUser({}),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('{{usrRecord}}')
    })
  })

  describe('company variables', () => {
    it.each(COMPANY_DETAIL_KEYS)('{{%s}} resolves from the given details', (key) => {
      const { body } = renderContractTemplate(`{{${key}}}`, makeUser(), STORED_COMPANY, FIXED_DATE)
      expect(body).toBe(STORED_COMPANY[key].replace('\n', '\u2028'))
    })

    it('leaves {{companyContactEmail}} as it is when the details have no such key', () => {
      const { body } = renderContractTemplate(
        'Mail {{companyContactEmail}}.',
        makeUser(),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('Mail {{companyContactEmail}}.')
    })

    it('does not substitute a token held by a company value a second time', () => {
      const { body } = renderContractTemplate(
        '{{companyBank}} / {{employeeName}}',
        makeUser({ displayName: 'Alice' }),
        { ...STORED_COMPANY, companyBank: '{{employeeName}}' },
        FIXED_DATE,
      )
      expect(body).toBe('{{employeeName}} / Alice')
    })
  })

  // ---------------------------------------------------------------------------
  // customValues — 4th parameter substitution
  // ---------------------------------------------------------------------------

  describe('customValues parameter', () => {
    it('substitutes a custom variable from customValues', () => {
      const { body } = renderContractTemplate(
        'Project: {{projectName}}',
        makeUser(),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
        {
          projectName: 'ACME Corp',
        },
      )
      expect(body).toBe('Project: ACME Corp')
    })

    it('standard variables take priority over customValues with the same key', () => {
      // If someone passes a customValue with a key that matches a standard variable,
      // the standard variable always wins (order: standard → custom).
      const { body } = renderContractTemplate(
        '{{employeeName}}',
        makeUser({ displayName: 'Alice' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
        { employeeName: 'INJECTED' },
      )
      // Standard variable takes priority
      expect(body).toBe('Alice')
    })

    it('unknown token remains as-is when not in standard vars and not in customValues', () => {
      const { body } = renderContractTemplate(
        '{{unknownVar}}',
        makeUser(),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
        {
          someOtherKey: 'value',
        },
      )
      expect(body).toBe('{{unknownVar}}')
    })

    it('unknown token is replaced when provided in customValues', () => {
      const { body } = renderContractTemplate(
        '{{projectDuration}}',
        makeUser(),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
        {
          projectDuration: '6 месяцев',
        },
      )
      expect(body).toBe('6 месяцев')
    })

    it('omitting customValues (undefined) works like before — backward compat', () => {
      const { body } = renderContractTemplate(
        '{{employeeName}}',
        makeUser({ displayName: 'Bob' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(body).toBe('Bob')
    })

    it('multiple custom variables substituted in single pass', () => {
      const { body } = renderContractTemplate(
        '{{a}} / {{b}} / {{employeeName}}',
        makeUser({ displayName: 'Charlie' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
        { a: 'first', b: 'second' },
      )
      expect(body).toBe('first / second / Charlie')
    })
  })
})

// ---------------------------------------------------------------------------
// buildContractVariableMap — extracted pure data-building helper
// ---------------------------------------------------------------------------

describe('buildContractVariableMap', () => {
  describe('company details', () => {
    it('takes every value from the given details', () => {
      const map = buildContractVariableMap(makeUser(), STORED_COMPANY, FIXED_DATE)
      expect(map).toMatchObject({ ...STORED_COMPANY, companyBank: 'Test Bank\u2028TEST-IBAN-000' })
    })

    it('has no companyContactEmail key when the details have none', () => {
      const map = buildContractVariableMap(makeUser(), LEGACY_COMPANY_DETAILS, FIXED_DATE)
      expect(map).not.toHaveProperty('companyContactEmail')
      expect(map).toMatchObject(LEGACY_COMPANY_DETAILS)
    })

    it('ignores a key that is not a company detail', () => {
      const details = { ...STORED_COMPANY, employeeName: 'INJECTED' }
      const map = buildContractVariableMap(makeUser({ displayName: 'Alice' }), details, FIXED_DATE)
      expect(map.employeeName).toBe('Alice')
    })

    it.each([
      ['LF', 'a\nb'],
      ['CRLF', 'a\r\nb'],
      ['CR', 'a\rb'],
    ])('turns a %s line break into one U+2028', (_name, companyBank) => {
      const map = buildContractVariableMap(
        makeUser(),
        { ...STORED_COMPANY, companyBank },
        FIXED_DATE,
      )
      expect(map.companyBank).toBe('a\u2028b')
    })
  })

  describe('user fields resolve to real values (not the key name)', () => {
    it('employeeName uses legalFullName when set', () => {
      const map = buildContractVariableMap(
        makeUser({ legalFullName: 'Коваленко Олена Іванівна', displayName: 'Olena' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(map.employeeName).toBe('Коваленко Олена Іванівна')
    })

    it('employeeName falls back to displayName when legalFullName is null', () => {
      const map = buildContractVariableMap(
        makeUser({ legalFullName: null, displayName: 'Ivan Shevchenko' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(map.employeeName).toBe('Ivan Shevchenko')
    })

    it('employeeName is "не вказано" when both fields are null', () => {
      const map = buildContractVariableMap(
        makeUser({ legalFullName: null, displayName: null as unknown as string }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(map.employeeName).toBe('не вказано')
    })

    it('employeeEmail resolves from email', () => {
      const map = buildContractVariableMap(
        makeUser({ email: 'alice@cc.com' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(map.employeeEmail).toBe('alice@cc.com')
    })

    it('role resolves to human-readable label', () => {
      const map = buildContractVariableMap(
        makeUser({ role: 'SENIOR' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(map.role).toBe('Senior')
    })

    it('salary resolves to "<amount> <currency>"', () => {
      const map = buildContractVariableMap(
        makeUser({ monthlySalary: '800.00', salaryCurrency: 'USD' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(map.salary).toBe('800 USD')
    })

    it('salary is "не вказано" when monthlySalary is null', () => {
      const map = buildContractVariableMap(
        makeUser({ monthlySalary: null }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(map.salary).toBe('не вказано')
    })

    it('walletUsdt resolves from walletUsdtErc20', () => {
      const wallet = '0xABC'
      const map = buildContractVariableMap(
        makeUser({ walletUsdtErc20: wallet }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(map.walletUsdt).toBe(wallet)
    })

    it('walletUsdt is "не вказано" when walletUsdtErc20 is null', () => {
      const map = buildContractVariableMap(
        makeUser({ walletUsdtErc20: null }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(map.walletUsdt).toBe('не вказано')
    })

    it('phone resolves from phone field', () => {
      const map = buildContractVariableMap(
        makeUser({ phone: '+380501234567' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(map.phone).toBe('+380501234567')
    })

    it('rnokpp resolves from bankUahRnokpp', () => {
      const map = buildContractVariableMap(
        makeUser({ bankUahRnokpp: '1234567890' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(map.rnokpp).toBe('1234567890')
    })

    it('registrationAddress resolves from registrationAddress field', () => {
      const map = buildContractVariableMap(
        makeUser({ registrationAddress: 'м. Київ, вул. Хрещатик, 1' }),
        LEGACY_COMPANY_DETAILS,
        FIXED_DATE,
      )
      expect(map.registrationAddress).toBe('м. Київ, вул. Хрещатик, 1')
    })
  })

  describe('onboardingDate (auto)', () => {
    it('resolves to YYYY-MM-DD from signedAt', () => {
      const map = buildContractVariableMap(makeUser(), LEGACY_COMPANY_DETAILS, FIXED_DATE)
      expect(map.onboardingDate).toBe('2026-06-04')
    })

    it('different signedAt produces different onboardingDate', () => {
      const map = buildContractVariableMap(
        makeUser(),
        LEGACY_COMPANY_DETAILS,
        new Date('2025-01-15T00:00:00Z'),
      )
      expect(map.onboardingDate).toBe('2025-01-15')
    })
  })

  describe('map result matches renderContractTemplate variables (PDF parity)', () => {
    it('buildContractVariableMap and renderContractTemplate produce identical standard variables', () => {
      const user = makeUser({
        legalFullName: 'Тест Тестовий',
        displayName: 'Test',
        email: 'test@cc.com',
        role: 'SENIOR',
        monthlySalary: '800.00',
        salaryCurrency: 'USD',
        walletUsdtErc20: '0xABC123',
        paymentMethod: 'USDT_ERC20',
        phone: '+380501111111',
        bankUahRnokpp: '1234567890',
        registrationAddress: 'Kyiv',
      })
      const map = buildContractVariableMap(user, LEGACY_COMPANY_DETAILS, FIXED_DATE)
      const { variables } = renderContractTemplate('', user, LEGACY_COMPANY_DETAILS, FIXED_DATE)
      // Every key in the rendered variables snapshot must match the map value exactly.
      for (const key of Object.keys(variables) as Array<keyof typeof variables>) {
        expect(map[key], `key: ${key}`).toBe(variables[key])
      }
    })
  })
})

describe('renderContractSnapshot', () => {
  const body = 'Share {{share}} %, mail {{mail}}, ref {{ref}}, name {{employeeName}}.'
  const AT = new Date('2026-01-02T00:00:00Z')
  const snap = (
    b: string,
    customValues: Record<string, string>,
    user = makeUser({ legalFullName: 'Тест Тестович' }),
  ) => renderContractSnapshot(b, user, LEGACY_COMPANY_DETAILS, AT, customValues)

  it('lists, sorted, the custom tokens whose saved value is a stub, blank or never saved', () => {
    const out = snap(body, { share: '[ВПИШИ: число]', mail: ' ' })
    expect(out.unfilledKeys).toEqual(['mail', 'ref', 'share'])
    expect(out.complete).toBe(false)
  })

  it('is incomplete when the only gap is a blank saved value (nothing left in the text)', () => {
    const out = snap('Mail {{mail}}.', { mail: '   ' })
    expect(out.snapshot).not.toMatch(/\{\{|\[ВПИШИ/)
    expect(out).toMatchObject({ unfilledKeys: ['mail'], complete: false })
  })

  it('never lists a standard variable, and lists a repeated token once', () => {
    expect(snap('{{ref}} {{ref}} {{employeeName}} {{onboardingDate}}', {}).unfilledKeys).toEqual([
      'ref',
    ])
  })

  it('ignores a stub in a custom value the body does not use', () => {
    const out = snap(body, { share: '40', mail: 'a@b.test', ref: 'x', unused: '[ВПИШИ: x]' })
    expect(out).toMatchObject({ unfilledKeys: [], complete: true })
  })

  it('does not read an inherited property as a saved value', () => {
    expect(snap('{{constructor}}', {}).unfilledKeys).toEqual(['constructor'])
  })

  // OD-7 (company-account removal S2): the snapshot is the rendered body only — no company
  // requisites section is appended.
  it('is the exact text sign writes: the rendered body, no requisites section', () => {
    const out = snap(body, { share: '40', mail: 'a@b.test', ref: 'https://x.test' })
    expect(out.snapshot).toBe('Share 40 %, mail a@b.test, ref https://x.test, name Тест Тестович.')
    expect(out.snapshot).not.toContain('Реквизиты компании')
    expect(out.variables.employeeName).toBe('Тест Тестович')
    expect(out).toMatchObject({ gapSource: null, complete: true })
  })

  describe('emptyCompanyKeys', () => {
    const user = makeUser({ legalFullName: 'Тест Тестович' })
    const keysFor = (b: string, company: ContractCompanyDetails) =>
      renderContractSnapshot(b, user, company, AT, {}).emptyCompanyKeys

    it('lists a blank company value only when the body uses its token', () => {
      const company = { ...STORED_COMPANY, companyBank: '', companyVat: ' ' }
      expect(keysFor('{{companyBank}} {{companyBank}} {{companyName}}', company)).toEqual([
        'companyBank',
      ])
      expect(keysFor('No tokens.', company)).toEqual([])
    })

    it('lists several in the order of the settings form', () => {
      const company = { ...STORED_COMPANY, companyBank: '', companyContactEmail: ' ' }
      expect(keysFor('{{companyBank}} {{companyContactEmail}}', company)).toEqual([
        'companyContactEmail',
        'companyBank',
      ])
    })

    it('never lists the email of a contract whose details have no such key', () => {
      expect(keysFor('{{companyContactEmail}}', LEGACY_COMPANY_DETAILS)).toEqual([])
    })

    it('does not make the snapshot incomplete: earlier ready contracts must still sign', () => {
      const out = renderContractSnapshot('{{companyBank}}', user, LEGACY_COMPANY_DETAILS, AT, {})
      expect(out).toMatchObject({
        emptyCompanyKeys: ['companyBank'],
        unfilledKeys: [],
        gapSource: null,
        complete: true,
      })
    })
  })

  // SO3-L / CR-L-2: the refusal says where the gap is — profile or body.
  describe('gapSource', () => {
    const stubUser = makeUser({ registrationAddress: '[ВПИШИ: адреса]' })

    it('is the profile for a stub in a profile value the body uses', () => {
      expect(snap('Addr {{registrationAddress}}.', {}, stubUser).gapSource).toBe('profile')
    })

    it('is the profile for a `{{word}}` held by a profile value the body uses', () => {
      const user = makeUser({ registrationAddress: '{{street}}' })
      expect(snap('Addr {{registrationAddress}}.', {}, user).gapSource).toBe('profile')
    })

    it('ignores a stub in a profile value the body does not use', () => {
      expect(snap('Body.', {}, stubUser)).toMatchObject({ gapSource: null, complete: true })
    })

    it('names the profile first when the body text has a stub too', () => {
      expect(snap('[ВПИШИ: x] {{registrationAddress}}', {}, stubUser).gapSource).toBe('profile')
    })

    it('is the body for a stub in the template text or a token left by a custom value', () => {
      expect(snap('Notice [ВПИШИ: link].', {}).gapSource).toBe('body')
      expect(snap('Ref {{ref}}.', { ref: '{{walletUsdt}}' }).gapSource).toBe('body')
    })

    it('is null for a clean body with nothing unfilled', () => {
      expect(snap('Body.', {})).toMatchObject({ gapSource: null, complete: true })
    })

    it('stays null for an unfilled custom value that left nothing in the text', () => {
      expect(snap('Mail {{mail}}.', { mail: ' ' })).toMatchObject({
        unfilledKeys: ['mail'],
        gapSource: null,
        complete: false,
      })
    })
  })

  it('is incomplete for a stub in the body text or a profile field', () => {
    expect(snap('Notice [ВПИШИ: link].', {})).toMatchObject({ unfilledKeys: [], complete: false })
    expect(
      snap('Addr {{registrationAddress}}', {}, makeUser({ registrationAddress: '[ВПИШИ' }))
        .complete,
    ).toBe(false)
  })

  it('is incomplete for a `{{word}}` token left in the snapshot by a value', () => {
    // Single-pass: a value holding a token stays literal, so the signed text would show it.
    expect(snap('Ref {{ref}}.', { ref: '{{walletUsdt}}' })).toMatchObject({
      unfilledKeys: [],
      complete: false,
    })
  })
})

// SO2-M-1: every seed template renders with zero leftover tokens once its declared custom
// variables are filled, so the new guard never refuses a seed by a template defect.
describe('seed contract templates', () => {
  const declared: Record<string, { key: string; defaultValue: string }[]> = {
    JUNIOR: JUNIOR_CONTRACT.customVariables,
    HR: HR_CONTRACT.customVariables,
    MANAGER: MANAGER_CONTRACT.customVariables,
  }
  const AT = new Date('2026-01-02T00:00:00Z')
  const userFor = (role: string) =>
    makeUser({
      role: role as ContractRenderUserContext['role'],
      legalFullName: 'Тест Тестович',
      dropSharePercent: role === 'DROP' ? 5 : null,
    })

  it.each(['SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'])(
    '%s renders complete once every declared custom variable is filled',
    (role) => {
      const body = CONTRACT_BODY[role]!
      expect(body.length).toBeGreaterThan(0)
      const filled = Object.fromEntries((declared[role] ?? []).map((cv) => [cv.key, 'fake']))
      const out = renderContractSnapshot(body, userFor(role), LEGACY_COMPANY_DETAILS, AT, filled)
      expect(out.unfilledKeys).toEqual([])
      expect(out.snapshot).not.toMatch(/\{\{[a-zA-Z0-9_]+\}\}/)
      expect(out.complete).toBe(true)
    },
  )

  it.each(['HR', 'MANAGER'])(
    '%s with no custom values saved (toolbar path) lists every declared variable',
    (role) => {
      const out = renderContractSnapshot(
        CONTRACT_BODY[role]!,
        userFor(role),
        LEGACY_COMPANY_DETAILS,
        AT,
        {},
      )
      // A declared key that is also a standard variable (e.g. `salaryCurrency`) resolves from
      // the profile, as in the preview, so it is never listed.
      const standard = buildContractVariableMap(userFor(role), LEGACY_COMPANY_DETAILS, AT)
      expect(out.unfilledKeys).toEqual(
        declared[role]!.map((cv) => cv.key)
          .filter((key) => !(key in standard))
          .sort(),
      )
      expect(out.complete).toBe(false)
    },
  )

  it.each(['JUNIOR', 'HR'])('%s with its defaults saved (fill form) is complete', (role) => {
    const defaults = Object.fromEntries(declared[role]!.map((cv) => [cv.key, cv.defaultValue]))
    expect(
      renderContractSnapshot(
        CONTRACT_BODY[role]!,
        userFor(role),
        LEGACY_COMPANY_DETAILS,
        AT,
        defaults,
      ).complete,
    ).toBe(true)
  })

  it('MANAGER with its defaults saved still refuses the `[ВПИШИ` stubs', () => {
    const defaults = Object.fromEntries(
      MANAGER_CONTRACT.customVariables.map((cv) => [cv.key, cv.defaultValue]),
    )
    const out = renderContractSnapshot(
      CONTRACT_BODY.MANAGER!,
      userFor('MANAGER'),
      LEGACY_COMPANY_DETAILS,
      AT,
      defaults,
    )
    expect(out.unfilledKeys).toEqual(
      expect.arrayContaining(['managerSharePercent', 'privacyNoticeRef']),
    )
    expect(out.complete).toBe(false)
  })
})
