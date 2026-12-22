import { describe, expect, it } from 'vitest'
import {
  COMPANY_DETAIL_KEYS,
  COMPANY_DETAIL_LABELS,
  companyDetailsResponseSchema,
  companyDetailsSchema,
  updateCompanyDetailsSchema,
  type CompanyDetails,
  type CompanyDetailKey,
} from './company-details'
import { zodIssueCode } from './zod-errors'

describe('COMPANY_DETAIL_LABELS', () => {
  it('names every field, with an id taken from its key', () => {
    expect(COMPANY_DETAIL_LABELS).toEqual({
      companyName: { id: 'company-detail.companyName', message: 'Назва компанії' },
      companyLegalName: { id: 'company-detail.companyLegalName', message: 'Юридична назва' },
      companyAddress: { id: 'company-detail.companyAddress', message: 'Адреса' },
      companyCountry: { id: 'company-detail.companyCountry', message: 'Країна' },
      companyContactEmail: {
        id: 'company-detail.companyContactEmail',
        message: 'Контактний email',
      },
      companyRegNumber: { id: 'company-detail.companyRegNumber', message: 'Реєстраційний номер' },
      companyVat: { id: 'company-detail.companyVat', message: 'VAT-номер' },
      companyBank: { id: 'company-detail.companyBank', message: 'Банківські реквізити' },
      companyAuthorityBasis: {
        id: 'company-detail.companyAuthorityBasis',
        message: 'Підстава повноважень',
      },
    })
  })
})

const VALID: CompanyDetails = {
  companyName: 'Cheeky Cheese IT',
  companyLegalName: 'Test Legal Entity LLC',
  companyAddress: 'Test Street 1, Test City',
  companyCountry: 'Netherlands',
  companyContactEmail: 'contracts@example.com',
  companyRegNumber: 'TEST-REG-000',
  companyVat: 'TEST-VAT-000',
  companyBank: 'Test Bank\nIBAN TEST-000',
  companyAuthorityBasis: 'Charter',
}

const REQUIRED_KEYS = [
  'companyName',
  'companyLegalName',
  'companyAddress',
  'companyCountry',
] as const
const OPTIONAL_KEYS = [
  'companyContactEmail',
  'companyRegNumber',
  'companyVat',
  'companyBank',
  'companyAuthorityBasis',
] as const

const MAX_LENGTHS: Record<CompanyDetailKey, number> = {
  companyName: 200,
  companyLegalName: 200,
  companyAddress: 300,
  companyCountry: 100,
  companyContactEmail: 254,
  companyRegNumber: 100,
  companyVat: 100,
  companyBank: 1000,
  companyAuthorityBasis: 500,
}

function parseWith(patch: Partial<Record<CompanyDetailKey, unknown>>) {
  return companyDetailsSchema.safeParse({ ...VALID, ...patch })
}

function parseOk(patch: Partial<Record<CompanyDetailKey, unknown>>): CompanyDetails {
  return companyDetailsSchema.parse({ ...VALID, ...patch })
}

function issueOf(patch: Partial<Record<CompanyDetailKey, unknown>>, field: CompanyDetailKey) {
  const result = parseWith(patch)
  expect(result.success).toBe(false)
  if (result.success) return undefined
  return result.error.issues.find((issue) => issue.path[0] === field)
}

// 64-char local part + 189-char domain = 254; the second one is 255.
const EMAIL_AT_LIMIT = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'b'.repeat(63)}.${'b'.repeat(57)}.com`
const EMAIL_OVER_LIMIT = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'b'.repeat(63)}.${'b'.repeat(58)}.com`

describe('COMPANY_DETAIL_KEYS', () => {
  it('is the fixed nine-key list in the agreed order', () => {
    expect(COMPANY_DETAIL_KEYS).toEqual([
      'companyName',
      'companyLegalName',
      'companyAddress',
      'companyCountry',
      'companyContactEmail',
      'companyRegNumber',
      'companyVat',
      'companyBank',
      'companyAuthorityBasis',
    ])
  })
})

