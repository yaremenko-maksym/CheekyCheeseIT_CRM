import { z } from 'zod'
import type { MessageDescriptor } from '@lingui/core'
import { UNFILLED_PLACEHOLDER_MARKER } from './employee-contracts'

/**
 * Company details printed in contracts, edited by ADMIN on the company details page.
 * One key set everywhere: form, API, storage snapshot and contract tokens.
 */
export const COMPANY_DETAIL_KEYS = [
  'companyName',
  'companyLegalName',
  'companyAddress',
  'companyCountry',
  'companyContactEmail',
  'companyRegNumber',
  'companyVat',
  'companyBank',
  'companyAuthorityBasis',
] as const

export type CompanyDetailKey = (typeof COMPANY_DETAIL_KEYS)[number]

/* eslint-disable lingui/no-unlocalized-strings --
   descriptors with explicit ids, extracted through the i18n comment (as in contracts.ts) */
/** Field names on the company details page; the mark-ready refusal names fields the same way. */
export const COMPANY_DETAIL_LABELS: Record<CompanyDetailKey, MessageDescriptor> = {
  companyName: /* i18n */ {
    id: 'company-detail.companyName',
    message: 'Назва компанії',
  },
  companyLegalName: /* i18n */ {
    id: 'company-detail.companyLegalName',
    message: 'Юридична назва',
  },
  companyAddress: /* i18n */ {
    id: 'company-detail.companyAddress',
    message: 'Адреса',
  },
  companyCountry: /* i18n */ {
    id: 'company-detail.companyCountry',
    message: 'Країна',
  },
  companyContactEmail: /* i18n */ {
    id: 'company-detail.companyContactEmail',
    message: 'Контактний email',
  },
  companyRegNumber: /* i18n */ {
    id: 'company-detail.companyRegNumber',
    message: 'Реєстраційний номер',
  },
  companyVat: /* i18n */ {
    id: 'company-detail.companyVat',
    message: 'VAT-номер',
  },
  companyBank: /* i18n */ {
    id: 'company-detail.companyBank',
    message: 'Банківські реквізити',
  },
  companyAuthorityBasis: /* i18n */ {
    id: 'company-detail.companyAuthorityBasis',
    message: 'Підстава повноважень',
  },
}
/* eslint-enable lingui/no-unlocalized-strings */

const REQUIRED_KEYS: readonly CompanyDetailKey[] = [
  'companyName',
  'companyLegalName',
  'companyAddress',
  'companyCountry',
]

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

// Values are substituted into contract markdown in a single pass, so anything that
// could act as markup, a token or a line-start marker is refused at save time.
const FORBIDDEN_MARKUP = ['{{', '}}', '|', '`', '**', '<'] as const
const LEADING_MARKUP = /^[#>*_-]/
const LINE_BREAK = /[\r\n]/
// Control characters (tab included) except LF and CR, plus the two Unicode line separators.
const CONTROL_OR_LINE_SEPARATOR = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u2028\u2029]/
const UNFILLED_MARKER_LOWER = UNFILLED_PLACEHOLDER_MARKER.toLowerCase()

function hasContractMarkup(value: string): boolean {
  if (FORBIDDEN_MARKUP.some((token) => value.includes(token))) return true
  if (value.toLowerCase().includes(UNFILLED_MARKER_LOWER)) return true
  return CONTROL_OR_LINE_SEPARATOR.test(value) || LEADING_MARKUP.test(value)
}

/** CRLF/CR to LF, every line trimmed, blank lines dropped, joined with LF. */
function normalizeCompanyBank(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join('\n')
}

function companyDetailField(key: CompanyDetailKey) {
  const required = REQUIRED_KEYS.includes(key)
  const multiline = key === 'companyBank'
  const base = z
    .string()
    .transform((value) => (multiline ? normalizeCompanyBank(value) : value.trim()))
    .pipe(
      z
        .string()
        .min(required ? 1 : 0, 'zod.COMPANY_DETAIL_REQUIRED')
        .max(MAX_LENGTHS[key])
        .refine((value) => multiline || !LINE_BREAK.test(value), 'zod.COMPANY_DETAIL_SINGLE_LINE')
        .refine((value) => !hasContractMarkup(value), 'zod.COMPANY_DETAIL_MARKUP'),
    )
  if (key !== 'companyContactEmail') return base
  return base.refine(
    (value) => value === '' || z.email().safeParse(value).success,
    'zod.EMAIL_INVALID',
  )
}

export const companyDetailsSchema = z.object({
  companyName: companyDetailField('companyName'),
  companyLegalName: companyDetailField('companyLegalName'),
  companyAddress: companyDetailField('companyAddress'),
  companyCountry: companyDetailField('companyCountry'),
  companyContactEmail: companyDetailField('companyContactEmail'),
  companyRegNumber: companyDetailField('companyRegNumber'),
  companyVat: companyDetailField('companyVat'),
  companyBank: companyDetailField('companyBank'),
  companyAuthorityBasis: companyDetailField('companyAuthorityBasis'),
})

export type CompanyDetails = z.infer<typeof companyDetailsSchema>

/** PUT /api/company-details — all nine keys plus the version the admin saw. */
export const updateCompanyDetailsSchema = companyDetailsSchema.extend({
  expectedVersion: z.number().int().min(0),
})

export type UpdateCompanyDetailsDto = z.infer<typeof updateCompanyDetailsSchema>

/** GET /api/company-details — stored values as plain strings. */
export const companyDetailsResponseSchema = z.object({
  companyName: z.string(),
  companyLegalName: z.string(),
  companyAddress: z.string(),
  companyCountry: z.string(),
  companyContactEmail: z.string(),
  companyRegNumber: z.string(),
  companyVat: z.string(),
  companyBank: z.string(),
  companyAuthorityBasis: z.string(),
  version: z.number().int().min(0),
  updatedAt: z.string().or(z.date()).nullable(),
})

export type CompanyDetailsResponse = z.infer<typeof companyDetailsResponseSchema>
