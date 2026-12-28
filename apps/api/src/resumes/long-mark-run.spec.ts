import { foldAccents, normaliseContactText, stackTokens } from '@crm/shared'
import { describe, expect, it, vi } from 'vitest'
import { sentencesOf } from '../job-sourcing/funnel/layer1.text'
import { computeContentHash, type HashableFields } from '../job-sourcing/normalize/content-hash'
import { canonicalNativeId } from '../job-sourcing/normalize/identity-key'
import { listingItemSchema } from '../job-sourcing/providers/html/html-listing-item'
import { stripContacts } from '../job-sourcing/structuring/contact-strip'
import { headerFromUpload, NO_EXTRACTED_CONTACTS } from './resume-header-extraction'
import { redactContacts, scanContacts, type ContactContext } from './verification/contact-scan'

/**
 * Text from outside with a long run of combining marks. The native `normalize` is quadratic on it,
 * and the API is one event loop, so each of these functions held every request up for seconds.
 */

const ctx: ContactContext = {
  fullName: 'Mark Levin',
  emails: ['mark.levin@example.com'],
  telegram: '@mark_levin',
}
const noOverrides = { displayName: null, email: null, phone: null, telegram: null }
/** Marks of two combining classes in turn: every second one moves over all the others. */
const run = (length: number) => '\u0301\u0323'.repeat(length / 2)
/** The largest text a request can bring (`RESUME_LIMITS.extractionRawChars`). */
const LARGEST = 200_000
/** The largest vacancy text of a request (`DESCRIPTION_MD_MAX`), for the readers of several passes. */
const VACANCY = 50_000

const job = (descriptionMd: string): HashableFields => ({
  title: 'Engineer',
  companyName: 'Acme',
  location: null,
  descriptionMd,
  remote: null,
  employmentType: null,
  seniorityHint: null,
  tags: [],
  applicationUrl: null,
  dates: [],
})

describe('a long run of combining marks', () => {
  it.each<[string, number, (text: string) => unknown]>([
    ['headerFromUpload', LARGEST, (t) => headerFromUpload(NO_EXTRACTED_CONTACTS, t, noOverrides)],
    ['stripContacts', LARGEST, stripContacts],
    ['normaliseContactText', LARGEST, normaliseContactText],
    ['redactContacts', VACANCY, (t) => redactContacts(t, ctx)],
    ['scanContacts', VACANCY, (t) => scanContacts(t, ctx)],
    ['computeContentHash', LARGEST, (t) => computeContentHash(job(t))],
    ['sentencesOf', LARGEST, sentencesOf],
    ['stackTokens', LARGEST, stackTokens],
    ['canonicalNativeId', LARGEST, canonicalNativeId],
    ['listingItemSchema', LARGEST, (id) => listingItemSchema.safeParse({ id, postingUrl: '/1' })],
  ])('%s is not quadratic on %i characters', { timeout: 180_000 }, (_, length, read) => {
    const text = `a${run(length)}`
    // CPU time: on a loaded machine the wall clock grows with no change to the code.
    const start = process.cpuUsage()
    read(text)
    const { user, system } = process.cpuUsage(start)
    expect((user + system) / 1000).toBeLessThan(3000)
  })

  it.each([
    ['the name', 'Mark Levin'],
    ['the email', 'mark.levin@example.com'],
    ['the handle', '@mark_levin'],
    ['a phone', '+380 67 123 45 67'],
  ])('does not hide %s', (_, contact) => {
    const marks = run(1000)
    const letters = /mark|levin|123/iu
    expect(redactContacts(`${contact} ${marks} x`, ctx)).not.toMatch(letters)
    expect(redactContacts(`x${marks} ${contact}`, ctx)).not.toMatch(letters)
    expect(redactContacts(`${contact}${marks} x`, ctx)).not.toMatch(letters)
  })

  it.each<[string, (text: string) => unknown]>([
    ['foldAccents', (t) => foldAccents(t)],
    ['scanContacts', (t) => scanContacts(t, ctx)],
  ])('%s reads the order of the marks once, not for each letter', (_, read) => {
    // 31 different marks on every letter: each letter is a long run of its own
    const letter = 'a' + Array.from({ length: 31 }, (_, i) => String.fromCharCode(768 + i)).join('')
    const calls = (letters: number) => {
      const normalize = vi.spyOn(String.prototype, 'normalize')
      read(letter.repeat(letters))
      const count = normalize.mock.calls.length
      normalize.mockRestore()
      return count
    }
    expect((calls(40) - calls(20)) / 20).toBeLessThan(200)
  })

  it('hashes as the same text with its marks in canonical order', () => {
    const ordered = run(1000).normalize('NFC')
    expect(ordered).not.toBe(run(1000))
    expect(computeContentHash(job(`a ${run(1000)}`))).toBe(computeContentHash(job(`a ${ordered}`)))
  })

  it.each([
    ['plain', ' 4417-Senior_Dev '],
    ['precomposed', 'caf\u00e9-12'],
    ['decomposed', 'cafe\u0301-12'],
    ['marks out of order', 'a\u0301\u0323-12'],
    ['Hangul letters', '\u1112\u1161\u11ab-12'],
    ['a run of 200 marks', `12-a${run(200)}`],
    ['half a surrogate pair', 'x\ud800-e\u0301'],
  ])('gives a stored id of %s as the native call gives it', (_, raw) => {
    const stored = raw.normalize('NFC').trim()
    expect(canonicalNativeId(raw)).toBe(stored)
    expect(listingItemSchema.parse({ id: raw, postingUrl: '/1' }).id).toBe(stored)
  })
})
