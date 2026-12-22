/**
 * projects.spec.ts — unit tests for the paymentType field at the create/update
 * WRITE boundary (task-drop-share-override-and-receiver, review round 1 LOW-1).
 *
 * `createProjectSchema.paymentType` / `updateProjectSchema.paymentType` use a
 * non-type-predicate `.refine()` (see `paymentTypeStringSchema` in `./projects`)
 * so an unknown value is rejected at RUNTIME (Zod parse fails → the controller's
 * global ZodExceptionFilter turns this into a 400) while the Zod-INFERRED TS
 * type of the field stays plain `string | null | undefined` — NOT narrowed to
 * the 3-member `ProjectPaymentType` union. This is deliberate: the current
 * create/edit project forms in `apps/web` still submit free text for this field
 * (`value.paymentType.trim() || null`, typed `string | null`) pending a
 * follow-up frontend task that swaps it for a `Select`; narrowing the TYPE here
 * would red the monorepo typecheck for those two files, which are out of
 * Coder's zone-of-write on this task.
 */
import { describe, expect, it } from 'vitest'
import {
  createProjectSchema,
  updateProjectSchema,
  PROJECT_PAYMENT_TYPES,
  PROJECT_STATUSES,
  archivePendingTransactionSchema,
  archiveImpactSchema,
  projectStatusSchema,
  rejectProjectSchema,
  projectSchema,
} from './projects'

describe('projectSchema.managerId — ADMIN-only manager id on GET /api/projects (CR-M-2)', () => {
  const managerId = projectSchema.shape.managerId

  it('accepts a uuid (ADMIN viewer, project has a manager)', () => {
    expect(managerId.safeParse('a0000000-0000-4000-8000-000000000002').success).toBe(true)
  })

  it('accepts null (non-ADMIN viewer, or no manager)', () => {
    expect(managerId.safeParse(null).success).toBe(true)
  })

  it('refuses a missing value — the API always sends the key', () => {
    expect(managerId.safeParse(undefined).success).toBe(false)
  })

  it('refuses a non-uuid', () => {
    expect(managerId.safeParse('manager-1').success).toBe(false)
  })
})

const baseCreate = {
  name: 'Acme Project',
  companyName: 'Acme Corp',
  domain: 'FinTech',
  startDate: '2026-01-01T00:00:00.000Z',
  seniorId: 'a0000000-0000-4000-8000-000000000001',
  rate: 3000,
  currency: 'USDT',
}

describe('createProjectSchema.paymentType — runtime-strict, type-loose (LOW-1)', () => {
  it.each(PROJECT_PAYMENT_TYPES)('accepts the valid enum member %s', (value) => {
    const result = createProjectSchema.parse({ ...baseCreate, paymentType: value })
    expect(result.paymentType).toBe(value)
  })

  it('accepts undefined (absent — backend defaults to FOP)', () => {
    const result = createProjectSchema.parse({ ...baseCreate })
    expect(result.paymentType).toBeUndefined()
  })

  it('accepts null', () => {
    const result = createProjectSchema.parse({ ...baseCreate, paymentType: null })
    expect(result.paymentType).toBeNull()
  })

  it('rejects an invalid free-text value at parse time (400 via ZodExceptionFilter)', () => {
    expect(() => createProjectSchema.parse({ ...baseCreate, paymentType: 'Crypto USDT' })).toThrow()
  })

  it('rejects a value over 100 chars', () => {
    expect(() =>
      createProjectSchema.parse({ ...baseCreate, paymentType: 'x'.repeat(101) }),
    ).toThrow()
  })
})

describe('updateProjectSchema.paymentType — runtime-strict, type-loose (LOW-1)', () => {
  it.each(PROJECT_PAYMENT_TYPES)('accepts the valid enum member %s', (value) => {
    const result = updateProjectSchema.parse({ paymentType: value })
    expect(result.paymentType).toBe(value)
  })

  it('accepts undefined (absent — leave unchanged)', () => {
    const result = updateProjectSchema.parse({})
    expect(result.paymentType).toBeUndefined()
  })

  it('rejects an invalid free-text value at parse time', () => {
    expect(() => updateProjectSchema.parse({ paymentType: 'gig' })).toThrow()
  })
})

