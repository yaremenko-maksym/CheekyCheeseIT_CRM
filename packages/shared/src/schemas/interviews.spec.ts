/**
 * interviews.spec.ts — unit tests for mySalaryStateSchema + mySalaryStatusSchema.
 *
 * task-salary-month-gap-and-status (E-6): the NEW `mySalaryState` field is a
 * 4-state discriminated union so "not configured", "configured but this role
 * is never cron-processed", and "configured, cron-eligible, row not created
 * yet" are distinguishable BY SHAPE (see the module comment on
 * `mySalaryStateSchema` in interviews.ts for the full rationale). The OLD
 * `mySalaryStatus` field is DEPRECATED but kept byte-identical to its
 * pre-task shape (security-review MED-3 — an already-loaded old frontend
 * bundle does a STRICT Zod .parse() and must not crash on it). These tests
 * pin BOTH wire contracts at the schema boundary — the API-level behaviour
 * (which state a given DB row resolves to) is covered separately in
 * apps/api's salary-status.helper.spec.ts.
 */
import { describe, expect, it } from 'vitest'
import {
  boardSeniorSchema,
  createInterviewSchema,
  interviewSchema,
  interviewStageSchema,
  updateInterviewSchema,
  mySalaryAggregateStateSchema,
  mySalaryStateSchema,
  mySalaryStatusSchema,
} from './interviews'

const LEGACY_EXISTS = {
  state: 'EXISTS' as const,
  amount: 1500,
  currency: 'USD' as const,
  status: 'PENDING' as const,
}

const AGGREGATE_EXISTS = {
  ...LEGACY_EXISTS,
  transactionCount: 1,
  totals: [
    {
      currency: 'USD' as const,
      amount: 1500,
      paidAmount: 0,
      pendingAmount: 1500,
      lockedAmount: 0,
    },
  ],
}

describe('mySalaryStateSchema (E-6 fix — the new 4-state field)', () => {
  it('parses NOT_CONFIGURED (no other fields)', () => {
    const result = mySalaryStateSchema.parse({ state: 'NOT_CONFIGURED' })
    expect(result).toEqual({ state: 'NOT_CONFIGURED' })
  })

  it('parses NOT_CRON_ELIGIBLE (no other fields) — configured but this role is never cron-processed', () => {
    const result = mySalaryStateSchema.parse({ state: 'NOT_CRON_ELIGIBLE' })
    expect(result).toEqual({ state: 'NOT_CRON_ELIGIBLE' })
  })

  it('parses AWAITING_CREATION (no other fields)', () => {
    const result = mySalaryStateSchema.parse({ state: 'AWAITING_CREATION' })
    expect(result).toEqual({ state: 'AWAITING_CREATION' })
  })

  it('keeps the pre-multipart EXISTS shape byte-compatible', () => {
    const result = mySalaryStateSchema.parse(LEGACY_EXISTS)
    expect(result).toEqual(LEGACY_EXISTS)
  })

  it('EXISTS accepts only the legacy salary statuses', () => {
    for (const status of ['PENDING', 'PAID', 'LOCKED'] as const) {
      expect(() => mySalaryStateSchema.parse({ ...LEGACY_EXISTS, status })).not.toThrow()
    }
    expect(() =>
      mySalaryStateSchema.parse({ ...LEGACY_EXISTS, status: 'PARTIALLY_PAID' }),
    ).toThrow()
  })

  it('EXISTS accepts every valid currency', () => {
    for (const currency of ['USDT', 'USD', 'EUR', 'UAH'] as const) {
      expect(() =>
        mySalaryStateSchema.parse({
          ...LEGACY_EXISTS,
          currency,
        }),
      ).not.toThrow()
    }
  })

  it('rejects EXISTS missing amount/currency/status — the discriminant alone is not enough', () => {
    expect(() => mySalaryStateSchema.parse({ state: 'EXISTS' })).toThrow()
  })

  it('rejects an unknown state value', () => {
    expect(() => mySalaryStateSchema.parse({ state: 'BOGUS' })).toThrow()
  })

  it('rejects a bare null — this field is never nullable (unlike the deprecated mySalaryStatus)', () => {
    expect(() => mySalaryStateSchema.parse(null)).toThrow()
  })

  it('rejects an invalid status inside EXISTS (e.g. REJECTED — not a valid SALARY status)', () => {
    expect(() =>
      mySalaryStateSchema.parse({
        ...LEGACY_EXISTS,
        status: 'REJECTED',
      }),
    ).toThrow()
  })
})

