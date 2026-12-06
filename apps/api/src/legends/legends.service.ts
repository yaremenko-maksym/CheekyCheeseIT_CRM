import { HttpException, HttpStatus, Injectable } from '@nestjs/common'
import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import type {
  AddLegendEntryDto,
  Legend,
  LegendEntry,
  ProjectStatus,
  SessionUser,
  UpsertLegendDto,
} from '@crm/shared'
import { legendSchema } from '@crm/shared'
import { apiError } from '../common/api-error'
import { HrAccessService } from '../common/hr-access.service'
import { getManagerScope } from '../common/manager-scope'
import { DatabaseService } from '../database/database.service'
import { isManagersLiveProject } from '../projects/project-access.service'
import { MANAGER_READABLE_TARGET_ROLES } from '../users/users-access.service'
import { legendEntries, legends, projectMembers, projects, users } from '../database/schema'

type ProjectRow = {
  id: string
  seniorId: string
  dropId: string | null
  status: ProjectStatus
  managerId: string | null
  archivedAt: Date | null
}

/** Defaults prefilled from the real subject (drop ?? senior) for ADMIN/HR/MANAGER viewers. */
interface LegendDefaults {
  fullName: string | null
  address: string | null
}

@Injectable()
export class LegendsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly hrAccess: HrAccessService,
  ) {}

  /**
   * RBAC check: can `viewer` access the legend for `project`?
   *
   * Contract (execution order matters — see task-admin-as-senior reorder):
   *   ADMIN                         → true  ← FIRST (before subject-exclusion)
   *                                           When seniorId = ADMIN_ID, subject-exclusion
   *                                           would wrongly deny the admin access to the
   *                                           legend of their own project. Checking ADMIN
   *                                           first prevents that. ADMIN always has full
   *                                           legend access regardless of being the subject.
   *   viewer.id === project.seniorId → false (subject excluded — applies to SENIOR/DROP
   *                                           only; ADMIN is already returned true above)
   *   viewer.id === project.dropId   → false (subject excluded)
   *   HR sharing active team with project.seniorId → true
   *   HR with no shared team         → false
   *   JUNIOR active project_member of this project → true
   *   JUNIOR not a member            → false
   *   MANAGER on his live project (`managerId = me`, not archived) → true (manager-role plan PR 3b)
   *   any other SENIOR/DROP          → false
   *   any other role                 → false
   *
   * view-access == edit-access.
   */
  async canAccess(viewer: SessionUser, project: ProjectRow): Promise<boolean> {
    // task-admin-as-senior: ADMIN check runs FIRST — before subject-exclusion.
    // When seniorId = ADMIN_ID, subject-exclusion would otherwise wrongly deny
    // the admin access to the legend of their own project. ADMIN always has
    // full legend access regardless of whether they are the project's subject.
    if (viewer.role === 'ADMIN') return true

    // Subject explicitly excluded (SENIOR/DROP who is the project persona
    // must not see/edit their own legend — they ARE the subject).
    if (viewer.id === project.seniorId) return false
    if (project.dropId && viewer.id === project.dropId) return false

    // HR can access if the project's senior or drop shares an active team with them.
    if (viewer.role === 'HR') return this.hrAccess.hrCoversProject(viewer.id, project)

    if (viewer.role === 'JUNIOR') return this.juniorCanAccess(viewer.id, project.id)

    // Manager-role plan PR 3b (design §5): his live project only, as for credentials.
    return isManagersLiveProject(project, viewer)
  }

  /**
   * JUNIOR can access if they are an active project_member of this exact project.
   */
  private async juniorCanAccess(juniorId: string, projectId: string): Promise<boolean> {
    const membership = await this.db.db
      .select({ id: projectMembers.id })
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.userId, juniorId),
          eq(projectMembers.projectId, projectId),
          isNull(projectMembers.leftAt),
        ),
      )
      .limit(1)

    return membership.length > 0
  }

  /**
   * Load project row — throws NotFoundException if not found.
   *
   * SR-M-1 (security-review round 3, task-project-draft-status): also
   * throws NotFoundException (never ForbiddenException — same
   * existence-oracle shape `ProjectsService.assertAccess` uses for a
   * non-invited viewer of a DRAFT/REJECTED project) when the viewer is not
   * ADMIN and the project is not yet confirmed. Before this fix, a JUNIOR
   * seated on a DRAFT project (`ProjectsService.addMember` does not gate on
   * status) saw its legend/credentials even though the project's own card
   * already 404s that same JUNIOR — two different answers to "does this
   * project exist for you". Threading `viewer` through every `loadProject`
   * call site (all 3 immediately call `canAccess(viewer, project)` right
   * after this returns anyway) keeps the gate in the ONE place that already
   * knows both facts, instead of repeating it at each of the 3 callers.
   */
  private async loadProject(projectId: string, viewer: SessionUser): Promise<ProjectRow> {
    const rows = await this.db.db
      .select({
        id: projects.id,
        seniorId: projects.seniorId,
        dropId: projects.dropId,
        status: projects.status,
        managerId: projects.managerId,
        archivedAt: projects.archivedAt,
      })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1)

    const project = rows[0]
    if (!project) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
    // Owner Q2: a MANAGER's own DRAFT / REJECTED project is in his scope, as on the project page.
    if (
      viewer.role !== 'ADMIN' &&
      project.status !== 'ACTIVE' &&
      !isManagersLiveProject(project, viewer)
    ) {
      throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
    }
    return project
  }

  /**
   * Load legend row for the project (no entries).
   * Returns null if no legend exists yet — caller decides whether to throw or return null.
   */
  private async loadLegendRow(projectId: string) {
    const rows = await this.db.db
      .select()
      .from(legends)
      .where(eq(legends.projectId, projectId))
      .limit(1)

    return rows[0] ?? null
  }

  /**
   * Load legend entries for a legend, ordered by eventDate (fallback createdAt) ASC.
   * Includes eventDate field added in migration 0010.
   */
  private async loadEntries(legendId: string): Promise<LegendEntry[]> {
    const rows = await this.db.db
      .select({
        id: legendEntries.id,
        legendId: legendEntries.legendId,
        authorId: legendEntries.authorId,
        authorName: users.displayName,
        text: legendEntries.text,
        eventDate: legendEntries.eventDate,
        createdAt: legendEntries.createdAt,
      })
      .from(legendEntries)
      .leftJoin(users, eq(legendEntries.authorId, users.id))
      .where(eq(legendEntries.legendId, legendId))
      // Sort by event_date when present, falling back to created_at date.
      // Both compared as text (YYYY-MM-DD format) for consistent ordering.
      .orderBy(
        asc(
          sql`COALESCE(${legendEntries.eventDate}, to_char(${legendEntries.createdAt}, 'YYYY-MM-DD'))`,
        ),
        asc(legendEntries.createdAt),
      )

    return rows.map((r) => ({
      id: r.id,
      legendId: r.legendId,
      authorId: r.authorId,
      // i18n server-text PR4 (S4): null, not a Russian placeholder — the client
      // renders the localized «Unknown» fallback.
      authorName: r.authorName,
      text: r.text,
      eventDate: r.eventDate ?? null,
      createdAt: r.createdAt.toISOString(),
    }))
  }

  /**
   * Load prefill defaults from the real subject (drop ?? senior).
   * Returns legalFullName + registrationAddress.
   * Only called for ADMIN/HR/MANAGER viewers — NEVER for JUNIOR (AC8 / bug class #157/#158).
   * A MANAGER gets them only for a subject whose role he may read (the profile's `legalName`/`fopPii`)
   * and who is in his read scope (`getManagerScope`; review S8-1, restrictive: today the subject of a
   * project he may open is always in scope, so this only holds if the two rules ever drift apart).
   */
  private async loadDefaults(project: ProjectRow, viewer: SessionUser): Promise<LegendDefaults> {
    // Subject is drop if set, else senior
    const subjectId = project.dropId ?? project.seniorId
    const row = await this.db.db
      .select({
        legalFullName: users.legalFullName,
        registrationAddress: users.registrationAddress,
        role: users.role,
      })
      .from(users)
      .where(eq(users.id, subjectId))
      .limit(1)

    const subject = row[0]
    if (!subject) return { fullName: null, address: null }
    if (
      viewer.role === 'MANAGER' &&
      (!MANAGER_READABLE_TARGET_ROLES.has(subject.role) ||
        !(await getManagerScope(this.db, viewer.id)).readableUserIds.has(subjectId))
    ) {
      return { fullName: null, address: null }
    }

    return {
      fullName: subject.legalFullName ?? null,
      address: subject.registrationAddress ?? null,
    }
  }

  /**
   * Assemble a full Legend DTO from a DB row + entries + optional defaults.
   */
  private buildLegend(
    row: NonNullable<Awaited<ReturnType<typeof this.loadLegendRow>>>,
    entries: LegendEntry[],
    defaults?: LegendDefaults | null,
  ): Legend {
    return legendSchema.parse({
      id: row.id,
      projectId: row.projectId,
      fullName: row.fullName,
      dateOfBirth: row.dateOfBirth ?? null,
      address: row.address ?? null,
      presentedRole: row.presentedRole ?? null,
      presentedStack: row.presentedStack ?? null,
      backstory: row.backstory ?? null,
      hobbies: row.hobbies ?? null,
      notes: row.notes ?? null,
      entries,
      defaults: defaults ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })
  }

  /**
   * Returns true if viewer is ADMIN, HR or MANAGER (can receive defaults; `canAccess` already passed).
   * JUNIOR must never receive real identity data (AC8 — bug class #157/#158).
   */
  private canReceiveDefaults(viewer: SessionUser): boolean {
    return viewer.role === 'ADMIN' || viewer.role === 'HR' || viewer.role === 'MANAGER'
  }

  /**
   * The refusal when `canAccess` says no. A MANAGER gets the same 404 `PROJECT_NOT_FOUND` as for a
   * missing project, so he cannot probe which projects exist outside his scope (review S8-6, the
   * rule of PR #1579 / #1580). Every other role keeps its 403.
   */
  private refusal(
    viewer: SessionUser,
    code: 'LEGEND_ACCESS_DENIED' | 'LEGEND_EDIT_ACCESS_DENIED',
  ): HttpException {
    if (viewer.role === 'MANAGER') return apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
    return apiError(code, HttpStatus.FORBIDDEN)
  }

  /**
   * GET legend for a given projectId.
   * - 404 if project not found (and for a MANAGER, if it is outside his scope)
   * - 403 if viewer lacks permission
   * - null if no legend exists yet (accessible project, no legend created yet)
   * - defaults: non-null only for ADMIN/HR/MANAGER (AC8)
   */
  async getLegend(viewer: SessionUser, projectId: string): Promise<Legend | null> {
    const project = await this.loadProject(projectId, viewer)

    const allowed = await this.canAccess(viewer, project)
    if (!allowed) throw this.refusal(viewer, 'LEGEND_ACCESS_DENIED')

    const row = await this.loadLegendRow(projectId)
    if (!row) return null

    const [entries, defaults] = await Promise.all([
      this.loadEntries(row.id),
      this.canReceiveDefaults(viewer) ? this.loadDefaults(project, viewer) : Promise.resolve(null),
    ])

    return this.buildLegend(row, entries, defaults)
  }

  /**
   * PUT (upsert) legend for a given projectId.
   *
   * Edit permission = view permission (same canAccess check).
   * Subject (seniorId/dropId) is excluded.
   * Atomic upsert on the UNIQUE(project_id) constraint — race-safe.
   */
  async upsertLegend(
    viewer: SessionUser,
    projectId: string,
    dto: UpsertLegendDto,
  ): Promise<Legend> {
    const project = await this.loadProject(projectId, viewer)

    const canEdit = await this.canAccess(viewer, project)
    if (!canEdit) throw this.refusal(viewer, 'LEGEND_EDIT_ACCESS_DENIED')

    const now = new Date()

    const rows = await this.db.db
      .insert(legends)
      .values({
        projectId,
        fullName: dto.fullName,
        dateOfBirth: dto.dateOfBirth ?? null,
        address: dto.address ?? null,
        presentedRole: dto.presentedRole ?? null,
        presentedStack: dto.presentedStack ?? null,
        backstory: dto.backstory ?? null,
        hobbies: dto.hobbies ?? null,
        notes: dto.notes ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: legends.projectId,
        set: {
          fullName: dto.fullName,
          dateOfBirth: dto.dateOfBirth ?? null,
          address: dto.address ?? null,
          presentedRole: dto.presentedRole ?? null,
          presentedStack: dto.presentedStack ?? null,
          backstory: dto.backstory ?? null,
          hobbies: dto.hobbies ?? null,
          notes: dto.notes ?? null,
          updatedAt: now,
          // createdAt is intentionally absent here: it is set once on INSERT
          // and must not be overwritten on subsequent updates (immutable audit
          // timestamp — tells us when the legend was first created).
        },
      })
      .returning()

    const row = rows[0]
    if (!row) throw apiError('LEGEND_UPSERT_FAILED', HttpStatus.NOT_FOUND)

    const [entries, defaults] = await Promise.all([
      this.loadEntries(row.id),
      this.canReceiveDefaults(viewer) ? this.loadDefaults(project, viewer) : Promise.resolve(null),
    ])

    return this.buildLegend(row, entries, defaults)
  }

  /**
   * POST entry to legend journal for a given projectId.
   * - 403 if viewer lacks access
   * - 404 if project not found
   * - 404 if legend does not exist yet (must upsert first)
   */
  async addEntry(viewer: SessionUser, projectId: string, dto: AddLegendEntryDto): Promise<Legend> {
    const project = await this.loadProject(projectId, viewer)

    const canEdit = await this.canAccess(viewer, project)
    if (!canEdit) throw this.refusal(viewer, 'LEGEND_ACCESS_DENIED')

    const legendRow = await this.loadLegendRow(projectId)
    // Guard against a race with project cascade-delete: if the legend was
    // removed between the canAccess check above and this point, we return
    // 404 (NotFoundException) instead of letting the FK insert fail with a
    // cryptic 500. Callers should upsert the legend first.
    if (!legendRow) throw apiError('LEGEND_NOT_FOUND', HttpStatus.NOT_FOUND)

    await this.db.db.insert(legendEntries).values({
      legendId: legendRow.id,
      authorId: viewer.id,
      text: dto.text,
      eventDate: dto.eventDate ?? null,
      createdAt: new Date(),
    })

    const [entries, defaults] = await Promise.all([
      this.loadEntries(legendRow.id),
      this.canReceiveDefaults(viewer) ? this.loadDefaults(project, viewer) : Promise.resolve(null),
    ])

    return this.buildLegend(legendRow, entries, defaults)
  }
}
