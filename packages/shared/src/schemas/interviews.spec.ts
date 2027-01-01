import { describe, expect, it } from 'vitest'
import {
  boardSeniorSchema,
  createInterviewSchema,
  interviewSchema,
  interviewStageSchema,
  updateInterviewSchema,
} from './interviews'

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
