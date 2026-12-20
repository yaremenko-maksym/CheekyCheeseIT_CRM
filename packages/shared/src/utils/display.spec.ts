import { describe, it, expect } from 'vitest'
import { getInitials, formatRole } from './display'

describe('getInitials', () => {
  it('returns two initials for a full name', () => {
    expect(getInitials('John Doe')).toBe('JD')
  })

  it('returns one initial for a single-word name', () => {
    expect(getInitials('Maksym')).toBe('M')
  })

  it('takes only the first two words', () => {
    expect(getInitials('Anna Maria Petrova')).toBe('AM')
  })

  it('handles extra whitespace', () => {
    expect(getInitials('  Ivan   Ivanov  ')).toBe('II')
  })

  it('returns empty string for empty input', () => {
    expect(getInitials('')).toBe('')
  })

  it('uppercases initials', () => {
    expect(getInitials('alice bob')).toBe('AB')
  })
})

describe('formatRole', () => {
  it('formats each role correctly', () => {
    expect(formatRole('ADMIN')).toBe('Admin')
    expect(formatRole('SENIOR')).toBe('Senior')
    expect(formatRole('JUNIOR')).toBe('Junior')
    expect(formatRole('HR')).toBe('HR')
    expect(formatRole('DROP')).toBe('Drop')
    expect(formatRole('MANAGER')).toBe('Manager')
  })
})
