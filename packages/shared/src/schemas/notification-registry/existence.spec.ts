import { describe, expect, it } from 'vitest'
import {
  NOTIFICATION_EXISTENCE_RULES,
  notificationExistenceRule,
  type NotificationExistenceRules,
} from './existence'
import { NEW_NOTIFICATION_TYPES } from './types'

describe('notification existence rules', () => {
  it.each(NEW_NOTIFICATION_TYPES)(
    '%s: only DOCUMENT_SIGN_REQUIRED means "still awaits a signature"',
    (type) => {
      expect(notificationExistenceRule(type)).toBe(
        type === 'DOCUMENT_SIGN_REQUIRED' ? 'AWAITS_SIGNATURE' : 'ROW_EXISTS',
      )
    },
  )

  it.each(['SOME_FUTURE_TYPE', 'toString'])('an unknown type (%s) has the plain rule', (type) => {
    expect(notificationExistenceRule(type)).toBe('ROW_EXISTS')
  })

  it('a map that misses a type does not compile', () => {
    const { DOCUMENT_SIGN_REQUIRED: omitted, ...incomplete } = NOTIFICATION_EXISTENCE_RULES
    // @ts-expect-error a notification type without an entry must fail the typecheck
    const rules: NotificationExistenceRules = incomplete
    expect(omitted).toBe('AWAITS_SIGNATURE')
    expect(Object.keys(rules)).toHaveLength(NEW_NOTIFICATION_TYPES.length - 1)
  })
})