describe('companyDetailsSchema', () => {
  it('parses a valid set of details', () => {
    const result = companyDetailsSchema.parse(VALID)
    expect(result).toEqual(VALID)
  })

  it('CompanyDetails is assignable to Record<CompanyDetailKey, string>', () => {
    const details: CompanyDetails = VALID
    const record: Record<CompanyDetailKey, string> = details
    expect(Object.keys(record).sort()).toEqual([...COMPANY_DETAIL_KEYS].sort())
  })

  it.each(COMPANY_DETAIL_KEYS)('requires the %s key to be present', (key) => {
    const rest: Record<string, unknown> = { ...VALID }
    delete rest[key]
    expect(companyDetailsSchema.safeParse(rest).success).toBe(false)
  })

  describe.each(REQUIRED_KEYS)('%s is required', (field) => {
    it('rejects an empty string with COMPANY_DETAIL_REQUIRED', () => {
      expect(issueOf({ [field]: '' }, field)?.message).toBe('zod.COMPANY_DETAIL_REQUIRED')
    })

    it('rejects whitespace-only text with COMPANY_DETAIL_REQUIRED', () => {
      expect(issueOf({ [field]: '   ' }, field)?.message).toBe('zod.COMPANY_DETAIL_REQUIRED')
    })
  })

  describe.each(OPTIONAL_KEYS)('%s is optional', (field) => {
    it('accepts an empty string', () => {
      expect(parseOk({ [field]: '' })[field]).toBe('')
    })
  })

  it('trims every single-line field', () => {
    const data = parseOk({
      companyName: '  Test B.V. & Co. "North" (2), Str. 4/5, +31-000  ',
      companyLegalName: '  Test Legal Entity LLC  ',
      companyAddress: '  Test Street 1  ',
      companyCountry: '  Netherlands  ',
      companyContactEmail: '  contracts@example.com  ',
      companyRegNumber: '  TEST-REG-000  ',
      companyVat: '  TEST-VAT-000  ',
      companyAuthorityBasis: '  Charter  ',
    })
    expect(data.companyName).toBe('Test B.V. & Co. "North" (2), Str. 4/5, +31-000')
    expect(data.companyLegalName).toBe('Test Legal Entity LLC')
    expect(data.companyAddress).toBe('Test Street 1')
    expect(data.companyCountry).toBe('Netherlands')
    expect(data.companyContactEmail).toBe('contracts@example.com')
    expect(data.companyRegNumber).toBe('TEST-REG-000')
    expect(data.companyVat).toBe('TEST-VAT-000')
    expect(data.companyAuthorityBasis).toBe('Charter')
  })

  it('accepts ordinary punctuation in a single-line field', () => {
    const result = parseWith({ companyName: 'Test B.V. & Co. "North" (2), Str. 4/5, +31-000' })
    expect(result.success).toBe(true)
  })

  describe('max length', () => {
    it.each(COMPANY_DETAIL_KEYS)('%s accepts exactly the limit', (field) => {
      const value =
        field === 'companyContactEmail' ? EMAIL_AT_LIMIT : 'a'.repeat(MAX_LENGTHS[field])
      expect(value).toHaveLength(MAX_LENGTHS[field])
      expect(parseWith({ [field]: value }).success).toBe(true)
    })

    it.each(COMPANY_DETAIL_KEYS)(
      '%s rejects one character over the limit as TEXT_TOO_LONG',
      (field) => {
        const value =
          field === 'companyContactEmail' ? EMAIL_OVER_LIMIT : 'a'.repeat(MAX_LENGTHS[field] + 1)
        expect(value).toHaveLength(MAX_LENGTHS[field] + 1)
        const issue = issueOf({ [field]: value }, field)
        expect(issue).toBeDefined()
        expect(zodIssueCode(issue!)).toBe('TEXT_TOO_LONG')
      },
    )

    it('measures the limit after trimming', () => {
      const value = `  ${'a'.repeat(MAX_LENGTHS.companyName)}  `
      expect(parseWith({ companyName: value }).success).toBe(true)
    })
  })

  describe('companyContactEmail', () => {
    it.each(['not-an-email', 'contracts@', 'contracts@example', 'a b@example.com'])(
      'rejects %s with EMAIL_INVALID',
      (email) => {
        expect(issueOf({ companyContactEmail: email }, 'companyContactEmail')?.message).toBe(
          'zod.EMAIL_INVALID',
        )
      },
    )

    it('accepts an empty string after trimming spaces', () => {
      expect(parseOk({ companyContactEmail: '   ' }).companyContactEmail).toBe('')
    })
  })

  describe('forbidden contract markup', () => {
    const MARKUP = [
      'a {{token}} b',
      'a }} b',
      '[ВПИШИ: name]',
      '[впиши: name]',
      'a | b',
      'a `b`',
      'a **b**',
      'a <b>',
      'a\u0000b',
      'a\u001Fb',
      'a\u2028b',
      'a\u2029b',
    ]
    const LEADING = ['#Title', '>quote', '- item', '* item', '_item']

    it.each([...MARKUP, ...LEADING])('rejects %j in a single-line field', (value) => {
      expect(issueOf({ companyName: value }, 'companyName')?.message).toBe(
        'zod.COMPANY_DETAIL_MARKUP',
      )
    })

    it.each([...MARKUP, ...LEADING])('rejects %j in companyBank', (value) => {
      expect(issueOf({ companyBank: value }, 'companyBank')?.message).toBe(
        'zod.COMPANY_DETAIL_MARKUP',
      )
    })

    it('applies the leading-character rule to the whole bank value only', () => {
      const result = parseWith({ companyBank: 'Test Bank\n#2 account\n- note' })
      expect(result.success).toBe(true)
    })
  })

  describe('line breaks', () => {
    it.each(['Test\nBank', 'Test\rBank', 'Test\r\nBank'])(
      'rejects %j in companyName with COMPANY_DETAIL_SINGLE_LINE',
      (value) => {
        expect(issueOf({ companyName: value }, 'companyName')?.message).toBe(
          'zod.COMPANY_DETAIL_SINGLE_LINE',
        )
      },
    )

    it('allows line breaks in companyBank', () => {
      const result = parseWith({ companyBank: 'Test Bank\nIBAN TEST-000' })
      expect(result.success).toBe(true)
    })
  })

  describe('companyBank normalisation', () => {
    it('converts CRLF and CR to LF, trims every line and drops blank lines', () => {
      const raw = '  Test Bank  \r\n\r\n  IBAN TEST-000 \r  SWIFT TEST-XXX \n   \n  '
      expect(parseOk({ companyBank: raw }).companyBank).toBe(
        'Test Bank\nIBAN TEST-000\nSWIFT TEST-XXX',
      )
    })

    it('accepts a bank value that is only whitespace and blank lines as empty', () => {
      expect(parseOk({ companyBank: ' \r\n \n  ' }).companyBank).toBe('')
    })
  })
})