// task-archive-pending-modal (AC2/AC8): the "what stays hanging" warning row
// shape, and the union it plugs into.
describe('archivePendingTransactionSchema — AC1/AC2 accrual kinds', () => {
  const base = {
    id: 'a0000000-0000-4000-8000-000000000009',
    salaryMonth: null,
    txDate: null,
    amount: '1500.00',
    currency: 'USD',
  }

  it.each(['SALARY', 'SENIOR_INCOME', 'DROP_INCOME'] as const)(
    'accepts type=%s (the exact three AC1 categories, no more, no fewer)',
    (type) => {
      const result = archivePendingTransactionSchema.parse({ ...base, type })
      expect(result.type).toBe(type)
    },
  )

  it('rejects a type outside the three accrual kinds — this schema is not a generic transaction type', () => {
    expect(() => archivePendingTransactionSchema.parse({ ...base, type: 'PAYOUT' })).toThrow()
  })

  it('rejects an empty type (the whole enum emptied out)', () => {
    expect(() => archivePendingTransactionSchema.parse({ ...base, type: '' })).toThrow()
  })

  it('parses a SALARY row carrying salaryMonth (txDate null)', () => {
    const result = archivePendingTransactionSchema.parse({
      ...base,
      type: 'SALARY',
      salaryMonth: '2026-07',
    })
    expect(result.salaryMonth).toBe('2026-07')
    expect(result.txDate).toBeNull()
  })

  it('parses a SENIOR_INCOME row carrying txDate (salaryMonth null)', () => {
    const result = archivePendingTransactionSchema.parse({
      ...base,
      type: 'SENIOR_INCOME',
      txDate: '2026-07-15T00:00:00.000Z',
    })
    expect(result.txDate).toBeInstanceOf(Date)
    expect(result.salaryMonth).toBeNull()
  })

  it('requires every field — an empty object does not parse', () => {
    expect(() => archivePendingTransactionSchema.parse({})).toThrow()
  })
})

describe('archiveImpactSchema — user/team variants carry pendingTransactions + projectNames', () => {
  it('parses a SENIOR user-impact with pendingTransactions + projectNames', () => {
    const result = archiveImpactSchema.parse({
      type: 'user',
      role: 'SENIOR',
      isPaired: true,
      teamName: 'Team X',
      projectsCount: 1,
      projectNames: ['Project A'],
      juniorsAffected: 1,
      hrAccountantsOnTeam: 2,
      pendingTransactions: [
        {
          id: 'a0000000-0000-4000-8000-000000000001',
          type: 'SENIOR_INCOME',
          salaryMonth: null,
          txDate: '2026-07-15T00:00:00.000Z',
          amount: '4000.00',
          currency: 'USD',
        },
      ],
    })
    expect(result.type).toBe('user')
    const userResult = result as Extract<typeof result, { type: 'user' }>
    expect(userResult.pendingTransactions).toHaveLength(1)
    expect(userResult.projectNames).toEqual(['Project A'])
  })

  it('parses a user-impact with pendingTransactions omitted (back-compat — old shape still parses)', () => {
    const result = archiveImpactSchema.parse({ type: 'user', role: 'ADMIN', noDependencies: true })
    expect(result.type).toBe('user')
  })

  it('parses a team-impact carrying pendingTransactions + projectNames forwarded from the senior/drop', () => {
    const result = archiveImpactSchema.parse({
      type: 'team',
      isPaired: true,
      teamName: 'Team X',
      seniorName: 'Senior One',
      projectsCount: 1,
      projectNames: ['Project A'],
      membersAffected: 2,
      pendingTransactions: [
        {
          id: 'a0000000-0000-4000-8000-000000000002',
          type: 'SALARY',
          salaryMonth: '2026-07',
          txDate: null,
          amount: '1500.00',
          currency: 'USD',
        },
      ],
    })
    expect(result.type).toBe('team')
    const teamResult = result as Extract<typeof result, { type: 'team' }>
    expect(teamResult.pendingTransactions).toHaveLength(1)
  })

  it('rejects a pendingTransactions entry with an out-of-union type', () => {
    expect(() =>
      archiveImpactSchema.parse({
        type: 'user',
        role: 'JUNIOR',
        projectsCount: 0,
        pendingTransactions: [
          {
            id: 'a0000000-0000-4000-8000-000000000003',
            type: 'PAYOUT',
            salaryMonth: null,
            txDate: null,
            amount: '10.00',
            currency: 'USD',
          },
        ],
      }),
    ).toThrow()
  })
})

// task-i18n-stage4-task5: no test existed for `refineLogoXor` before this task.
describe('createProjectSchema — logo XOR (logoDocumentId / logoExternalUrl)', () => {
  it('accepts neither logo field', () => {
    expect(() => createProjectSchema.parse(baseCreate)).not.toThrow()
  })

  it('accepts logoDocumentId alone', () => {
    expect(() =>
      createProjectSchema.parse({
        ...baseCreate,
        logoDocumentId: 'a0000000-0000-4000-8000-000000000002',
      }),
    ).not.toThrow()
  })

  it('accepts logoExternalUrl alone', () => {
    expect(() =>
      createProjectSchema.parse({ ...baseCreate, logoExternalUrl: 'https://example.com/logo.png' }),
    ).not.toThrow()
  })

  it('rejects both logo fields set, with the LOGO_SOURCE_XOR code', () => {
    const result = createProjectSchema.safeParse({
      ...baseCreate,
      logoDocumentId: 'a0000000-0000-4000-8000-000000000002',
      logoExternalUrl: 'https://example.com/logo.png',
    })
    expect(result.success).toBe(false)
    expect(result.success ? undefined : result.error.issues[0]?.message).toBe('zod.LOGO_SOURCE_XOR')
  })
})

