/** A refusal the transaction sheet can show is two sentences, never one joined by a long dash. */
import { API_ERROR_MESSAGES } from '@crm/shared'
import { i18n } from '@lingui/core'
import { describe, expect, it } from 'vitest'
import { getUserFacingErrorMessage, translateZodCode } from '@/lib/axios-utils'
import { loadCatalog } from '@/test/i18n'

const CODES = [
  'FINANCE_ADMIN_NO_SALARY',
  'FINANCE_DROP_PROJECT_ADMIN_INCOME_FORBIDDEN',
  'FINANCE_USDT_PROJECT_WRONG_INCOME_ROUTE',
  'FINANCE_INCOME_RECEIVER_ARCHIVED',
  'FINANCE_SALARY_RECEIVER_ARCHIVED',
  'FINANCE_TRANSFER_RECEIVER_ARCHIVED',
  'FINANCE_TRANSFER_RECIPIENT_MUST_BE_ADMIN',
  'FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN',
  'FINANCE_PAYER_ADMIN_ARCHIVED',
  'FINANCE_RECIPIENT_MUST_BE_ADMIN',
  'FINANCE_RECIPIENT_ADMIN_ARCHIVED',
  'FINANCE_OBLIGATION_CLOSE_SOURCE_NOT_PENDING',
  'FINANCE_TX_DATE_BACKDATE_REASON_REQUIRED',
  'FINANCE_TX_DATE_INVALID',
  'FINANCE_TX_DATE_TOO_OLD',
  'FINANCE_TX_HASH_ALREADY_CONSUMED',
  'FINANCE_TX_HASH_INVALID',
  'DOCUMENT_CONTENT_TYPE_MISMATCH',
  'DOCUMENT_CONTENT_UNRECOGNIZED',
  'DOCUMENT_FILE_FIELD_MISSING',
  'DOCUMENT_MULTIPART_REQUIRED',
] as const

describe.each(['uk', 'en'] as const)('the refusals of the sheet, %s', (locale) => {
  it.each(CODES)('%s', async (code) => {
    await loadCatalog(locale)
    const text = i18n._(API_ERROR_MESSAGES[code])
    expect(text).not.toMatch(/^api-error\./)
    expect(text).not.toContain('—')
  })

  it.each(['TRANSACTION_AMOUNT_TOO_SMALL', 'TRANSACTION_AMOUNT_TOO_MANY_DECIMALS'] as const)(
    'zod %s',
    async (code) => {
      await loadCatalog(locale)
      expect(translateZodCode(code)).not.toContain('—')
    },
  )

  // `amountTextError` belongs to every amount field of the app and keeps its own text.
  it('an error of the server', async () => {
    await loadCatalog(locale)
    const failure = { isAxiosError: true, response: { status: 500, data: {} } }
    expect(getUserFacingErrorMessage(failure)).not.toContain('—')
  })
})
