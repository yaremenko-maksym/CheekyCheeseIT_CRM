import { HttpStatus, Injectable } from '@nestjs/common'
import { and, eq } from 'drizzle-orm'
import {
  COMPANY_DETAIL_KEYS,
  type CompanyDetailKey,
  type CompanyDetails,
  type CompanyDetailsResponse,
  type JwtPayload,
  type UpdateCompanyDetailsDto,
} from '@crm/shared'
import { apiError } from '../common/api-error'
import { DatabaseService } from '../database/database.service'
import { companyDetails } from '../database/schema'
import { AuditLogService, REDACTED_TOKEN } from '../users/audit-log.service'
import { readCompanyDetails, type StoredCompanyDetails } from './company-details.store'

const ROW_ID = 1

export function changedCompanyDetailKeys(
  before: CompanyDetails,
  after: CompanyDetails,
): CompanyDetailKey[] {
  return COMPANY_DETAIL_KEYS.filter((key) => before[key] !== after[key])
}

function toResponse({ details, version, updatedAt }: StoredCompanyDetails): CompanyDetailsResponse {
  return { ...details, version, updatedAt }
}

/** The only writer of `company_details`. The values never go to a log or to the audit row. */
@Injectable()
export class CompanyDetailsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditLogService,
  ) {}

  async get(): Promise<CompanyDetailsResponse> {
    return toResponse(await readCompanyDetails(this.db.db))
  }

  async update(dto: UpdateCompanyDetailsDto, actor: JwtPayload): Promise<CompanyDetailsResponse> {
    const { expectedVersion, ...next } = dto
    // Under impersonation the save belongs to the real operator, not to the impersonated user.
    const actorId = actor.impersonatorId ?? actor.id

    return this.db.db.transaction(async (tx) => {
      await tx
        .select({ id: companyDetails.id })
        .from(companyDetails)
        .where(eq(companyDetails.id, ROW_ID))
        .for('update')
      // Read after the lock is held, so this is the latest committed row.
      const current = await readCompanyDetails(tx)
      if (current.version !== expectedVersion) throw staleError()

      const changedKeys = changedCompanyDetailKeys(current.details, next)
      if (changedKeys.length === 0) return toResponse(current)

      const saved = { details: next, version: current.version + 1, updatedAt: new Date() }
      const row = {
        ...next,
        version: saved.version,
        updatedAt: saved.updatedAt,
        updatedBy: actorId,
      }
      // A missing row cannot be locked, so both writes also refuse a save that committed meanwhile.
      const written =
        current.version === 0
          ? await tx
              .insert(companyDetails)
              .values({ id: ROW_ID, ...row })
              .onConflictDoNothing()
              .returning({ id: companyDetails.id })
          : await tx
              .update(companyDetails)
              .set(row)
              .where(
                and(eq(companyDetails.id, ROW_ID), eq(companyDetails.version, current.version)),
              )
              .returning({ id: companyDetails.id })
      if (written.length === 0) throw staleError()

      await this.audit.record(
        {
          actorId,
          targetId: actorId,
          action: 'company_details_update',
          changes: Object.fromEntries(
            changedKeys.map((key) => [key, { before: REDACTED_TOKEN, after: REDACTED_TOKEN }]),
          ),
        },
        tx,
      )
      return toResponse(saved)
    })
  }
}

function staleError() {
  return apiError('COMPANY_DETAILS_STALE', HttpStatus.CONFLICT)
}
