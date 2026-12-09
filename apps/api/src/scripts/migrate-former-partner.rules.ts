/**
 * Former-partner migration — the decisions, free of I/O (manager-role plan PR 10, spec §6.3-6.7).
 * The runner (`migrate-former-partner.runner.ts`) reads the rows and applies what these return.
 */
import { MONEY_SCALE, roundShareAmount } from '@crm/shared'
import { resolveDropShare } from '../finance/drop-share-resolver'
import {
  NO_DROP_CUT,
  NO_SENIOR_CUT,
  isManagerOwnedProject,
  owesSeniorCut,
  type DropCutSnapshot,
  type SeniorCutSnapshot,
} from '../finance/income-share-snapshot.util'
import type { ManagerShareSnapshot } from '../finance/manager-share-snapshot.util'
import { resolveLegacyOwner, type PartnerCandidate } from '../finance/partner-account'

/** Spec §6.2: the former partner's last day as ADMIN. */
export const ADMIN_UNTIL = '2026-11-30'

export interface MigrationTarget extends PartnerCandidate {
  archivedAt: Date | null
}

export type PreflightRefusal =
  | 'TARGET_NOT_FOUND'
  | 'TARGET_ARCHIVED'
  | 'TARGET_NOT_ADMIN'
  | 'LEGACY_OWNER_AMBIGUOUS'
  | 'PROJECT_NOT_FOUND'
  | 'PROJECT_HAS_OTHER_MANAGER'

export type PreflightResult =
  { ok: true; alreadyMigrated: boolean } | { ok: false; refusal: PreflightRefusal }

/**
 * The migration runs on a current ADMIN (or is an idempotent re-run on the already migrated user),
 * leaves exactly one other legacy partner (the rule behind `PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS`)
 * and takes four existing projects no other manager holds.
 */
export function preflight(
  target: MigrationTarget | undefined,
  partners: readonly PartnerCandidate[],
  projects: readonly { id: string; managerId: string | null }[],
  projectIds: readonly string[],
): PreflightResult {
  if (!target) return { ok: false, refusal: 'TARGET_NOT_FOUND' }
  if (target.archivedAt !== null) return { ok: false, refusal: 'TARGET_ARCHIVED' }
  const alreadyMigrated = target.role === 'MANAGER' && target.adminUntil === ADMIN_UNTIL
  const isAdmin = target.role === 'ADMIN' && target.adminUntil === null
  if (!alreadyMigrated && !isAdmin) return { ok: false, refusal: 'TARGET_NOT_ADMIN' }

  // The target is excluded by id, so its own before/after state does not matter here.
  if (resolveLegacyOwner(partners, target.id) === null) {
    return { ok: false, refusal: 'LEGACY_OWNER_AMBIGUOUS' }
  }
  if (projects.length !== projectIds.length) return { ok: false, refusal: 'PROJECT_NOT_FOUND' }
  if (projects.some((p) => p.managerId !== null && p.managerId !== target.id)) {
    return { ok: false, refusal: 'PROJECT_HAS_OTHER_MANAGER' }
  }
  return { ok: true, alreadyMigrated }
}

/** The income types whose writers snapshot senior% / drop% (PR 5b) and the manager share (PR 5a). */
export const SNAPSHOT_INCOME_TYPES = ['SENIOR_INCOME', 'DROP_INCOME', 'ADMIN_INCOME'] as const
export type SnapshotIncomeType = (typeof SNAPSHOT_INCOME_TYPES)[number]

export interface CutProject {
  seniorId: string | null
  managerId: string | null
  dropId: string | null
  seniorSharePercentOverride: number | null
  dropSharePercentOverride: number | null
}

export interface CutPerson {
  id: string
  role: string
  seniorSharePercent: number | null
  dropSharePercent: number | null
}

export interface CutLoaders {
  /** The user row; undefined for a null id or a missing row. */
  person(id: string | null): Promise<CutPerson | undefined>
  /** `resolveSeniorShareSnapshot`: project override, then the senior's one active team, then the user default. */
  seniorShare(project: CutProject, senior: CutPerson): Promise<SeniorCutSnapshot>
}

export type CutRefusal =
  'NO_PROJECT' | 'RECEIVER_MISSING' | 'SENIOR_MISSING' | 'DROP_MISSING' | 'NO_PERCENT'

export type CutResult =
  | { ok: true; senior: SeniorCutSnapshot; drop: DropCutSnapshot }
  | { ok: false; refusal: CutRefusal }

type Step<T> = { ok: true; value: T } | { ok: false; refusal: CutRefusal }

