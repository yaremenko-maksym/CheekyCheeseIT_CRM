import { describe, expect, it } from 'vitest'
import {
  approvalGroupStatusSchema,
  approvalRefSchema,
  approvalSchema,
  approvalStatusSchema,
  approvalSubjectTypeSchema,
  approveApprovalInputSchema,
  proposeApprovalInputSchema,
  rejectApprovalInputSchema,
} from './approvals'

const uuid1 = '123e4567-e89b-12d3-a456-426614174001'
const uuid2 = '123e4567-e89b-12d3-a456-426614174002'
const uuid3 = '123e4567-e89b-12d3-a456-426614174003'
const datetime = '2026-09-01T14:30:00.000Z'

const validApproval = {
  id: uuid1,
  subjectType: 'PROJECT_CREATION',
  subjectId: uuid2,
  approverUserId: uuid3,
  status: 'PENDING' as const,
  rejectionReason: null,
  decidedAt: null,
  proposedByUserId: uuid1,
  supersededAt: null,
  createdAt: datetime,
}

describe('approvalSubjectTypeSchema', () => {
  it('accepts any non-empty caller-owned label', () => {
    expect(() => approvalSubjectTypeSchema.parse('PROJECT_CREATION')).not.toThrow()
    expect(() => approvalSubjectTypeSchema.parse('anything-goes')).not.toThrow()
  })

  it('rejects an empty string', () => {
    expect(() => approvalSubjectTypeSchema.parse('')).toThrow()
  })

  it('rejects a string over 50 chars', () => {
    expect(() => approvalSubjectTypeSchema.parse('x'.repeat(51))).toThrow()
  })

  it('trims surrounding whitespace', () => {
    expect(approvalSubjectTypeSchema.parse('  PROJECT  ')).toBe('PROJECT')
  })
})

describe('approvalStatusSchema', () => {
  it('accepts the four known statuses', () => {
    expect(() => approvalStatusSchema.parse('PENDING')).not.toThrow()
    expect(() => approvalStatusSchema.parse('APPROVED')).not.toThrow()
    expect(() => approvalStatusSchema.parse('REJECTED')).not.toThrow()
    // CANCELLED — task-648-fix-round-1 (SR-H-1): the proposal OWNER withdrawing
    // it outright, distinct from the approver REJECTED-ing it. See approvals.ts.
    expect(() => approvalStatusSchema.parse('CANCELLED')).not.toThrow()
  })

  it('rejects an unknown status', () => {
    expect(() => approvalStatusSchema.parse('MAYBE')).toThrow()
  })
})

describe('approvalGroupStatusSchema', () => {
  it('accepts the four known aggregate values', () => {
    for (const v of ['NONE', 'PENDING', 'APPROVED', 'REJECTED']) {
      expect(() => approvalGroupStatusSchema.parse(v)).not.toThrow()
    }
  })

  it('rejects an unknown aggregate value', () => {
    expect(() => approvalGroupStatusSchema.parse('PARTIAL')).toThrow()
  })
})

describe('approvalSchema', () => {
  it('accepts a valid PENDING row', () => {
    expect(() => approvalSchema.parse(validApproval)).not.toThrow()
  })

  it('accepts a decided row with a non-null decidedAt', () => {
    expect(() =>
      approvalSchema.parse({ ...validApproval, status: 'APPROVED', decidedAt: datetime }),
    ).not.toThrow()
  })

  it('accepts a rejected row with a reason', () => {
    expect(() =>
      approvalSchema.parse({
        ...validApproval,
        status: 'REJECTED',
        rejectionReason: 'Не согласен',
        decidedAt: datetime,
      }),
    ).not.toThrow()
  })

  it('accepts a superseded row (supersededAt set)', () => {
    expect(() => approvalSchema.parse({ ...validApproval, supersededAt: datetime })).not.toThrow()
  })

  it('rejects a non-uuid id', () => {
    expect(() => approvalSchema.parse({ ...validApproval, id: 'not-a-uuid' })).toThrow()
  })

  it('rejects a non-uuid subjectId', () => {
    expect(() => approvalSchema.parse({ ...validApproval, subjectId: 'not-a-uuid' })).toThrow()
  })

  it('rejects an empty-string rejectionReason (must be null or non-empty)', () => {
    expect(() => approvalSchema.parse({ ...validApproval, rejectionReason: '' })).toThrow()
  })

  it('rejects an unknown status', () => {
    expect(() => approvalSchema.parse({ ...validApproval, status: 'MAYBE' })).toThrow()
  })
})

