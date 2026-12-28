/**
 * Who writes a user is decided on the operator's locked row: `lockWriteActor` itself, then what each
 * write asks it to lock, before anything else in the transaction, and that a refused operator opens
 * no transaction at all. The races are in `users.locked-decisions.realdb.integration.spec.ts`.
 */
import type { SessionUser } from '@crm/shared'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiError } from '../common/api-error'
import { lockUserRowsFirst } from '../common/lock-order'
import { markUserEditDirty } from '../job-sourcing/dirty-producers'
import { baseInput, makeHarness } from '../test/create-user-harness'
import { AdminUserUpdateService, type AdminUserUpdateHelpers } from './admin-user-update.service'
import { DropCreationService } from './drop-creation.service'
import { PersonalEmailInviteService } from './personal-email-invite.service'
import { assertHrsExclusivelyMine, assertManagerMayCreate } from './manager-create.util'
import * as gates from './manager-user-writes'
import type { WriteActor } from './manager-user-writes'
import { SalaryService, type SalaryHelpers } from './salary.service'
import { UserArchiveService } from './user-archive.service'
import { UsersController } from './users.controller'
import { UsersService } from './users.service'

vi.mock('../common/lock-order', async (original) => ({
  ...(await original<typeof import('../common/lock-order')>()),
  lockUserRowsFirst: vi.fn(),
}))
vi.mock('../common/manager-assign', async (original) => ({
  ...(await original<typeof import('../common/manager-assign')>()),
  assertAssignableManager: vi.fn(),
}))
vi.mock('../job-sourcing/dirty-producers')
// The HRs' ties are locked by their own spec (archive-scope-lock.util.spec.ts).
vi.mock('./archive-scope-lock.util', async (original) => ({
  ...(await original<typeof import('./archive-scope-lock.util')>()),
  lockTiesOf: vi.fn(),
}))
vi.mock('./manager-create.util', async (original) => ({
  ...(await original<typeof import('./manager-create.util')>()),
  assertManagerMayCreate: vi.fn(),
  assertHrsExclusivelyMine: vi.fn(),
}))
vi.mock('./manager-user-writes', async (original) => {
  const real = await original<typeof import('./manager-user-writes')>()
  return {
    ...real,
    lockWriteActor: vi.fn(real.lockWriteActor),
    assertActorMayWriteUser: vi.fn(),
    assertArchiveCascadeInScope: vi.fn(),
    assertUnarchiveCascadeInScope: vi.fn(),
  }
})

const locks = vi.mocked(lockUserRowsFirst)
const lockGate = vi.mocked(gates.lockWriteActor)
const REFUSED = apiError('MANAGER_USER_NOT_EXCLUSIVE', 403)
const STOP = new Error('locked')
const MANAGER = { id: 'mgr-1', role: 'MANAGER' } as const
const ADMIN = { id: 'adm-1', role: 'ADMIN' } as const
const SELF = { id: 'u-1', role: 'JUNIOR' } as const
const row = (id: string, role: string, archivedAt: Date | null = null) =>
  ({ id, role, archivedAt }) as Awaited<ReturnType<typeof lockUserRowsFirst>>[number]

let realLockUserRowsFirst: typeof lockUserRowsFirst
let realLockWriteActor: typeof gates.lockWriteActor
beforeAll(async () => {
  ;({ lockUserRowsFirst: realLockUserRowsFirst } =
    await vi.importActual<typeof import('../common/lock-order')>('../common/lock-order'))
  ;({ lockWriteActor: realLockWriteActor } =
    await vi.importActual<typeof import('./manager-user-writes')>('./manager-user-writes'))
})

beforeEach(() => {
  vi.resetAllMocks()
  lockGate.mockImplementation(realLockWriteActor)
})

