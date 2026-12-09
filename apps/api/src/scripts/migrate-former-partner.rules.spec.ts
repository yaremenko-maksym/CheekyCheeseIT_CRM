import { describe, expect, it, vi } from 'vitest'
import {
  ADMIN_UNTIL,
  iouDisagreement,
  managerSnapshotAction,
  preflight,
  resolveIncomeCuts,
  type CutLoaders,
  type CutPerson,
  type CutProject,
} from './migrate-former-partner.rules'

const TARGET = 'target'
const OWNER = 'owner'
const IDS = ['p1', 'p2', 'p3', 'p4']
const PARTNERS = [
  { id: TARGET, role: 'ADMIN' as const, adminUntil: null },
  { id: OWNER, role: 'ADMIN' as const, adminUntil: null },
]
const freeProjects = IDS.map((id) => ({ id, managerId: null }))
const admin = { id: TARGET, role: 'ADMIN' as const, adminUntil: null, archivedAt: null }

describe('preflight', () => {
  it('migrates a current ADMIN with exactly one other partner and four unmanaged projects', () => {
    expect(preflight(admin, PARTNERS, freeProjects, IDS)).toEqual({
      ok: true,
      alreadyMigrated: false,
    })
  })

  it('treats a MANAGER with the cutoff adminUntil as already migrated', () => {
    const migrated = { ...admin, role: 'MANAGER' as const, adminUntil: ADMIN_UNTIL }
    const partners = [
      { ...PARTNERS[0]!, role: 'MANAGER' as const, adminUntil: ADMIN_UNTIL },
      PARTNERS[1]!,
    ]
    const owned = IDS.map((id) => ({ id, managerId: TARGET }))
    expect(preflight(migrated, partners, owned, IDS)).toEqual({ ok: true, alreadyMigrated: true })
  })

  it('pins the cutoff date', () => {
    expect(ADMIN_UNTIL).toBe('2026-11-30')
  })

  it('refuses a missing user', () => {
    expect(preflight(undefined, PARTNERS, freeProjects, IDS)).toEqual({
      ok: false,
      refusal: 'TARGET_NOT_FOUND',
    })
  })

  it('refuses an archived user', () => {
    const archived = { ...admin, archivedAt: new Date() }
    expect(preflight(archived, PARTNERS, freeProjects, IDS)).toEqual({
      ok: false,
      refusal: 'TARGET_ARCHIVED',
    })
  })

  it.each([
    ['a SENIOR', { role: 'SENIOR' as const, adminUntil: null }],
    ['a MANAGER without adminUntil', { role: 'MANAGER' as const, adminUntil: null }],
    ['a MANAGER with another adminUntil', { role: 'MANAGER' as const, adminUntil: '2026-10-31' }],
    ['an ADMIN that already has adminUntil', { role: 'ADMIN' as const, adminUntil: ADMIN_UNTIL }],
  ])('refuses %s', (_label, state) => {
    expect(preflight({ ...admin, ...state }, PARTNERS, freeProjects, IDS)).toEqual({
      ok: false,
      refusal: 'TARGET_NOT_ADMIN',
    })
  })

  it('refuses when no other partner remains after the change', () => {
    expect(preflight(admin, [PARTNERS[0]!], freeProjects, IDS)).toEqual({
      ok: false,
      refusal: 'LEGACY_OWNER_AMBIGUOUS',
    })
  })

  it('refuses when two other partners remain after the change', () => {
    const three = [...PARTNERS, { id: 'other', role: 'ADMIN' as const, adminUntil: null }]
    expect(preflight(admin, three, freeProjects, IDS)).toEqual({
      ok: false,
      refusal: 'LEGACY_OWNER_AMBIGUOUS',
    })
  })

  it('counts the target as a former partner even when the partner list omits it', () => {
    expect(preflight(admin, [PARTNERS[1]!], freeProjects, IDS)).toEqual({
      ok: true,
      alreadyMigrated: false,
    })
  })

  it('refuses when a project id does not exist', () => {
    expect(preflight(admin, PARTNERS, freeProjects.slice(1), IDS)).toEqual({
      ok: false,
      refusal: 'PROJECT_NOT_FOUND',
    })
  })

  it('refuses a project managed by someone else', () => {
    const taken = [{ id: 'p1', managerId: 'someone' }, ...freeProjects.slice(1)]
    expect(preflight(admin, PARTNERS, taken, IDS)).toEqual({
      ok: false,
      refusal: 'PROJECT_HAS_OTHER_MANAGER',
    })
  })

  it('accepts a project the target already manages', () => {
    const mine = [{ id: 'p1', managerId: TARGET }, ...freeProjects.slice(1)]
    expect(preflight(admin, PARTNERS, mine, IDS)).toEqual({ ok: true, alreadyMigrated: false })
  })
})