async function seniorCut(
  type: SnapshotIncomeType,
  receiver: CutPerson | undefined,
  project: CutProject,
  loaders: CutLoaders,
): Promise<Step<SeniorCutSnapshot>> {
  if (type === 'SENIOR_INCOME') {
    // The writer: the receiving senior keeps the resolved share, 0 on a manager-owned project.
    if (isManagerOwnedProject(project)) return { ok: true, value: NO_SENIOR_CUT }
    if (!receiver) return { ok: false, refusal: 'RECEIVER_MISSING' }
    return { ok: true, value: await loaders.seniorShare(project, receiver) }
  }
  if (project.seniorId === null) return { ok: true, value: NO_SENIOR_CUT }
  const senior = await loaders.person(project.seniorId)
  if (!senior) return { ok: false, refusal: 'SENIOR_MISSING' }
  if (!owesSeniorCut(project, senior)) return { ok: true, value: NO_SENIOR_CUT }
  return { ok: true, value: await loaders.seniorShare(project, senior) }
}

async function dropCut(
  type: SnapshotIncomeType,
  receiver: CutPerson | undefined,
  project: CutProject,
  loaders: CutLoaders,
): Promise<Step<DropCutSnapshot>> {
  if (type === 'DROP_INCOME') {
    if (!receiver) return { ok: false, refusal: 'RECEIVER_MISSING' }
    return { ok: true, value: resolveDropShare(project, receiver) }
  }
  if (project.dropId === null) return { ok: true, value: NO_DROP_CUT }
  const drop = await loaders.person(project.dropId)
  if (!drop) return { ok: false, refusal: 'DROP_MISSING' }
  return { ok: true, value: resolveDropShare(project, drop) }
}

/**
 * Spec §6.5: the senior% and drop% a new write of this income would snapshot, by the same resolvers
 * and path rules as its writer, read against the project state the migration has just set. A row
 * the rules cannot settle is refused: an unknown cut is never read as 0.
 */
export async function resolveIncomeCuts(
  type: SnapshotIncomeType,
  receiverId: string | null,
  project: CutProject | null,
  loaders: CutLoaders,
): Promise<CutResult> {
  if (!project) return { ok: false, refusal: 'NO_PROJECT' }
  const receiver = await loaders.person(receiverId)
  const senior = await seniorCut(type, receiver, project, loaders)
  if (!senior.ok) return senior
  const drop = await dropCut(type, receiver, project, loaders)
  if (!drop.ok) return drop
  if (!Number.isFinite(senior.value.value) || !Number.isFinite(drop.value.value)) {
    return { ok: false, refusal: 'NO_PERCENT' }
  }
  return { ok: true, senior: senior.value, drop: drop.value }
}

export interface IouRow {
  kind: 'SENIOR' | 'DROP'
  amount: string
  /** The IOU's own percent snapshot; null once a settled senior IOU became income. */
  percent: number | null
}

const minor = (amount: number): number => Math.round(amount * MONEY_SCALE)

/**
 * Spec §6.5: where per-income IOUs exist, their parts (a retained part and an open remainder,
 * settled or not) must sum to `roundShareAmount(gross, cut%)`, as `bookCompanyObligations` books
 * them, and carry the same percent. Returns the first kind that disagrees, or null.
 */
export function iouDisagreement(
  incomeAmount: string,
  cuts: { senior: number; drop: number },
  ious: readonly IouRow[],
): 'SENIOR' | 'DROP' | null {
  for (const kind of ['SENIOR', 'DROP'] as const) {
    const rows = ious.filter((row) => row.kind === kind)
    if (rows.length === 0) continue
    const percent = kind === 'SENIOR' ? cuts.senior : cuts.drop
    const booked = rows.reduce((sum, row) => sum + minor(Number(row.amount)), 0)
    const expected = minor(roundShareAmount(Number(incomeAmount), percent))
    if (booked !== expected || rows.some((r) => r.percent !== null && r.percent !== percent)) {
      return kind
    }
  }
  return null
}

/**
 * What to do with a row's resolved manager snapshot (`resnapshotManagerShare`, null when its writer
 * snapshots none): nothing without a manager. A manager whose share did not resolve is written as
 * the live resolver passes it through (NULL percent, never 0) and flagged, so the run lists it.
 */
export function managerSnapshotAction(
  patch: ManagerShareSnapshot | null,
): 'SKIP' | 'APPLY_UNKNOWN_CUT' | 'APPLY' {
  if (patch === null || patch.managerId === null) return 'SKIP'
  return patch.managerSharePercent === null ? 'APPLY_UNKNOWN_CUT' : 'APPLY'
}