describe('lockWriteActor', () => {
  const tx = {} as never

  it('locks the session user, the real operator and the others in one call, and returns their rows', async () => {
    const rows = [row('mgr-1', 'MANAGER'), row('real-1', 'ADMIN'), row('u-1', 'HR')]
    locks.mockResolvedValueOnce(rows)
    const actor = { ...MANAGER, impersonatorId: 'real-1' }
    await expect(gates.lockWriteActor(tx, actor, [['u-1', 'update']])).resolves.toBe(rows)
    expect(locks.mock.calls).toEqual([
      [
        tx,
        [
          ['mgr-1', 'share'],
          ['real-1', 'share'],
          ['u-1', 'update'],
        ],
      ],
    ])
  })

  it('without impersonation it names the session user alone, and the strength of the others wins', async () => {
    locks.mockResolvedValueOnce([row('adm-1', 'ADMIN')])
    await gates.lockWriteActor(tx, ADMIN, [['adm-1', 'update']])
    expect(new Map(locks.mock.calls[0]![1] as Array<[string, string]>)).toEqual(
      new Map([['adm-1', 'update']]),
    )
  })

  it('an operator who is archived or gone by now: 403', async () => {
    locks.mockResolvedValueOnce([row('mgr-1', 'MANAGER', new Date())])
    await expect(gates.lockWriteActor(tx, MANAGER, [])).rejects.toMatchObject({ status: 403 })
    locks.mockResolvedValueOnce([row('u-1', 'MANAGER')])
    await expect(gates.lockWriteActor(tx, MANAGER, [])).rejects.toMatchObject({ status: 403 })
  })

  it('the ADMIN behind an impersonation is archived or no ADMIN by now: 403', async () => {
    const actor = { ...MANAGER, impersonatorId: 'real-1' }
    for (const operator of [row('real-1', 'ADMIN', new Date()), row('real-1', 'MANAGER')]) {
      locks.mockResolvedValueOnce([row('mgr-1', 'MANAGER'), operator])
      await expect(gates.lockWriteActor(tx, actor, [])).rejects.toMatchObject({ status: 403 })
    }
  })

  it('an operator with another role by now: the refusal of the route', async () => {
    locks.mockResolvedValue([row('mgr-1', 'HR'), row('real-1', 'ADMIN')])
    const actor = { ...MANAGER, impersonatorId: 'real-1' }
    await expect(gates.lockWriteActor(tx, actor, [])).rejects.toMatchObject({
      status: 403,
      response: { code: 'FORBIDDEN_INSUFFICIENT_ROLE' },
    })
    await expect(
      gates.lockWriteActor(tx, actor, [], 'DROP_ARCHIVE_ADMIN_ONLY'),
    ).rejects.toMatchObject({ status: 403, response: { code: 'DROP_ARCHIVE_ADMIN_ONLY' } })
  })
})

/** A database whose only unlocked read finds `user`, and whose transaction can do nothing itself. */
function fakeDb(user: Record<string, unknown> | undefined) {
  const tx = {}
  const transaction = vi.fn((run: (t: unknown) => unknown) => run(tx))
  const select = () => ({ from: () => ({ where: async () => (user ? [user] : []) }) })
  const query = { userEmails: { findFirst: async () => ({ id: 'e-1', email: 'old@cc.com' }) } }
  return { tx, transaction, db: { db: { select, transaction, query } } }
}
type Fake = ReturnType<typeof fakeDb>

const person = (over: Record<string, unknown> = {}) => ({
  id: 'u-1',
  role: 'JUNIOR',
  email: 'u@cc.com',
  technicalRoles: [],
  archivedAt: null,
  ...over,
})
const archiveService = (f: Fake) => {
  const none = {} as never
  return new UserArchiveService(f.db as never, none, none, none, none, none)
}
const updateService = (f: Fake, user: unknown = person()) =>
  new AdminUserUpdateService(
    f.db as never,
    {
      findById: async () => user,
      diff: () => ({}),
      recordAudit: async () => undefined,
    } as unknown as AdminUserUpdateHelpers,
  )
const salaryService = (f: Fake) =>
  new SalaryService(f.db as never, { findById: async () => person() } as unknown as SalaryHelpers)
const dropService = (f: Fake) =>
  new DropCreationService(
    f.db as never,
    {} as never,
    {} as never,
    {} as never,
    {
      findByEmail: async () => undefined,
      assertEmailAvailable: async () => undefined,
    } as never,
  )
