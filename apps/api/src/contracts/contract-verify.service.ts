import { HttpStatus, Injectable } from '@nestjs/common'
import { and, eq, isNull } from 'drizzle-orm'
import { contractVerifyResponseSchema, type ContractVerifyResponse } from '@crm/shared'
import { apiError } from '../common/api-error'
import { DatabaseService } from '../database/database.service'
import { employeeContracts, signedContracts, users } from '../database/schema'

/** Public (unauthenticated) check of a signed contract. */
@Injectable()
export class ContractVerifyService {
  constructor(private readonly db: DatabaseService) {}

  /**
   * A `signed_contracts` row is an audit record: it stays after the contract is reverted, replaced
   * or cancelled. Only the row that a SIGNED employee contract of a current employee points to is
   * in force; every other id gets the same 404 as an unknown one.
   */
  async verifyContract(id: string): Promise<ContractVerifyResponse> {
    const [row] = await this.db.db
      .select({
        contractNumber: signedContracts.contractNumber,
        signedAt: signedContracts.signedAt,
      })
      .from(signedContracts)
      .innerJoin(employeeContracts, eq(employeeContracts.signedContractId, signedContracts.id))
      .innerJoin(users, eq(users.id, signedContracts.userId))
      .where(
        and(
          eq(signedContracts.id, id),
          eq(employeeContracts.status, 'SIGNED'),
          isNull(users.archivedAt),
        ),
      )
      .limit(1)

    if (!row) throw apiError('SIGNED_CONTRACT_NOT_FOUND', HttpStatus.NOT_FOUND)

    return contractVerifyResponseSchema.parse({
      signed: true,
      contractNumber: row.contractNumber,
      // The UTC day: the PDF prints the signature in UTC, and the reader compares the two.
      signedOn: row.signedAt.toISOString().slice(0, 10),
    })
  }
}
