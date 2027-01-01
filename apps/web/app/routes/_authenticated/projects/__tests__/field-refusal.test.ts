import { beforeAll, describe, expect, it } from 'vitest'
import { loadCatalog } from '@/test/i18n'
import { fieldRefusal } from '../field-refusal'

const refusal = (code: string) => ({
  response: { status: 400, data: { statusCode: 400, code, message: 'refused' } },
})

describe('fieldRefusal', () => {
  beforeAll(() => loadCatalog('uk'))

  it('names the field and the text of a refusal about its value', () => {
    expect(fieldRefusal(refusal('SENIOR_NOT_FOUND'))).toEqual({
      field: 'seniorId',
      text: 'Сеньйора не знайдено',
    })
    expect(fieldRefusal(refusal('LOGO_DOCUMENT_DELETED'))).toEqual({
      field: 'logoDocumentId',
      text: 'Документ логотипа видалено',
    })
  })

  it.each(['DROP_NOT_FOUND', 'USER_NOT_DROP', 'DROP_ARCHIVED'])('%s is about the drop', (code) => {
    expect(fieldRefusal(refusal(code))?.field).toBe('dropId')
  })

  it.each([
    ['a refusal about no field', refusal('PROJECT_NOT_FOUND')],
    ['an error without a code', new Error('boom')],
    ['no error', undefined],
  ])('%s is null', (_what, error) => {
    expect(fieldRefusal(error)).toBeNull()
  })
})