describe('mySalaryAggregateStateSchema (additive multipart field)', () => {
  it('EXISTS accepts every multipart salary status', () => {
    for (const status of ['PENDING', 'PARTIALLY_PAID', 'PAID', 'LOCKED'] as const) {
      expect(mySalaryAggregateStateSchema.parse({ ...AGGREGATE_EXISTS, status })).toEqual({
        ...AGGREGATE_EXISTS,
        status,
      })
    }
  })

  it('parses aggregate metadata and PARTIALLY_PAID', () => {
    const result = mySalaryAggregateStateSchema.parse({
      ...AGGREGATE_EXISTS,
      status: 'PARTIALLY_PAID',
    })
    expect(result).toEqual({ ...AGGREGATE_EXISTS, status: 'PARTIALLY_PAID' })
  })

  it('permits null convenience amount/currency for a mixed-currency month', () => {
    expect(() =>
      mySalaryAggregateStateSchema.parse({
        ...AGGREGATE_EXISTS,
        amount: null,
        currency: null,
        transactionCount: 2,
        totals: [
          AGGREGATE_EXISTS.totals[0],
          {
            currency: 'EUR',
            amount: 400,
            paidAmount: 400,
            pendingAmount: 0,
            lockedAmount: 0,
          },
        ],
      }),
    ).not.toThrow()
  })

  it('keeps all three no-row states distinguishable', () => {
    for (const state of ['NOT_CONFIGURED', 'NOT_CRON_ELIGIBLE', 'AWAITING_CREATION'] as const) {
      expect(mySalaryAggregateStateSchema.parse({ state })).toEqual({ state })
    }
  })
})

describe('mySalaryStatusSchema (DEPRECATED — pins backward compatibility, security-review MED-3)', () => {
  it('parses null (the "nothing to show" case — no `state` discriminant, unlike mySalaryState)', () => {
    expect(mySalaryStatusSchema.parse(null)).toBeNull()
  })

  it('parses the object shape with amount/currency/status — no `state` key', () => {
    const result = mySalaryStatusSchema.parse({ amount: 1500, currency: 'USD', status: 'PENDING' })
    expect(result).toEqual({ amount: 1500, currency: 'USD', status: 'PENDING' })
  })

  it('rejects a `state`-shaped payload — required amount/currency/status are missing on it', () => {
    // Not because `state` itself is rejected (Zod objects here are non-strict
    // — unknown keys are silently dropped, not rejected, exactly what lets an
    // OLD client tolerate the NEW `mySalaryState` field being added
    // alongside it) — this throws because a bare `{ state: ... }` payload
    // has none of the three keys THIS schema actually requires. Pinned as a
    // negative case so this schema can never silently drift toward
    // `mySalaryStateSchema`'s discriminated-union shape.
    expect(() => mySalaryStatusSchema.parse({ state: 'AWAITING_CREATION' })).toThrow()
  })

  it('rejects an invalid status (e.g. REJECTED — not a valid SALARY status)', () => {
    expect(() =>
      mySalaryStatusSchema.parse({ amount: 100, currency: 'USD', status: 'REJECTED' }),
    ).toThrow()
  })

  it('rejects PARTIALLY_PAID so the deprecated enum remains byte-compatible with old clients', () => {
    expect(() =>
      mySalaryStatusSchema.parse({ amount: 100, currency: 'USD', status: 'PARTIALLY_PAID' }),
    ).toThrow()
  })

  it('rejects missing amount/currency/status on a non-null object', () => {
    expect(() => mySalaryStatusSchema.parse({})).toThrow()
  })
})