describe('updateCompanyDetailsSchema', () => {
  const update = { ...VALID, expectedVersion: 0 }

  it('accepts the nine keys plus a non-negative integer expectedVersion', () => {
    expect(updateCompanyDetailsSchema.parse(update)).toEqual(update)
    expect(updateCompanyDetailsSchema.safeParse({ ...update, expectedVersion: 3 }).success).toBe(
      true,
    )
  })

  it('rejects a missing expectedVersion', () => {
    const { expectedVersion: _omitted, ...rest } = update
    void _omitted
    const result = updateCompanyDetailsSchema.safeParse(rest)
    expect(result.success).toBe(false)
    expect(result.error?.issues.map((issue) => issue.path[0])).toContain('expectedVersion')
  })

  it.each([-1, 1.5, Number.NaN])('rejects expectedVersion %s', (expectedVersion) => {
    const result = updateCompanyDetailsSchema.safeParse({ ...update, expectedVersion })
    expect(result.success).toBe(false)
    expect(result.error?.issues.map((issue) => issue.path[0])).toContain('expectedVersion')
  })

  it('rejects invalid field values the same way as companyDetailsSchema', () => {
    const result = updateCompanyDetailsSchema.safeParse({ ...update, companyName: '' })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toBe('zod.COMPANY_DETAIL_REQUIRED')
  })
})

describe('companyDetailsResponseSchema', () => {
  const response = { ...VALID, version: 0, updatedAt: null }

  it('accepts null updatedAt', () => {
    expect(companyDetailsResponseSchema.parse(response)).toEqual(response)
  })

  it('accepts a string updatedAt', () => {
    const withString = { ...response, updatedAt: '2026-01-01T00:00:00.000Z' }
    expect(companyDetailsResponseSchema.parse(withString)).toEqual(withString)
  })

  it('accepts a Date updatedAt the way other response schemas do', () => {
    const withDate = { ...response, updatedAt: new Date('2026-01-01T00:00:00.000Z') }
    expect(companyDetailsResponseSchema.safeParse(withDate).success).toBe(true)
  })

  it('rejects a negative or fractional version', () => {
    expect(companyDetailsResponseSchema.safeParse({ ...response, version: -1 }).success).toBe(false)
    expect(companyDetailsResponseSchema.safeParse({ ...response, version: 1.5 }).success).toBe(
      false,
    )
  })
})
