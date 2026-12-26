import { TECHNICAL_ROLE_LABELS, type UserProfileDto } from '@crm/shared'
import type { FieldNotes } from '../form-issues'
import { PAYMENT_METHOD_LABELS, salaryText } from './money-changes'
import { PAYOUT_FIELDS } from './payout-check'
import type { EditRequest, UserFormValue } from './requests'

const NUMBERS = new Set([
  'monthlySalary',
  'seniorSharePercent',
  'dropSharePercent',
  'managerSharePercent',
])

/** One form for what the request sends and what the server returns for the same value. */
function plain(field: string, value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  if (Array.isArray(value)) return value.length > 0 ? JSON.stringify([...value].sort()) : null
  if (NUMBERS.has(field)) return String(Number(value))
  const text = String(value)
  if (field === 'telegram') return text.replace(/^@/, '')
  // Stryker disable next-line MethodExpression: any one case on both sides compares the same
  return field === 'email' ? text.toLowerCase() : text
}

const of = (user: UserProfileDto, field: string) =>
  plain(field, (user as unknown as Record<string, unknown>)[field])

/** The server already has this value of the request. */
export const isStored = (user: UserProfileDto, field: string, value: unknown): boolean =>
  plain(field, value) === of(user, field)

export type EditOutcome = 'saved' | 'unchanged' | 'conflict'

/**
 * What became of an edit without an answer (spec `users.md` §2.9.2), read from the profile as it is
 * now. Only the fields the save changed say anything: each of them holds the new value, still the
 * old one, or a third one, and then someone else changed it meanwhile.
 *
 * The team's HR are not in the profile. They go in the same write as the rest, so with other changed
 * fields those answer for them; alone they read as «unchanged», and sending them again is harmless.
 */
export function editOutcome(
  request: EditRequest,
  before: UserProfileDto,
  now: UserProfileDto,
): EditOutcome {
  let landed = false
  let kept = false
  for (const [field, value] of Object.entries(request)) {
    if (field === 'hrIds' || value === undefined) continue
    const wanted = plain(field, value)
    if (wanted === of(before, field)) continue
    // A new senior share waits for the senior: the proposal is what the save leaves.
    const proposed =
      field === 'seniorSharePercent' && plain(field, now.pendingSeniorShare?.percent) === wanted
    if (proposed || of(now, field) === wanted) landed = true
    else if (of(now, field) === of(before, field)) kept = true
    else return 'conflict'
  }
  return landed && !kept ? 'saved' : 'unchanged'
}

/**
 * «Ваше: …» for every field where the request and the server differ (R7-02). The payout details go
 * out as a set: what was in the form when it opened, as `before`, was not typed and gets no note.
 */
export function conflictNotes(
  request: EditRequest,
  value: UserFormValue,
  now: UserProfileDto,
  before: UserProfileDto,
): FieldNotes {
  const notes: Record<string, FieldNotes[string]> = {}
  const payout: readonly string[] = PAYOUT_FIELDS
  for (const [field, mine] of Object.entries(request)) {
    // The picked HR stay picked; the currency is part of the salary.
    if (field === 'hrIds' || field === 'salaryCurrency' || mine === undefined) continue
    if (plain(field, mine) === of(now, field)) continue
    if (field !== 'paymentMethod' && payout.includes(field) && isStored(before, field, mine))
      continue
    if (field === 'monthlySalary') {
      const text = salaryText(value.monthlySalary, value.salaryCurrency, request.monthlySalary)
      notes[field] = text === null ? [] : [text]
    } else if (field === 'technicalRoles') {
      notes[field] = (request.technicalRoles ?? []).map((role) => TECHNICAL_ROLE_LABELS[role])
    } else if (field === 'paymentMethod' && request.paymentMethod) {
      notes[field] = [PAYMENT_METHOD_LABELS[request.paymentMethod]]
    } else if (field.endsWith('Percent')) notes[field] = [`${String(mine)}%`]
    else notes[field] = [mine].flat().map((part) => String(part ?? ''))
  }
  // The fields of another method are not in the form: what was typed there stands with the method.
  if (notes['paymentMethod']) {
    const typed = payout.filter((field) => field !== 'paymentMethod' && notes[field])
    notes['paymentMethod'] = [
      ...notes['paymentMethod'],
      ...typed.flatMap((field) => notes[field] ?? []),
    ]
  }
  return notes
}
