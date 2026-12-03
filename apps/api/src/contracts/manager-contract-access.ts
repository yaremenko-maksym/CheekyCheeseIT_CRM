import { HttpStatus } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import { getManagerScope, isExclusivelyMine } from '../common/manager-scope'
import type { DatabaseService } from '../database/database.service'
import { users } from '../database/schema'
import { assertManagerMayWriteUser } from '../users/manager-user-writes'
import { MANAGER_READABLE_TARGET_ROLES } from '../users/users-access.service'
import type { ContractRenderUserContext } from './contract-rendering'

/**
 * Manager-role plan PR 3b, part 3 (plan AC 1, AC 4): who may read or write a user's employee contract.
 *
 * - Read: an ADMIN, the user himself, or a MANAGER when the user is in his read scope
 *   (`getManagerScope`) and has a role he may read (SENIOR | JUNIOR | HR | DROP), the same rule as
 *   his profile view (`UsersAccessService`).
 * - Write: an ADMIN, or a MANAGER when the user is exclusively his (`isExclusivelyMine`: never an
 *   ADMIN, a MANAGER or himself). That limits his contract writes to the roles he may create (AC 4).
 */

/** A MANAGER reads `userId`: in his read scope and of a role he may read. */
export async function managerReadsUser(
  db: DatabaseService,
  managerId: string,
  userId: string,
): Promise<boolean> {
  const { readableUserIds } = await getManagerScope(db, managerId)
  if (!readableUserIds.has(userId)) return false
  const [row] = await db.db
    .select({ role: users.role })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)
  return row !== undefined && MANAGER_READABLE_TARGET_ROLES.has(row.role)
}

/** 403 `CONTRACT_VIEW_SELF_ONLY` unless `viewer` may read the contract of `userId`. */
export async function assertMayReadUserContract(
  db: DatabaseService,
  viewer: Pick<SessionUser, 'id' | 'role'>,
  userId: string,
): Promise<void> {
  if (viewer.role === 'ADMIN' || viewer.id === userId) return
  if (viewer.role === 'MANAGER' && (await managerReadsUser(db, viewer.id, userId))) return
  throw apiError('CONTRACT_VIEW_SELF_ONLY', HttpStatus.FORBIDDEN)
}

/**
 * The service-body gate of every contract write (design §5 "Two gates"; the controller's `@Roles`
 * is the other). An ADMIN passes; a MANAGER needs an exclusively-his user
 * (403 `MANAGER_USER_NOT_EXCLUSIVE`); anyone else is refused 403.
 */
export async function assertMayWriteUserContract(
  db: DatabaseService,
  viewer: Pick<SessionUser, 'id' | 'role'>,
  userId: string,
): Promise<void> {
  if (viewer.role === 'ADMIN') return
  if (viewer.role === 'MANAGER') return assertManagerMayWriteUser(db, viewer.id, userId)
  throw apiError('FORBIDDEN_INSUFFICIENT_ROLE', HttpStatus.FORBIDDEN)
}

/** The render fields a MANAGER sees through a contract: what his profile view of the user shows. */
type ManagerShownField =
  | 'displayName'
  | 'legalFullName'
  | 'email'
  | 'role'
  | 'phone'
  | 'registrationAddress'
  | 'seniorSharePercent'
  | 'dropSharePercent'
  | 'salaryCurrency'

/**
 * The user a contract renders for `viewer`. A MANAGER reading someone else's contract gets the payout requisites and the salary
 * withheld (ADMIN only, as on his profile view); they render as "not specified". An allow-list: a
 * new render field does not compile until it is added to `ManagerShownField` or withheld here.
 * Shares stay: design §5 lets him change a senior / drop share in scope.
 */
export function contractUserFor<T extends ContractRenderUserContext & { id: string }>(
  user: T,
  viewer: Pick<SessionUser, 'id' | 'role'>,
): T {
  if (viewer.role !== 'MANAGER' || viewer.id === user.id) return user
  const withheld: Omit<ContractRenderUserContext, ManagerShownField> = {
    walletUsdtErc20: null,
    walletUsdtLabel: null,
    bankUahRecipient: null,
    bankUahIban: null,
    bankUahRnokpp: null,
    bankUahBankName: null,
    paymentMethod: null,
    monthlySalary: null,
  }
  return { ...user, ...withheld }
}

/**
 * A signed contract is a stored snapshot: its text and `variablesFilled` carry the requisites the
 * live render withholds, so a MANAGER is refused another user's (403 `CONTRACT_VIEW_SELF_ONLY`) until the owner
 * decides otherwise (PR body, decision brief).
 */
export function assertNotManagerOnSignedSnapshot(
  viewer: Pick<SessionUser, 'id' | 'role'>,
  userId: string,
): void {
  if (viewer.role === 'MANAGER' && viewer.id !== userId) {
    throw apiError('CONTRACT_VIEW_SELF_ONLY', HttpStatus.FORBIDDEN)
  }
}

/** A MANAGER who may write `userId`'s contract (the lazy-create path of `GET :id/contract`). */
export async function managerWritesUser(
  db: DatabaseService,
  viewer: Pick<SessionUser, 'id' | 'role'>,
  userId: string,
): Promise<boolean> {
  return viewer.role === 'MANAGER' && isExclusivelyMine(db, viewer.id, userId)
}