// task-hr-drop-team-senior-board — GET /api/interviews/seniors DTO.
describe('boardSeniorSchema', () => {
  const VALID = {
    id: '11111111-1111-4111-8111-111111111111',
    displayName: 'Иван Синьор',
    avatarUrl: 'https://example.com/avatar.png',
    avatarDocumentId: '22222222-2222-4222-8222-222222222222',
    canWrite: true,
  }

  it('requires the canWrite flag (a MANAGER board without it must not read as writable)', () => {
    const { canWrite: _omit, ...withoutFlag } = VALID
    expect(boardSeniorSchema.safeParse(withoutFlag).success).toBe(false)
  })

  it('parses a full valid row and keeps every field intact', () => {
    // A round-trip equality check (not just `.not.toThrow()`) matters here:
    // an emptied schema (`z.object({})`) would ALSO accept this input
    // without throwing, but would silently strip every key — `result.id`
    // would come back `undefined`, not the id that went in.
    expect(boardSeniorSchema.parse(VALID)).toEqual(VALID)
  })

  it('accepts null avatarUrl and null avatarDocumentId', () => {
    const result = boardSeniorSchema.parse({ ...VALID, avatarUrl: null, avatarDocumentId: null })
    expect(result.avatarUrl).toBeNull()
    expect(result.avatarDocumentId).toBeNull()
  })

  it('rejects an empty object — id/displayName/avatarUrl/avatarDocumentId are all required', () => {
    expect(boardSeniorSchema.safeParse({}).success).toBe(false)
  })

  it('rejects a non-UUID id', () => {
    expect(boardSeniorSchema.safeParse({ ...VALID, id: 'not-a-uuid' }).success).toBe(false)
  })

  it('rejects a non-UUID avatarDocumentId', () => {
    expect(boardSeniorSchema.safeParse({ ...VALID, avatarDocumentId: 'not-a-uuid' }).success).toBe(
      false,
    )
  })

  it('rejects an avatarUrl that is not a URL', () => {
    expect(boardSeniorSchema.safeParse({ ...VALID, avatarUrl: 'not-a-url' }).success).toBe(false)
  })

  it('rejects a missing displayName', () => {
    const { displayName: _displayName, ...withoutName } = VALID
    expect(boardSeniorSchema.safeParse(withoutName).success).toBe(false)
  })

  it('strips unmasked fields silently instead of rejecting them (allow-list, not deny-list)', () => {
    const result = boardSeniorSchema.parse({ ...VALID, email: 'leak@test.spec', techStack: ['x'] })
    expect(result).not.toHaveProperty('email')
    expect(result).not.toHaveProperty('techStack')
  })
})

describe('interview scheduledAt — the meeting-recorder auto-match window key', () => {
  const base = { seniorId: '11111111-1111-4111-8111-111111111111', companyName: 'Acme' }

  it('accepts a UTC instant and an explicit numeric offset', () => {
    // The numeric-offset case is why the schema passes `{ offset: true }`:
    // without it a `+02:00` instant — what a browser in Kyiv sends — is rejected.
    for (const value of ['2026-10-07T12:00:00.000Z', '2026-10-07T14:00:00+02:00']) {
      expect(createInterviewSchema.safeParse({ ...base, scheduledAt: value }).success).toBe(true)
      expect(updateInterviewSchema.safeParse({ scheduledAt: value }).success).toBe(true)
    }
  })

  it('rejects an instant with no time zone at all, and a bare date', () => {
    for (const value of ['2026-10-07T12:00:00', '2026-10-07', 'tomorrow']) {
      expect(updateInterviewSchema.safeParse({ scheduledAt: value }).success).toBe(false)
    }
  })

  it('accepts null and omitted (NULL means "never auto-matched")', () => {
    expect(updateInterviewSchema.safeParse({ scheduledAt: null }).success).toBe(true)
    expect(createInterviewSchema.safeParse({ ...base, scheduledAt: null }).success).toBe(true)
    expect(createInterviewSchema.safeParse(base).success).toBe(true)
  })

  it('parses a response that omits scheduledAt entirely (old API, new web)', () => {
    // `.nullish()` on the response schema: LinkRecordingDialog parses interviewSchema,
    // so during a deploy window an API without this field must not blank its list.
    const response = {
      id: '11111111-1111-4111-8111-111111111111',
      seniorId: '22222222-2222-4222-8222-222222222222',
      seniorName: 'Sen Ior',
      hrId: null,
      hrName: null,
      companyName: 'Acme',
      vacancyUrl: null,
      callUrl: null,
      stage: 'HR_SCREEN' as const,
      notesDomain: null,
      notesTechStack: null,
      notesTeamSize: null,
      notesBenefits: null,
      notesPaymentType: null,
      notesSalaryReview: null,
      notesCorpTech: null,
      notesGeneral: null,
      position: 0,
      createdAt: '2026-10-07T12:00:00.000Z',
      updatedAt: '2026-10-07T12:00:00.000Z',
    }
    expect(interviewSchema.safeParse(response).success).toBe(true)
    expect(interviewSchema.safeParse({ ...response, scheduledAt: null }).success).toBe(true)
    expect(
      interviewSchema.safeParse({ ...response, scheduledAt: '2026-10-07T12:00:00.000Z' }).success,
    ).toBe(true)
    // Backlog 468: the re-submitted mark tolerates the same absence, and is kept when it is there.
    expect(interviewSchema.parse({ ...response, resubmitted: true })).toMatchObject({
      resubmitted: true,
    })
    const at = '2026-12-19T10:00:00.000Z'
    expect(interviewSchema.safeParse({ ...response, resubmitted: at }).success).toBe(false)
    // An unknown key is stripped, not refused: an old bundle reads an answer that carries the mark.
    expect(interviewSchema.parse({ ...response, notYetKnown: 1 })).toEqual(response)
  })
})