const RECEIVER: CutPerson = {
  id: 'rcv',
  role: 'SENIOR',
  seniorSharePercent: 40,
  dropSharePercent: 7,
}
const SENIOR: CutPerson = {
  id: 'snr',
  role: 'SENIOR',
  seniorSharePercent: 30,
  dropSharePercent: null,
}
const ADMIN_SENIOR: CutPerson = {
  id: 'adm',
  role: 'ADMIN',
  seniorSharePercent: 40,
  dropSharePercent: null,
}
const DROP: CutPerson = { id: 'drp', role: 'JUNIOR', seniorSharePercent: null, dropSharePercent: 9 }

const project = (over: Partial<CutProject> = {}): CutProject => ({
  seniorId: null,
  managerId: null,
  dropId: null,
  seniorSharePercentOverride: null,
  dropSharePercentOverride: null,
  ...over,
})

function loaders(people: CutPerson[]): CutLoaders & { seniorShare: ReturnType<typeof vi.fn> } {
  const seniorShare = vi.fn(async (_p: CutProject, person: CutPerson) => ({
    value: person.seniorSharePercent ?? 0,
    source: 'USER_DEFAULT' as const,
  }))
  return {
    person: async (id: string | null) => people.find((p) => p.id === id),
    seniorShare,
  }
}

const NONE = { value: 0, source: null }

describe('resolveIncomeCuts', () => {
  it('refuses an income without a project', async () => {
    expect(await resolveIncomeCuts('ADMIN_INCOME', null, null, loaders([]))).toEqual({
      ok: false,
      refusal: 'NO_PROJECT',
    })
  })

  it('SENIOR_INCOME: the receiver is the senior, the project drop gives the drop cut', async () => {
    const p = project({ dropId: DROP.id })
    expect(
      await resolveIncomeCuts('SENIOR_INCOME', RECEIVER.id, p, loaders([RECEIVER, DROP])),
    ).toEqual({
      ok: true,
      senior: { value: 40, source: 'USER_DEFAULT' },
      drop: { value: 9, source: 'USER_DEFAULT' },
    })
  })

  it('SENIOR_INCOME: an ADMIN receiver still keeps the resolved cut, as the writer does', async () => {
    const result = await resolveIncomeCuts(
      'SENIOR_INCOME',
      ADMIN_SENIOR.id,
      project(),
      loaders([ADMIN_SENIOR]),
    )
    expect(result).toEqual({ ok: true, senior: { value: 40, source: 'USER_DEFAULT' }, drop: NONE })
  })

  it('SENIOR_INCOME: a manager-owned project gives senior 0 without reading the receiver', async () => {
    const l = loaders([])
    const p = project({ seniorId: 'm', managerId: 'm' })
    expect(await resolveIncomeCuts('SENIOR_INCOME', 'gone', p, l)).toEqual({
      ok: true,
      senior: NONE,
      drop: NONE,
    })
    expect(l.seniorShare).not.toHaveBeenCalled()
  })

  it('SENIOR_INCOME: refuses a missing receiver', async () => {
    expect(await resolveIncomeCuts('SENIOR_INCOME', 'gone', project(), loaders([]))).toEqual({
      ok: false,
      refusal: 'RECEIVER_MISSING',
    })
    expect(await resolveIncomeCuts('SENIOR_INCOME', null, project(), loaders([]))).toEqual({
      ok: false,
      refusal: 'RECEIVER_MISSING',
    })
  })

  it('DROP_INCOME: the project senior gives the senior cut, the receiver is the drop', async () => {
    const p = project({ seniorId: SENIOR.id, dropSharePercentOverride: 12 })
    expect(await resolveIncomeCuts('DROP_INCOME', DROP.id, p, loaders([SENIOR, DROP]))).toEqual({
      ok: true,
      senior: { value: 30, source: 'USER_DEFAULT' },
      drop: { value: 12, source: 'PROJECT' },
    })
  })

  it('DROP_INCOME: refuses a missing receiver', async () => {
    expect(await resolveIncomeCuts('DROP_INCOME', 'gone', project(), loaders([]))).toEqual({
      ok: false,
      refusal: 'RECEIVER_MISSING',
    })
  })

  it('ADMIN_INCOME: an ADMIN project senior owes no cut', async () => {
    const l = loaders([ADMIN_SENIOR])
    const p = project({ seniorId: ADMIN_SENIOR.id })
    expect(await resolveIncomeCuts('ADMIN_INCOME', null, p, l)).toEqual({
      ok: true,
      senior: NONE,
      drop: NONE,
    })
    expect(l.seniorShare).not.toHaveBeenCalled()
  })

  it('ADMIN_INCOME: a manager-owned project owes its senior no cut', async () => {
    const p = project({ seniorId: SENIOR.id, managerId: SENIOR.id })
    expect(await resolveIncomeCuts('ADMIN_INCOME', null, p, loaders([SENIOR]))).toEqual({
      ok: true,
      senior: NONE,
      drop: NONE,
    })
  })

  it('ADMIN_INCOME: a non-admin senior and a drop give both cuts', async () => {
    const p = project({ seniorId: SENIOR.id, dropId: DROP.id })
    expect(await resolveIncomeCuts('ADMIN_INCOME', null, p, loaders([SENIOR, DROP]))).toEqual({
      ok: true,
      senior: { value: 30, source: 'USER_DEFAULT' },
      drop: { value: 9, source: 'USER_DEFAULT' },
    })
  })

  it('refuses a project senior whose row is gone (an unknown cut is never 0)', async () => {
    const p = project({ seniorId: 'gone' })
    expect(await resolveIncomeCuts('ADMIN_INCOME', null, p, loaders([]))).toEqual({
      ok: false,
      refusal: 'SENIOR_MISSING',
    })
  })

  it('refuses a project drop whose row is gone (an unknown cut is never 0)', async () => {
    const p = project({ dropId: 'gone' })
    expect(await resolveIncomeCuts('ADMIN_INCOME', null, p, loaders([]))).toEqual({
      ok: false,
      refusal: 'DROP_MISSING',
    })
  })

  it('refuses a resolved percent that is not a finite number', async () => {
    const l = loaders([SENIOR])
    l.seniorShare.mockResolvedValueOnce({ value: Number.NaN, source: 'USER_DEFAULT' })
    const p = project({ seniorId: SENIOR.id })
    expect(await resolveIncomeCuts('ADMIN_INCOME', null, p, l)).toEqual({
      ok: false,
      refusal: 'NO_PERCENT',
    })
  })

  it('refuses a drop percent that is not a finite number', async () => {
    const p = project({ dropId: DROP.id, dropSharePercentOverride: Number.POSITIVE_INFINITY })
    expect(await resolveIncomeCuts('ADMIN_INCOME', null, p, loaders([DROP]))).toEqual({
      ok: false,
      refusal: 'NO_PERCENT',
    })
  })
})