const inviteService = (f: Fake) =>
  new PersonalEmailInviteService(f.db as never, { record: vi.fn() } as never)
const requisites = (f: Fake, actor: WriteActor) =>
  updateService(f).updateRequisites('u-1', { paymentMethod: 'USDT_ERC20' } as never, actor)
const dropInput = { email: 'd@cc.com', displayName: 'D', hrIds: ['hr-1', 'hr-2'] }
const usersService = (f: Fake) => {
  const none = {} as never
  return new UsersService(
    f.db as never,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
  )
}

type Door = {
  name: string
  user?: Record<string, unknown>
  actor?: WriteActor
  fire: (f: Fake, actor: WriteActor) => Promise<unknown>
  /** What `lockWriteActor` is asked for, after `tx` and the actor. */
  asks: unknown[]
}
const update =
  (data: Record<string, unknown>, user?: Record<string, unknown>) =>
  (f: Fake, actor: WriteActor): Promise<unknown> =>
    updateService(f, person(user)).adminUpdateUser('u-1', data, actor.id, actor)

const DOORS: Door[] = [
  { name: 'edit by a MANAGER', fire: update({ displayName: 'N' }), asks: [[['u-1', 'update']]] },
  {
    name: 'edit by an ADMIN',
    actor: ADMIN,
    fire: update({ displayName: 'N' }),
    asks: [[['u-1', 'no key update']]],
  },
  {
    name: 'edit of a team list',
    actor: ADMIN,
    fire: update({ hrIds: ['hr-1', 'hr-2'] }, { role: 'SENIOR', technicalRoles: ['BACKEND'] }),
    asks: [
      [
        ['hr-1', 'share'],
        ['hr-2', 'share'],
        ['u-1', 'no key update'],
      ],
    ],
  },
  {
    name: 'role change by a MANAGER',
    fire: (f, actor) => updateService(f).changeRole('u-1', 'HR', actor.id, actor),
    asks: [[['u-1', 'update']]],
  },
  {
    name: 'note',
    fire: (f, actor) => updateService(f).setAdminNote('u-1', 'n', actor),
    asks: [[['u-1', 'no key update']]],
  },
  {
    name: 'salary',
    fire: (f, actor) => salaryService(f).changeSalary('u-1', { monthlySalary: 1 }, actor.id, actor),
    asks: [[['u-1', 'no key update']]],
  },
  {
    name: 'salary by an ADMIN',
    actor: ADMIN,
    fire: (f, actor) => salaryService(f).changeSalary('u-1', { monthlySalary: 1 }, actor.id, actor),
    asks: [[['u-1', 'no key update']]],
  },
  {
    name: 'archive',
    fire: (f, actor) => archiveService(f).archive('u-1', actor.id, actor),
    asks: [[['u-1', 'update']]],
  },
  {
    name: 'archive of a drop',
    user: person({ role: 'DROP' }),
    fire: (f, actor) => archiveService(f).archiveDrop('u-1', actor as SessionUser),
    asks: [[['u-1', 'update']], 'DROP_ARCHIVE_ADMIN_ONLY'],
  },
  {
    name: 'restore',
    user: person({ archivedAt: new Date() }),
    fire: (f, actor) => archiveService(f).unarchive('u-1', actor.id, actor),
    asks: [[['u-1', 'update']]],
  },
  {
    name: 'new drop',
    fire: (f, actor) => dropService(f).createDrop(dropInput, actor as SessionUser),
    asks: [
      [
        ['hr-1', 'no key update'],
        ['hr-2', 'no key update'],
      ],
      'DROP_CREATE_ADMIN_ONLY',
    ],
  },
  {
    name: 'new drop by an ADMIN',
    actor: ADMIN,
    fire: (f, actor) => dropService(f).createDrop(dropInput, actor as SessionUser),
    asks: [
      [
        ['hr-1', 'share'],
        ['hr-2', 'share'],
      ],
      'DROP_CREATE_ADMIN_ONLY',
    ],
  },
  { name: 'own requisites', actor: SELF, fire: requisites, asks: [[['u-1', 'no key update']]] },
  {
    name: 'requisites by an ADMIN',
    actor: ADMIN,
    fire: requisites,
    asks: [[['u-1', 'no key update']]],
  },
  {
    name: 'own profile',
    actor: SELF,
    fire: (f, actor) => usersService(f).updateProfile('u-1', { displayName: 'N' }, actor),
    asks: [[['u-1', 'no key update']]],
  },
  {
    name: 'change of the personal email',
    actor: ADMIN,
    fire: (f, actor) => inviteService(f).changePersonalEmail('u-1', null, actor),
    asks: [[['u-1', 'no key update']]],
  },
  {
    name: 'resend of the invite',
    actor: ADMIN,
    fire: (f, actor) => inviteService(f).resendPersonalEmailInvite('u-1', actor),
    asks: [[['u-1', 'no key update']]],
  },
]