describe('proposeApprovalInputSchema', () => {
  const validInput = {
    subjectType: 'PROJECT_CREATION',
    subjectId: uuid2,
    approverUserIds: [uuid1, uuid3],
    proposedByUserId: uuid2,
  }

  it('accepts a valid multi-approver proposal', () => {
    expect(() => proposeApprovalInputSchema.parse(validInput)).not.toThrow()
  })

  it('accepts a single-approver proposal', () => {
    expect(() =>
      proposeApprovalInputSchema.parse({ ...validInput, approverUserIds: [uuid1] }),
    ).not.toThrow()
  })

  it('rejects an empty approverUserIds array with the AT_LEAST_ONE_APPROVER code', () => {
    const result = proposeApprovalInputSchema.safeParse({ ...validInput, approverUserIds: [] })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toBe('zod.AT_LEAST_ONE_APPROVER')
  })

  it('rejects duplicate approverUserIds with the APPROVER_IDS_NO_DUPLICATES code on the right field', () => {
    const result = proposeApprovalInputSchema.safeParse({
      ...validInput,
      approverUserIds: [uuid1, uuid1],
    })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toBe('zod.APPROVER_IDS_NO_DUPLICATES')
    expect(result.error?.issues[0]?.path).toEqual(['approverUserIds'])
  })

  it('rejects a non-uuid entry in approverUserIds', () => {
    expect(() =>
      proposeApprovalInputSchema.parse({ ...validInput, approverUserIds: ['not-a-uuid'] }),
    ).toThrow()
  })
})

describe('approveApprovalInputSchema', () => {
  it('accepts a valid approve input', () => {
    expect(() =>
      approveApprovalInputSchema.parse({
        subjectType: 'PROJECT_CREATION',
        subjectId: uuid1,
        approverUserId: uuid2,
      }),
    ).not.toThrow()
  })

  it('rejects a missing approverUserId', () => {
    expect(() =>
      approveApprovalInputSchema.parse({ subjectType: 'PROJECT_CREATION', subjectId: uuid1 }),
    ).toThrow()
  })
})

describe('rejectApprovalInputSchema', () => {
  const validReject = {
    subjectType: 'PROJECT_CREATION',
    subjectId: uuid1,
    approverUserId: uuid2,
    reason: 'Условия не устраивают',
  }

  it('accepts a valid rejection with a reason', () => {
    expect(() => rejectApprovalInputSchema.parse(validReject)).not.toThrow()
  })

  it('rejects a blank (whitespace-only) reason with the REJECTION_REASON_REQUIRED code', () => {
    const result = rejectApprovalInputSchema.safeParse({ ...validReject, reason: '   ' })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toBe('zod.REJECTION_REASON_REQUIRED')
  })

  it('rejects an empty reason with the REJECTION_REASON_REQUIRED code', () => {
    const result = rejectApprovalInputSchema.safeParse({ ...validReject, reason: '' })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toBe('zod.REJECTION_REASON_REQUIRED')
  })

  it('rejects a missing reason field', () => {
    const { reason: _reason, ...withoutReason } = validReject
    expect(() => rejectApprovalInputSchema.parse(withoutReason)).toThrow()
  })

  it('trims the reason', () => {
    const parsed = rejectApprovalInputSchema.parse({ ...validReject, reason: '  Причина  ' })
    expect(parsed.reason).toBe('Причина')
  })

  it('SR-L-1 (PR #646 fix-round 1): rejects a reason over 500 characters, with the REJECTION_REASON_TOO_LONG code', () => {
    const tooLong = 'а'.repeat(501)
    const result = rejectApprovalInputSchema.safeParse({ ...validReject, reason: tooLong })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toBe('zod.REJECTION_REASON_TOO_LONG')
  })

  it('SR-L-1: accepts a reason at exactly the 500-character bound', () => {
    const atBound = 'а'.repeat(500)
    expect(() => rejectApprovalInputSchema.parse({ ...validReject, reason: atBound })).not.toThrow()
  })
})

describe('approvalRefSchema', () => {
  it('keeps the id of the proposal, refuses an id that is not a uuid, passes a body without it', () => {
    expect(approvalRefSchema.parse({ approvalId: uuid1 })).toEqual({ approvalId: uuid1 })
    expect(approvalRefSchema.safeParse({ approvalId: 'not-a-uuid' }).success).toBe(false)
    expect(approvalRefSchema.parse({})).toEqual({})
  })
})