describe('iouDisagreement', () => {
  const cuts = { senior: 40, drop: 5 }

  it('accepts an income without IOUs', () => {
    expect(iouDisagreement('1000', cuts, [])).toBeNull()
  })

  it('accepts IOUs whose parts sum to the rounded share, with or without their own percent', () => {
    const ious = [
      { kind: 'SENIOR' as const, amount: '150.05', percent: 40 },
      { kind: 'SENIOR' as const, amount: '250.082', percent: null },
      { kind: 'DROP' as const, amount: '50.0165', percent: 5 },
    ]
    expect(iouDisagreement('1000.33', cuts, ious)).toBeNull()
  })

  it('flags a senior IOU whose amount differs by one minor unit', () => {
    const ious = [{ kind: 'SENIOR' as const, amount: '400.000001', percent: 40 }]
    expect(iouDisagreement('1000', cuts, ious)).toBe('SENIOR')
  })

  it('flags a drop IOU whose amount differs', () => {
    const ious = [{ kind: 'DROP' as const, amount: '49.99', percent: 5 }]
    expect(iouDisagreement('1000', cuts, ious)).toBe('DROP')
  })

  it('flags an IOU whose own percent differs even when the amount agrees', () => {
    const ious = [{ kind: 'SENIOR' as const, amount: '400', percent: 41 }]
    expect(iouDisagreement('1000', cuts, ious)).toBe('SENIOR')
  })

  it('flags one IOU part with a wrong percent beside a part without one', () => {
    const ious = [
      { kind: 'SENIOR' as const, amount: '150', percent: 41 },
      { kind: 'SENIOR' as const, amount: '250', percent: null },
    ]
    expect(iouDisagreement('1000', cuts, ious)).toBe('SENIOR')
  })

  it('flags an IOU against a zero cut', () => {
    const ious = [{ kind: 'SENIOR' as const, amount: '1', percent: null }]
    expect(iouDisagreement('1000', { senior: 0, drop: 0 }, ious)).toBe('SENIOR')
  })
})

describe('managerSnapshotAction', () => {
  it('skips a row the writer would not snapshot', () => {
    expect(managerSnapshotAction(null)).toBe('SKIP')
  })

  it('skips a row without a manager', () => {
    const none = { managerId: null, managerSharePercent: null, managerSharePercentSource: null }
    expect(managerSnapshotAction(none)).toBe('SKIP')
  })

  it('applies a manager without a resolved percent as the API does, flagged as an unknown cut', () => {
    const unresolved = {
      managerId: 'm',
      managerSharePercent: null,
      managerSharePercentSource: null,
    }
    expect(managerSnapshotAction(unresolved)).toBe('APPLY_UNKNOWN_CUT')
  })

  it('applies a resolved manager share, including 0', () => {
    const zero = {
      managerId: 'm',
      managerSharePercent: 0,
      managerSharePercentSource: 'PROJECT' as const,
    }
    expect(managerSnapshotAction(zero)).toBe('APPLY')
  })
})