describe('every write locks the operator with the rows it names, before its other reads', () => {
  it.each(DOORS)('$name', async ({ user = person(), actor = MANAGER, fire, asks }) => {
    lockGate.mockRejectedValueOnce(STOP)
    const f = fakeDb(user)
    await expect(fire(f, actor)).rejects.toBe(STOP)
    expect(lockGate.mock.calls).toEqual([[f.tx, actor, ...asks]])
  })

  it.each(DOORS)(
    '$name: a deadlock victim starts again',
    async ({ user = person(), actor = MANAGER, fire }) => {
      lockGate
        .mockRejectedValueOnce(Object.assign(new Error('deadlock detected'), { code: '40P01' }))
        .mockRejectedValueOnce(STOP)
      const f = fakeDb(user)
      await expect(fire(f, actor)).rejects.toBe(STOP)
      expect(f.transaction).toHaveBeenCalledTimes(2)
    },
  )

  it.each(DOORS)(
    '$name: a third deadlock answers 409',
    async ({ user = person(), actor = MANAGER, fire }) => {
      lockGate.mockRejectedValue(Object.assign(new Error('deadlock detected'), { code: '40P01' }))
      const f = fakeDb(user)
      await expect(fire(f, actor)).rejects.toMatchObject({
        status: 409,
        response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
      })
      expect(f.transaction).toHaveBeenCalledTimes(3)
    },
  )
})

describe('PATCH users/me decides on the locked acting user like the other user writes', () => {
  const behind = { ...SELF, impersonatorId: 'real-1' }
  const me = row('u-1', 'JUNIOR')

  it.each([
    ['an archived session user', SELF, [row('u-1', 'JUNIOR', new Date())]],
    ['a session user whose row is gone', SELF, []],
    ['a session user with another role by now', SELF, [row('u-1', 'HR')]],
    ['an archived ADMIN behind the session', behind, [me, row('real-1', 'ADMIN', new Date())]],
    ['an operator behind the session who is no ADMIN', behind, [me, row('real-1', 'HR')]],
  ])('%s: 403, before anything else', async (_, actor, rows) => {
    locks.mockResolvedValueOnce(rows)
    // The transaction of this database can do nothing, so a step past the check would fail.
    const f = fakeDb(person())
    await expect(
      usersService(f).updateProfile('u-1', { displayName: 'N' }, actor),
    ).rejects.toMatchObject({ status: 403, response: { code: 'FORBIDDEN_INSUFFICIENT_ROLE' } })
  })
})