describe('task-project-draft-status — projectStatusSchema / rejectProjectSchema', () => {
  it('projectStatusSchema accepts exactly DRAFT/ACTIVE/REJECTED', () => {
    for (const s of PROJECT_STATUSES) {
      expect(projectStatusSchema.parse(s)).toBe(s)
    }
    expect(() => projectStatusSchema.parse('PENDING')).toThrow()
    expect(() => projectStatusSchema.parse('')).toThrow()
  })

  it('rejectProjectSchema requires a non-blank reason (design spec §3.3)', () => {
    expect(() => rejectProjectSchema.parse({ reason: '' })).toThrow()
    expect(() => rejectProjectSchema.parse({ reason: '   ' })).toThrow()
    expect(() => rejectProjectSchema.parse({})).toThrow()
    const result = rejectProjectSchema.safeParse({ reason: '' })
    expect(result.success ? undefined : result.error.issues[0]?.message).toBe(
      'zod.REJECTION_REASON_REQUIRED',
    )
  })

  it('rejectProjectSchema trims and accepts a real reason', () => {
    expect(rejectProjectSchema.parse({ reason: '  Не согласен с условиями  ' })).toEqual({
      reason: 'Не согласен с условиями',
    })
  })

  // security-review round 3 (SR-L-1): `approvals.rejection_reason` is a `text`
  // column (unbounded) — this schema is the only backstop against an invited
  // approver writing an arbitrarily large blob that later renders on the
  // admin's screen.
  it('rejectProjectSchema rejects a reason over 500 characters', () => {
    const tooLong = 'a'.repeat(501)
    expect(() => rejectProjectSchema.parse({ reason: tooLong })).toThrow()
    const result = rejectProjectSchema.safeParse({ reason: tooLong })
    expect(result.success ? undefined : result.error.issues[0]?.message).toBe(
      'zod.REJECTION_REASON_TOO_LONG',
    )
  })

  it('rejectProjectSchema accepts a reason at exactly the 500-character bound', () => {
    const atBound = 'a'.repeat(500)
    expect(rejectProjectSchema.parse({ reason: atBound })).toEqual({ reason: atBound })
  })
})

// The limits are typed out here on purpose: read from PROJECT_TEXT_MAX they would follow a wrong edit.
describe('length limits of the free-text project fields', () => {
  const limits = [
    ['techStack', 500],
    ['teamSize', 100],
    ['benefits', 500],
    ['salaryReview', 255],
    ['corpTech', 255],
    ['notesGeneral', 1000],
  ] as const

  it.each(limits)('%s takes up to %i characters on create and on update', (field, max) => {
    const atLimit = { [field]: 'x'.repeat(max) }
    const short = { [field]: 'x' }
    const tooLong = { [field]: 'x'.repeat(max + 1) }

    for (const value of [short, atLimit]) {
      expect(createProjectSchema.parse({ ...baseCreate, ...value })).toMatchObject(value)
      expect(updateProjectSchema.parse(value)).toMatchObject(value)
    }
    expect(createProjectSchema.safeParse({ ...baseCreate, ...tooLong }).success).toBe(false)
    expect(updateProjectSchema.safeParse(tooLong).success).toBe(false)
  })
})

// B-M-21, B-L-21, B-L-22 (PR #1724). The bounds are typed out for the same reason as above.
describe('rate and names of a project, on create and on update', () => {
  const firstMessage = (result: ReturnType<typeof updateProjectSchema.safeParse>) =>
    result.success ? undefined : result.error.issues[0]?.message
  const messages = (body: Record<string, unknown>) => [
    firstMessage(createProjectSchema.safeParse({ ...baseCreate, ...body })),
    firstMessage(updateProjectSchema.safeParse(body)),
  ]
  const twice = (message: string | undefined) => [message, message]

  it.each([1, 2147483647])('takes the rate %d', (rate) => {
    expect(messages({ rate })).toEqual(twice(undefined))
  })

  it.each([0, -1, 45.5, 2147483648, 99999999999, NaN, '50', null])(
    'refuses the rate %s with one message',
    (rate) => {
      expect(messages({ rate })).toEqual(twice('zod.PROJECT_RATE_RANGE'))
    },
  )

  it.each(['name', 'companyName'])('%s takes 1 to 255 characters', (field) => {
    expect(messages({ [field]: 'x' })).toEqual(twice(undefined))
    expect(messages({ [field]: 'x'.repeat(255) })).toEqual(twice(undefined))
    expect(messages({ [field]: '' })).toEqual(twice('zod.CREDENTIAL_LABEL_REQUIRED'))
    expect(messages({ [field]: 'x'.repeat(256) })).toEqual(twice('zod.NAME_TOO_LONG'))
  })

  it('an update may leave all three out', () => {
    expect(updateProjectSchema.parse({})).toEqual({})
  })
})

describe('logoExternalUrl — the link a user types', () => {
  it.each([
    ['create', createProjectSchema.shape.logoExternalUrl],
    ['update', updateProjectSchema.shape.logoExternalUrl],
  ])('%s refuses a text that is not a link with a code', (_name, field) => {
    expect(field.safeParse('logo.png').error?.issues[0]?.message).toBe('zod.LINK_FORMAT')
    expect(field.safeParse('https://a.test/l.png').success).toBe(true)
  })
})
