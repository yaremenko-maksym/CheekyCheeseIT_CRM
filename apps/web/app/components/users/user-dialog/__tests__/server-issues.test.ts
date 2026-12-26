import { beforeEach, describe, expect, it } from 'vitest'
import { loadCatalog } from '@/test/i18n'
import type { UserFormValue } from '../requests'
import { fieldRefusals } from '../server-issues'

const values = { email: 'a@example.com', displayName: 'Ірина', phone: '' } as UserFormValue
const HR = ['hr-1']
const sent = { values, hrIds: HR }
const refusal = (errors: unknown, status = 400) => ({ response: { status, data: { errors } } })
const read = (error: unknown, value = values, hrIds = HR) =>
  fieldRefusals(error, sent, value, hrIds)

beforeEach(() => loadCatalog('uk'))

describe('fieldRefusals', () => {
  it('the first message of every named field, in the viewer’s language', () => {
    const errors = [
      { path: 'displayName', code: 'DISPLAY_NAME_MIN' },
      { path: 'displayName', code: 'TEXT_TOO_LONG' },
      { path: 'phone.number', code: 'PHONE_INVALID' },
      { path: 'hrIds.0', code: 'HR_REQUIRED_MIN' },
    ]
    const result = read(refusal(errors))
    expect(result?.all).toBe(true)
    expect(Object.keys(result?.issues ?? {})).toEqual(['displayName', 'phone', 'hrIds'])
    expect(result?.issues.displayName).toBe('Ім’я: мінімум 2 символи')
  })

  it('a code this client does not know still marks the field', () => {
    const result = read(refusal([{ path: 'email', code: 'FROM_A_NEWER_API', message: 'English' }]))
    expect(result?.issues.email).toMatch(/[а-яіїє]/)
  })

  it('a field the form does not have leaves the general alert', () => {
    const errors = [{ path: 'email', code: 'EMAIL_INVALID' }, { path: 'secret' }]
    expect(read(refusal(errors))).toMatchObject({
      all: false,
      issues: { email: expect.any(String) },
    })
    expect(read(refusal([{ path: 'secret' }]))).toBeNull()
  })

  it('a changed field is not refused any more', () => {
    const errors = [{ path: 'email' }, { path: 'hrIds' }]
    const changed = { ...values, email: 'b@example.com' }
    expect(Object.keys(read(refusal(errors), changed)?.issues ?? {})).toEqual(['hrIds'])
    expect(read(refusal(errors), changed)?.all).toBe(true)
    expect(read(refusal(errors), changed, ['hr-2'])).toBeNull()
  })

  it.each([
    ['another status', refusal([{ path: 'email' }], 409)],
    ['no answer', new Error('offline')],
    ['no list', refusal(undefined)],
    ['no body', { response: { status: 400 } }],
  ])('%s names no field', (_, error) => {
    expect(read(error)).toBeNull()
  })
})