describe('a MANAGER out of scope is refused before any row lock', () => {
  const scopeGates = [
    gates.assertActorMayWriteUser,
    gates.assertArchiveCascadeInScope,
    gates.assertUnarchiveCascadeInScope,
  ]

  it.each(DOORS.filter((door) => !door.actor && door.name !== 'new drop'))(
    '$name',
    async ({ user = person(), fire }) => {
      for (const gate of scopeGates) vi.mocked(gate).mockRejectedValue(REFUSED)
      const f = fakeDb(user)
      await expect(fire(f, MANAGER)).rejects.toBe(REFUSED)
      expect(f.transaction).not.toHaveBeenCalled()
      const asked = scopeGates.flatMap((gate) => vi.mocked(gate).mock.calls as unknown[][])
      expect(asked).toEqual([expect.arrayContaining([f.db, 'u-1'])])
    },
  )

  it('an ADMIN who archives another ADMIN is refused there too', async () => {
    const f = fakeDb(person({ role: 'ADMIN' }))
    await expect(archiveService(f).archive('u-1', 'adm-1', ADMIN)).rejects.toMatchObject({
      response: { code: 'CANNOT_ARCHIVE_ANOTHER_ADMIN' },
    })
    expect(f.transaction).not.toHaveBeenCalled()
    expect(gates.assertArchiveCascadeInScope).not.toHaveBeenCalled()
  })

  // The answer about the person's state comes from the transaction, whoever asks.
  it.each([
    ['archive of nobody', undefined, (f: Fake) => archiveService(f).archive('u-1', 'm', MANAGER)],
    [
      'archive of an archived user',
      person({ role: 'ADMIN', archivedAt: new Date() }),
      (f: Fake) => archiveService(f).archive('u-1', 'm', MANAGER),
    ],
    [
      'archive of no drop',
      person(),
      (f: Fake) => archiveService(f).archiveDrop('u-1', MANAGER as unknown as SessionUser),
    ],
    [
      'drop archive of nobody',
      undefined,
      (f: Fake) => archiveService(f).archiveDrop('u-1', MANAGER as unknown as SessionUser),
    ],
    [
      'archive of an archived drop',
      person({ role: 'DROP', archivedAt: new Date() }),
      (f: Fake) => archiveService(f).archiveDrop('u-1', MANAGER as unknown as SessionUser),
    ],
    ['restore of nobody', undefined, (f: Fake) => archiveService(f).unarchive('u-1', 'm', MANAGER)],
  ])('%s: no check before the transaction', async (_name, user, fire) => {
    for (const gate of scopeGates) vi.mocked(gate).mockRejectedValue(REFUSED)
    lockGate.mockRejectedValueOnce(STOP)
    await expect(fire(fakeDb(user))).rejects.toBe(STOP)
  })

  it.each([
    ['archiveDrop', (f: Fake) => archiveService(f).archiveDrop('u-1', ADMIN as never)],
    ['unarchive', (f: Fake) => archiveService(f).unarchive('u-1', 'adm-1', ADMIN)],
  ])('%s by an ADMIN asks no scope', async (_name, fire) => {
    lockGate.mockRejectedValueOnce(STOP)
    await expect(fire(fakeDb(person({ role: 'DROP' })))).rejects.toBe(STOP)
    for (const gate of scopeGates) expect(gate).not.toHaveBeenCalled()
  })
})

