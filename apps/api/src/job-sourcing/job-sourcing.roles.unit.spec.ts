/**
 * manager-role plan PR 2 (SPEC-H-2): the first gate of every public `JobSourcingService` method,
 * for every role. It used to be a deny-list (`role === 'SENIOR'` refused, every other role went
 * on), so a MANAGER, JUNIOR or DROP passed this first gate (what a later check then did with him
 * varies by method; the controller's `@Roles` refuses all three). It is now an allow-list: ADMIN,
 * HR and (manager-role plan PR 3b) MANAGER pass, every other role (including one no branch names) is refused before any row is read. `Record<Role, …>` makes a new
 * role fail typecheck until its row is written.
 */
import { HttpException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { Role, SessionUser } from '@crm/shared'

import { JobSourcingService } from './job-sourcing.service'
import { JobSourceRegistry } from './registry/job-source-registry'

// Inert, like every other spec that loads a dirty producer.
vi.mock('./dirty-producers')

/** `assertSourcingRole` refuses with the coded 403 (review round 2). */
const GATE_CODE = 'FORBIDDEN_INSUFFICIENT_ROLE'

const PASSES_GATE: Record<Role, boolean> = {
  ADMIN: true,
  HR: true,
  SENIOR: false,
  JUNIOR: false,
  DROP: false,
  // PR 3b: a MANAGER passes the role gate; his per-senior scope is checked next (`managerReadsAnyOf`).
  MANAGER: true,
}

/** Any read past the gate throws this, so "passed the gate" is visible without a database. */
const touched = (): never => {
  throw new Error('TOUCHED')
}
const tripwire = new Proxy({}, { get: touched })

function service() {
  const registry = Object.create(JobSourceRegistry.prototype) as JobSourceRegistry
  return new JobSourcingService({ db: tripwire } as never, tripwire as never, registry)
}

function viewer(role: string): SessionUser {
  return {
    id: 'd1000000-0000-4000-aa00-000000000001',
    email: 'js-viewer@test.spec',
    displayName: 'JS Viewer',
    role,
  } as unknown as SessionUser
}

const SENIOR_ID = 'd1000000-0000-4000-aa00-000000000002'
const ID = 'd1000000-0000-4000-aa00-000000000003'

const CALLS: Record<string, (s: JobSourcingService, u: SessionUser) => Promise<unknown>> = {
  listExclusions: (s, u) => s.listExclusions(SENIOR_ID, u),
  createExclusion: (s, u) => s.createExclusion({ seniorId: SENIOR_ID, value: 'Acme' } as never, u),
  deleteExclusion: (s, u) => s.deleteExclusion(ID, u),
  listSuggestions: (s, u) => s.listSuggestions(SENIOR_ID, u),
  updateStatus: (s, u) => s.updateStatus(ID, { status: 'DISMISSED' } as never, u),
  openOpportunity: (s, u) => s.openOpportunity(ID, u),
}

/** true = the call got past the role gate; false = the gate refused it with a 403. */
async function passes(call: (typeof CALLS)[string], role: string): Promise<boolean> {
  return Promise.resolve()
    .then(() => call(service(), viewer(role)))
    .then(
      () => true,
      (e: unknown) =>
        !(
          e instanceof HttpException &&
          e.getStatus() === 403 &&
          (e.getResponse() as { code?: string }).code === GATE_CODE
        ),
    )
}

describe('JobSourcingService role gate — every role, every public method (allow-list)', () => {
  for (const [name, call] of Object.entries(CALLS)) {
    it.each(Object.entries(PASSES_GATE))(`${name}: %s passes the gate = %s`, async (role, ok) => {
      expect(await passes(call, role)).toBe(ok)
    })

    it(`${name}: a role no branch names is refused at the gate`, async () => {
      expect(await passes(call, 'ACCOUNTANT')).toBe(false)
    })
  }
})