describe('interview URL fields — http(s) scheme allow-list', () => {
  const base = { seniorId: '11111111-1111-4111-8111-111111111111', companyName: 'Acme' }

  it.each(['vacancyUrl', 'callUrl'] as const)(
    '%s rejects javascript:/data: on create and update',
    (field) => {
      for (const bad of ['javascript:alert(1)', 'data:text/html,<script>1</script>']) {
        expect(createInterviewSchema.safeParse({ ...base, [field]: bad }).success).toBe(false)
        expect(updateInterviewSchema.safeParse({ [field]: bad }).success).toBe(false)
      }
    },
  )

  it.each(['vacancyUrl', 'callUrl'] as const)('%s accepts http(s), null and omitted', (field) => {
    expect(createInterviewSchema.safeParse({ ...base, [field]: 'https://x.io/a' }).success).toBe(
      true,
    )
    expect(updateInterviewSchema.safeParse({ [field]: 'http://x.io/a' }).success).toBe(true)
    expect(updateInterviewSchema.safeParse({ [field]: null }).success).toBe(true)
    expect(updateInterviewSchema.safeParse({}).success).toBe(true)
  })

  it('anchors the scheme check and reports a stable message', () => {
    // `http://` later in the string must not satisfy the allow-list.
    const r = updateInterviewSchema.safeParse({ vacancyUrl: 'javascript://x.io/%0Ahttp://y.io' })
    expect(r.success).toBe(false)
    expect(r.error?.issues[0]?.message).toBe('zod.LINK_FORMAT')
    const noScheme = updateInterviewSchema.safeParse({ callUrl: 'x.io/a' })
    expect(noScheme.error?.issues[0]?.message).toBe('zod.LINK_FORMAT')
    expect(updateInterviewSchema.safeParse({ vacancyUrl: 'HTTPS://x.io' }).success).toBe(true)
  })
})

/**
 * task-sources-07c (security review round 1, SR-L-1): `SUBMITTED` is the stage an HR queue
 * submission writes, and `interviewStageSchema` is the validator at the
 * `PATCH /interviews/:id/move` trust boundary. Nothing asserted the new value was ACCEPTED there,
 * so the mutation gate killed nothing on it (`'SUBMITTED'` → `""` survived): a value dropped from
 * this enum would 400 every board move into the first column with the whole feature looking fine.
 *
 * The ORDER is pinned too, and it is not cosmetic: it must match the Postgres `interview_stage`
 * enum (`drizzle/manual/2026-11-19_interview_stage_submitted.sql` adds SUBMITTED BEFORE HR_SCREEN),
 * because `GET /interviews` orders the board by `asc(stage)` — the enum's sort order IS the column
 * order the senior sees.
 */
describe('interviewStageSchema', () => {
  it('accepts SUBMITTED, the stage an HR queue submission writes', () => {
    expect(interviewStageSchema.parse('SUBMITTED')).toBe('SUBMITTED')
  })

  it('lists the ten stages in the Postgres enum order, SUBMITTED first', () => {
    expect(interviewStageSchema.options).toEqual([
      'SUBMITTED',
      'HR_SCREEN',
      'ENGLISH_CHECK',
      'TECH_INTERVIEW',
      'FINAL_INTERVIEW',
      'CLIENT_INTERVIEW',
      'OFFER_RECEIVED',
      'HIRED',
      'REJECTED',
      'ARCHIVED',
    ])
  })

  it('rejects a stage that is not in the enum', () => {
    expect(interviewStageSchema.safeParse('SUBMITTED_').success).toBe(false)
    expect(interviewStageSchema.safeParse('').success).toBe(false)
  })
})