describe('a role that moved between the first read and the lock', () => {
  const locked = (role: string) =>
    locks.mockResolvedValueOnce([row('adm-1', 'ADMIN'), row('u-1', role)])
  const changed = { status: 409, response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' } }

  it.each([
    [
      'edit',
      (f: Fake, before: unknown) =>
        updateService(f, before).adminUpdateUser('u-1', { role: 'JUNIOR' }, ADMIN.id, ADMIN),
    ],
    [
      'role change',
      (f: Fake, before: unknown) =>
        updateService(f, before).changeRole('u-1', 'JUNIOR', ADMIN.id, ADMIN),
    ],
  ])('%s by an ADMIN: 409, nothing is written', async (_name, fire) => {
    locked('JUNIOR')
    const f = fakeDb(undefined)
    const write = vi.fn()
    Object.assign(f.tx, { update: write, insert: write, delete: write, select: write })
    await expect(fire(f, person({ role: 'HR' }))).rejects.toMatchObject(changed)
    expect(write).not.toHaveBeenCalled()
    expect(markUserEditDirty).not.toHaveBeenCalled()
  })

  it('the same role: the change goes on, the dirty mark carries the replaced one', async () => {
    locked('HR')
    const f = fakeDb(undefined)
    const returning = async () => [person()]
    Object.assign(f.tx, {
      select: () => ({ from: () => ({ where: async () => [person()] }) }),
      update: () => ({ set: () => ({ where: () => ({ returning }) }) }),
    })
    const before = person({ role: 'HR', monthlySalary: '1000' })
    await updateService(f, before).changeRole('u-1', 'JUNIOR', ADMIN.id, ADMIN)
    expect(vi.mocked(markUserEditDirty).mock.calls).toEqual([
      [f.tx, 'u-1', before, expect.anything()],
    ])
  })
})

describe('unarchive', () => {
  it('without an actor (an internal call) locks no operator', async () => {
    const svc = archiveService(fakeDb(person()))
    const pair = vi.spyOn(svc, 'unarchivePairTx').mockRejectedValueOnce(STOP)
    await expect(svc.unarchive('u-1')).rejects.toBe(STOP)
    expect(pair).toHaveBeenCalledTimes(1)
    expect(lockGate).not.toHaveBeenCalled()
  })

  it('the route passes the session user as the operator', async () => {
    const unarchive = vi.fn().mockRejectedValue(STOP)
    const c = new UsersController({ unarchive } as never, {} as never, {} as never, {} as never)
    const admin = { ...ADMIN, impersonatorId: 'real-1' } as unknown as SessionUser
    await expect(c.unarchiveUser(admin, 'u-1')).rejects.toBe(STOP)
    expect(unarchive.mock.calls[0]).toEqual(['u-1', 'adm-1', admin])
  })
})

describe('createDrop', () => {
  it('an HR who stopped being exclusive meanwhile: refused under the lock, nothing is made', async () => {
    lockGate.mockResolvedValueOnce([])
    vi.mocked(assertHrsExclusivelyMine)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(REFUSED)
    const insert = vi.fn()
    const createDropTeam = vi.fn()
    const f = fakeDb(undefined)
    Object.assign(f.tx, { insert })
    const service = new DropCreationService(
      f.db as never,
      { createDropTeam } as never,
      {} as never,
      {} as never,
      {
        findByEmail: async () => undefined,
        assertEmailAvailable: async () => undefined,
      } as never,
    )
    await expect(service.createDrop(dropInput, MANAGER as unknown as SessionUser)).rejects.toBe(
      REFUSED,
    )
    // The repeated check reads on the transaction, not on the pool.
    expect(vi.mocked(assertHrsExclusivelyMine).mock.calls.at(-1)![0]).toEqual({ db: f.tx })
    expect(insert).not.toHaveBeenCalled()
    expect(createDropTeam).not.toHaveBeenCalled()
  })
})

describe('createUser', () => {
  beforeEach(() => void locks.mockImplementation(realLockUserRowsFirst))

  const create = (h: ReturnType<typeof makeHarness>, over: Parameters<typeof baseInput>[0]) =>
    (h.service as unknown as Pick<UsersService, 'createUser'>).createUser(baseInput(over))
  const senior = { role: 'SENIOR', hrIds: ['hr-1'] } satisfies Parameters<typeof baseInput>[0]
  const staff = { staffRoles: { 'hr-1': 'HR' } }

  it('locks the operator, the chosen manager and the HRs of the new team in one call', async () => {
    const h = makeHarness(staff)
    lockGate.mockRejectedValueOnce(STOP)
    await expect(create(h, { ...senior, teamManagerId: 'MGR-2' })).rejects.toBe(STOP)
    expect(lockGate.mock.calls).toEqual([
      [
        h.tx,
        { id: 'admin-1', role: 'ADMIN' },
        [
          ['mgr-2', 'share'],
          ['hr-1', 'share'],
        ],
      ],
    ])
  })

  it('a MANAGER holds the HRs against a join', async () => {
    const h = makeHarness(staff)
    lockGate.mockRejectedValueOnce(STOP)
    const by = { actorRole: 'MANAGER', actorId: 'mgr-1' } as const
    await expect(create(h, { ...senior, ...by })).rejects.toBe(STOP)
    expect(lockGate.mock.calls[0]!.slice(1)).toEqual([
      { id: 'mgr-1', role: 'MANAGER' },
      [['hr-1', 'no key update']],
    ])
  })

  it('hands the ADMIN behind an impersonation to the lock', async () => {
    const h = makeHarness()
    lockGate.mockRejectedValueOnce(STOP)
    await expect(create(h, { impersonatorId: 'real-1' })).rejects.toBe(STOP)
    expect(lockGate.mock.calls[0]![1]).toEqual({
      id: 'admin-1',
      role: 'ADMIN',
      impersonatorId: 'real-1',
    })
  })

  it('locks the operator alone when it enrols nobody', async () => {
    const h = makeHarness()
    lockGate.mockRejectedValueOnce(STOP)
    await expect(create(h, {})).rejects.toBe(STOP)
    expect(lockGate.mock.calls[0]!.slice(1)).toEqual([{ id: 'admin-1', role: 'ADMIN' }, []])
  })

  it('the manager is judged on his locked row', async () => {
    const h = makeHarness(staff)
    lockGate.mockResolvedValueOnce([row('hr-1', 'HR'), row('mgr-2', 'HR')])
    await expect(create(h, { ...senior, teamManagerId: 'mgr-2' })).rejects.toMatchObject({
      response: { code: 'MANAGER_ASSIGN_NOT_A_MANAGER' },
    })
    lockGate.mockResolvedValueOnce([row('hr-1', 'HR'), row('mgr-2', 'MANAGER')])
    await expect(create(h, { ...senior, teamManagerId: 'mgr-2' })).resolves.toBeDefined()
  })

  it('a MANAGER whose scope moved meanwhile: refused in the transaction, nothing is written', async () => {
    const h = makeHarness()
    lockGate.mockResolvedValueOnce([])
    vi.mocked(assertManagerMayCreate)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(REFUSED)
    await expect(create(h, { actorRole: 'MANAGER', actorId: 'mgr-1' })).rejects.toBe(REFUSED)
    expect(h.tx.insert).not.toHaveBeenCalled()
  })

  describe('a senior who joins a drop team', () => {
    const join = { role: 'SENIOR', teamMode: 'JOIN_DROP_TEAM', dropTeamId: 'dt-1' } as const
    const asHr = { ...join, actorRole: 'HR', actorId: 'hr-9' } as const

    it('an HR who left the team meanwhile: refused under the team lock, nothing is written', async () => {
      const h = makeHarness({ isMember: true })
      h.joinLock.activeTeams = []
      lockGate.mockResolvedValueOnce([])
      await expect(create(h, asHr)).rejects.toMatchObject({
        status: 403,
        response: { code: 'HR_JOIN_OWN_DROP_TEAM_ONLY' },
      })
      expect(h.joinLock.teamLocks).toEqual([['no key update', 'dt-1']])
      expect(h.joinLock.memberLocks).toEqual([['share', 'dt-1', 'hr-9']])
      expect(h.tx.insert).not.toHaveBeenCalled()
    })

    it('an ADMIN needs no membership; the team is locked all the same', async () => {
      const h = makeHarness()
      lockGate.mockResolvedValueOnce([])
      await expect(create(h, join)).resolves.toBeDefined()
      expect(h.joinLock.teamLocks).toEqual([['no key update', 'dt-1']])
    })

    it('an archived team, of any type, is refused as archived before anything is written', async () => {
      const h = makeHarness()
      h.joinLock.teamArchivedAt = new Date()
      lockGate.mockResolvedValueOnce([])
      await expect(create(h, join)).rejects.toMatchObject({
        status: 400,
        response: { code: 'TEAM_ALREADY_ARCHIVED' },
      })
      expect(h.tx.insert).not.toHaveBeenCalled()
    })

    it('a senior with an own team locks no drop team', async () => {
      const h = makeHarness(staff)
      lockGate.mockResolvedValueOnce([])
      await expect(create(h, { ...senior, dropTeamId: 'dt-1' })).resolves.toBeDefined()
      expect(h.joinLock.teamLocks).toEqual([])
    })
  })
})

describe('what the requisites and personal email writes decide under the lock', () => {
  const real = { ...ADMIN, impersonatorId: 'real-1' }

  const walletTx = (role: string) => {
    const f = fakeDb(person())
    const write = vi.fn(() => ({ set: () => ({ where: () => ({ returning: async () => [{}] }) }) }))
    const locked = { for: async () => [{ role, walletUsdtErc20: null }] }
    Object.assign(f.tx, {
      // `where()` answers the plain before-row read; `.for()` the locked one.
      select: () => ({
        from: () => ({ where: () => Object.assign(Promise.resolve([{ id: 'u-1' }]), locked) }),
      }),
      update: write,
    })
    lockGate.mockResolvedValueOnce([])
    return { f, write }
  }
  const save = (f: Fake, paymentMethod: string) =>
    updateService(f).updateRequisites('u-1', { paymentMethod } as never, ADMIN)

  it.each(['SENIOR', 'ADMIN'])('a %s by now takes no bank requisites', async (role) => {
    const { f, write } = walletTx(role)
    await expect(save(f, 'BANK_UAH')).rejects.toMatchObject({
      status: 403,
      response: { code: 'SENIOR_ADMIN_USDT_ONLY' },
    })
    expect(write).not.toHaveBeenCalled()
  })

  it.each([
    ['JUNIOR', 'BANK_UAH'],
    ['SENIOR', 'USDT_ERC20'],
    ['ADMIN', 'USDT_ERC20'],
  ])('a %s saves %s', async (role, paymentMethod) => {
    const { f, write } = walletTx(role)
    await expect(save(f, paymentMethod)).resolves.toBeDefined()
    expect(write).toHaveBeenCalledOnce()
  })

  /** The PERSONAL row the transaction reads; `strengths` records how it was locked. */
  const emailTx = (rows: unknown[]) => {
    const f = fakeDb(person())
    const strengths: string[] = []
    const where = () =>
      Object.assign(Promise.resolve(rows), {
        for: async (strength: string) => {
          strengths.push(strength)
          return rows
        },
      })
    const remove = vi.fn(() => ({ where: async () => undefined }))
    const insert = vi.fn(() => ({ values: () => ({ onConflictDoUpdate: async () => [] }) }))
    Object.assign(f.tx, {
      select: () => ({ from: () => ({ where }) }),
      delete: remove,
      insert,
    })
    lockGate.mockResolvedValueOnce([])
    const record = vi.fn()
    const service = new PersonalEmailInviteService(f.db as never, { record } as never)
    return { service, record, remove, insert, strengths }
  }

  it('an address already removed by now: no delete and no record', async () => {
    const h = emailTx([])
    await expect(h.service.changePersonalEmail('u-1', null, ADMIN)).resolves.toBeNull()
    expect(h.remove).not.toHaveBeenCalled()
    expect(h.record).not.toHaveBeenCalled()
  })

  it('a removal names the operator behind an impersonation', async () => {
    const h = emailTx([{ id: 'e-1', email: 'old@cc.com' }])
    await h.service.changePersonalEmail('u-1', null, real)
    expect(h.remove).toHaveBeenCalledOnce()
    expect(h.record.mock.calls[0]![0]).toMatchObject({ actorId: 'real-1', targetId: 'u-1' })
  })

  it.each([
    ['no address by now', [], 400, 'PERSONAL_EMAIL_NOT_SET'],
    ['a verified one by now', [{ canLogin: true }], 409, 'PERSONAL_EMAIL_ALREADY_VERIFIED'],
  ])('resend to %s: refused, no token', async (_name, rows, status, code) => {
    const h = emailTx(rows)
    await expect(h.service.resendPersonalEmailInvite('u-1', ADMIN)).rejects.toMatchObject({
      status,
      response: { code },
    })
    expect(h.strengths).toEqual(['no key update'])
    expect(h.insert).not.toHaveBeenCalled()
    expect(h.record).not.toHaveBeenCalled()
  })

  it.each([
    ['the session user', ADMIN, 'adm-1'],
    ['the operator behind an impersonation', real, 'real-1'],
  ])('a resend is recorded under %s', async (_name, actor, actorId) => {
    const h = emailTx([{ id: 'e-1', email: 'old@cc.com', canLogin: false }])
    await h.service.resendPersonalEmailInvite('u-1', actor)
    expect(h.record.mock.calls[0]![0]).toMatchObject({ actorId, targetId: 'u-1' })
  })
})
