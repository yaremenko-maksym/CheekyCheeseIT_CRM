import { HttpStatus, Inject, Injectable } from '@nestjs/common'
import {
  partnerAccountSchema,
  partnerAccountsListSchema,
  type PartnerAccountDto,
  type PartnerAccountsListDto,
  type SessionUser,
} from '@crm/shared'
import { and, asc, eq, isNull } from 'drizzle-orm'

import { apiError } from '../common/api-error'
import { DatabaseService } from '../database/database.service'
import { users } from '../database/schema'
import { computeInHand, type HoldingRates } from './holding'
import { NbuCurrencyService } from './nbu-currency.service'
import {
  buildPartnerAccount,
  partnerAccountDeps,
  PARTNER_ACCOUNT_TARGET_COLUMNS,
  readPartnerAccount,
} from './partner-account'
import { readUncountedProfitRows } from './profit-layer-sql'

/**
 * Manager-role plan PR 9a (AC 3): partner accounts. RBAC lives here, not only in `@Roles`
 * (RolesGuard is a no-op without it): ADMIN reads every account, a MANAGER only his own, every
 * other role is refused. Read-only: nothing is stored.
 */
@Injectable()
export class PartnerAccountsService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(NbuCurrencyService) private readonly nbu: NbuCurrencyService,
  ) {}

  private async rates(): Promise<HoldingRates> {
    return { nbu: this.nbu, live: await this.nbu.getRates() }
  }

  /** ADMIN: every MANAGER's account (archived included: a balance outlives the archive), plus
   * each owner's HOLDING after the cutoff, and the profit rows no figure counts. The owner has no account (design §4.6). */
  async list(viewer: SessionUser): Promise<PartnerAccountsListDto> {
    if (viewer.role !== 'ADMIN') {
      throw apiError('FORBIDDEN_INSUFFICIENT_ROLE', HttpStatus.FORBIDDEN)
    }
    const rates = await this.rates()
    const db = this.db.db
    const managers = await db
      .select(PARTNER_ACCOUNT_TARGET_COLUMNS)
      .from(users)
      .where(eq(users.role, 'MANAGER'))
      .orderBy(asc(users.displayName), asc(users.id))
    const deps = partnerAccountDeps(db, rates)
    const accounts: PartnerAccountDto[] = []
    for (const m of managers) {
      accounts.push(await buildPartnerAccount(m, deps, { includeLateRows: true }))
    }
    const ownerRows = await db
      .select({ id: users.id, displayName: users.displayName })
      .from(users)
      .where(and(eq(users.role, 'ADMIN'), isNull(users.adminUntil)))
      .orderBy(asc(users.displayName), asc(users.id))
    const owners = []
    for (const o of ownerRows) {
      const holding = await computeInHand(db, o.id, rates)
      owners.push({
        userId: o.id,
        displayName: o.displayName,
        holdingAfterCutoff: holding.usd,
        stale: holding.stale,
      })
    }
    const uncountedRows = await readUncountedProfitRows(db)
    return partnerAccountsListSchema.parse({ accounts, owners, uncountedRows })
  }

  /** ADMIN: any account, with the late legacy rows. MANAGER: his own only — a foreign id is
   * refused before the target is looked up, so the answer never tells whether it exists. */
  async getOne(viewer: SessionUser, userId: string): Promise<PartnerAccountDto> {
    const isAdmin = viewer.role === 'ADMIN'
    if (!isAdmin && !(viewer.role === 'MANAGER' && viewer.id === userId)) {
      throw apiError('FORBIDDEN_INSUFFICIENT_ROLE', HttpStatus.FORBIDDEN)
    }
    const account = await readPartnerAccount(this.db.db, await this.rates(), userId, {
      includeLateRows: isAdmin,
    })
    return partnerAccountSchema.parse(account)
  }
}
