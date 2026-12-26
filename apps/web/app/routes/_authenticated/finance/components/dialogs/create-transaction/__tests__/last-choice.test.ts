import { beforeEach, expect, it, vi } from 'vitest'
import { readLastChoice, saveLastChoice, type LastChoice } from '../last-choice'

const CHOICE: LastChoice = { type: 'EXPENSE', currency: 'EUR', projectId: 'p-1' }
const KINDS = ['ADMIN_INCOME', 'EXPENSE'] as const

beforeEach(() => localStorage.clear())

it('gives back what the same person saved, and nothing to another one', () => {
  saveLastChoice('a', CHOICE)
  expect(readLastChoice('a', KINDS)).toEqual(CHOICE)
  expect(readLastChoice('b', KINDS)).toBeNull()
})

it('a kind the role does not create any more counts as nothing', () => {
  saveLastChoice('a', CHOICE)
  expect(readLastChoice('a', ['SALARY'])).toBeNull()
})

it('a blocked storage neither breaks the save nor the read', () => {
  const blocked = () => {
    throw new Error('SecurityError')
  }
  vi.stubGlobal('localStorage', { setItem: blocked, getItem: blocked })
  expect(() => saveLastChoice('a', CHOICE)).not.toThrow()
  expect(readLastChoice('a', KINDS)).toBeNull()
  vi.unstubAllGlobals()
})
