import { ForbiddenException, HttpStatus, Injectable } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import { lockUserRowFirst } from '../common/lock-order'
import {
  assertSeniorShareSettable,
  isManagersLiveProject,
} from '../projects/project-access.service'
import { lockProjectDecision } from '../projects/project-update-data.util'
import { DatabaseService } from '../database/database.service'
import { withDeadlockRetry } from '../database/pg-errors'
import { projectFinanceSettings, projects } from '../database/schema'

/**
 * Project finance settings (senior-share / junior-salary overrides): role-gated
 * read and upsert. Moved verbatim out of TransactionsService; depends on the db
 * only (the upsert's read-back is this class's own getProjectFinanceSettings).
 * TransactionsService keeps controller-facing delegates.
 */
@Injectable()
export class ProjectFinanceSettingsService {
  constructor(private db: DatabaseService) {}

  async getProjectFinanceSettings(projectId: string, currentUser: SessionUser) {
    // Manager-role design §5 "Finance views: his rows": a MANAGER reads the settings of his live
    // project. The upsert stays ADMIN only (owner question: it writes the senior share directly).
    if (currentUser.role === 'MANAGER') {
      const [row] = await this.db.db
        .select({ managerId: projects.managerId, archivedAt: projects.archivedAt })
        .from(projects)
        .where(eq(projects.id, projectId))
        .limit(1)
      if (!row || !isManagersLiveProject(row, currentUser)) throw new ForbiddenException()
    } else if (currentUser.role !== 'ADMIN') {
      throw new ForbiddenException()
    }

    // ADMIN passes on any project status, mirroring assertAccess's own ADMIN
    // exemption — an admin configures finance settings before confirmation.
    const settings = await this.db.db.query.projectFinanceSettings.findFirst({
      where: eq(projectFinanceSettings.projectId, projectId),
    })
    return settings ?? null
  }

  async upsertProjectFinanceSettings(
    projectId: string,
    data: {
      seniorSharePercentOverride?: number | null | undefined
      juniorSalaryOverride?: number | null | undefined
      expectedUpdatedAt?: string | null | undefined
    },
    currentUser: SessionUser,
  ) {
    if (currentUser.role !== 'ADMIN') {
      throw new ForbiddenException()
    }

    // BIZ-22: upsertProjectFinanceSettings must be the SINGLE SOURCE OF TRUTH
    // for the senior-share override. Before this fix it only wrote to
    // project_finance_settings, but createSeniorIncome reads
    // projects.senior_share_percent_override (via the hierarchy resolver).
    // Resolution: wrap both writes in one transaction — project_finance_settings
    // and projects.senior_share_percent_override are always in sync after this call.
    //
    // Design choice: mirror the write into projects (same strategy as
    // ProjectsService.syncFinanceSettingsOverride) rather than changing the
    // resolver read-path — keeps the hierarchy resolver pure and avoids a JOIN.
    //
    // The project row is locked before the settings row, as `approveSeniorShareChange` does. Everything
    // is decided on the locked row and again on every attempt.
    await withDeadlockRetry(() =>
      this.db.db.transaction(async (tx) => {
        await lockUserRowFirst(tx, currentUser.id) // `updated_by`
        const project = await lockProjectDecision(tx, projectId)
        if (!project) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
        const existing = await tx.query.projectFinanceSettings.findFirst({
          where: eq(projectFinanceSettings.projectId, projectId),
        })
        // Whole milliseconds: the column keeps microseconds, the answer the form read does not.
        if (
          data.expectedUpdatedAt !== undefined &&
          (existing?.updatedAt.getTime() ?? null) !==
            (data.expectedUpdatedAt === null ? null : Date.parse(data.expectedUpdatedAt))
        ) {
          throw apiError('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', HttpStatus.CONFLICT)
        }
        // SO-1: a field left out changes nothing, null puts the default back, a value is written.
        // A left-out share takes the projects row's value (what the senior income reads), so the
        // two rows never split, and a row split by an older call is repaired.
        const share =
          data.seniorSharePercentOverride === undefined
            ? project.seniorSharePercentOverride
            : data.seniorSharePercentOverride
        // Owner decision 2026-12-03: no senior share on a manager-owned project. A form that re-sends
        // the stored value or leaves it out (saving the junior salary) still passes.
        if (share !== project.seniorSharePercentOverride) {
          assertSeniorShareSettable(project, currentUser)
        }

        const fsValues = {
          seniorSharePercentOverride: share,
          ...(data.juniorSalaryOverride !== undefined && {
            juniorSalaryOverride:
              data.juniorSalaryOverride === null ? null : String(data.juniorSalaryOverride),
          }),
          updatedBy: currentUser.id,
          updatedAt: new Date(),
        }

        if (existing) {
          await tx
            .update(projectFinanceSettings)
            .set(fsValues)
            .where(eq(projectFinanceSettings.projectId, projectId))
        } else {
          await tx.insert(projectFinanceSettings).values({ projectId, ...fsValues })
        }

        // Mirror seniorSharePercentOverride into projects so the resolver
        // (which reads projects.senior_share_percent_override) picks it up.
        // juniorSalaryOverride lives ONLY in project_finance_settings (used by
        // salary cron) and does NOT exist on the projects table — no mirror needed.
        if (data.seniorSharePercentOverride !== undefined) {
          await tx
            .update(projects)
            .set({ seniorSharePercentOverride: data.seniorSharePercentOverride ?? null })
            .where(eq(projects.id, projectId))
        }
      }),
    )

    return this.getProjectFinanceSettings(projectId, currentUser)
  }
}
