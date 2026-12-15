import { HttpStatus, Inject, Injectable } from '@nestjs/common'
import { cashPartiesResponseSchema, type CashPartiesResponse, type SessionUser } from '@crm/shared'
import { and, asc, eq, isNull } from 'drizzle-orm'

import { apiError } from '../common/api-error'
import { DatabaseService } from '../database/database.service'
import { users } from '../database/schema'

/**
 * Manager finance parity (D-API): the active ADMINs a cash writer may name as the paying or
 * receiving party. RBAC is re-checked here (RolesGuard is a no-op on a route without `@Roles`).
 */
@Injectable()
export class CashPartiesService {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  async list(viewer: SessionUser): Promise<CashPartiesResponse> {
    if (viewer.role !== 'ADMIN' && viewer.role !== 'MANAGER') {
      throw apiError('FORBIDDEN_INSUFFICIENT_ROLE', HttpStatus.FORBIDDEN)
    }
    const rows = await this.db.db
      .select({ id: users.id, displayName: users.displayName })
      .from(users)
      .where(and(eq(users.role, 'ADMIN'), isNull(users.archivedAt), isNull(users.adminUntil)))
      .orderBy(asc(users.displayName), asc(users.id))
    return cashPartiesResponseSchema.parse(rows)
  }
}
