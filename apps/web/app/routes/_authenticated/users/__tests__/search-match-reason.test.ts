import { describe, expect, it } from 'vitest'
import { searchMatchReason } from '../users-search'

// Spec §2.1 (M13): a row matched only through a field it does not show gets one reason line.
describe('searchMatchReason', () => {
  const user = {
    displayName: 'Anna Koval',
    email: 'anna@x.test',
    telegram: '@annak',
    techStack: ['React', 'Node'],
  }

  it('is null without a query or when a shown field matches', () => {
    expect(searchMatchReason(user, '')).toBeNull()
    expect(searchMatchReason(user, '   ')).toBeNull()
    expect(searchMatchReason(user, 'koval')).toBeNull()
    expect(searchMatchReason(user, 'anna')).toBeNull()
    expect(searchMatchReason(user, 'x.test')).toBeNull()
    // One shown field is enough, also when a hidden one matches too.
    const shown = { ...user, telegram: '@zed' }
    expect(searchMatchReason({ ...shown, displayName: 'Zed' }, 'zed')).toBeNull()
    expect(searchMatchReason({ ...shown, email: 'zed@x.test' }, 'zed')).toBeNull()
  })

  it('names Telegram when only the handle matches', () => {
    expect(searchMatchReason(user, ' AK ')).toEqual({ kind: 'telegram', text: '@annak' })
  })

  it('names the tech stack when only it matches, and prefers Telegram when both do', () => {
    expect(searchMatchReason(user, 'node')).toEqual({ kind: 'tech', text: 'React, Node' })
    expect(searchMatchReason({ ...user, telegram: '@react_fan' }, 'react')).toEqual({
      kind: 'telegram',
      text: '@react_fan',
    })
  })

  it('is null when nothing matches or the hidden fields are empty', () => {
    expect(searchMatchReason(user, 'zzz')).toBeNull()
    expect(searchMatchReason({ ...user, telegram: null, techStack: null }, 'ak')).toBeNull()
  })
})
