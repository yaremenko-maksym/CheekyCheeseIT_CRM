import { HttpStatus, Injectable } from '@nestjs/common'
import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import type {
  CreateCredentialDto,
  ProjectCredential,
  ProjectStatus,
  SessionUser,
  UpdateCredentialDto,
} from '@crm/shared'
import { projectCredentialSchema } from '@crm/shared'
import { apiError } from '../common/api-error'
import { getHrScope, HrAccessService, hrScopeCoversProject } from '../common/hr-access.service'
import { isManagersLiveProject } from '../projects/project-access.service'
import { CredentialsCryptoService } from './credentials-crypto.service'
import { DatabaseService } from '../database/database.service'
import { projectCredentials, projectMembers, projects } from '../database/schema'

type ProjectRow = {
  id: string
  seniorId: string | null
  dropId: string | null
  status: ProjectStatus
  managerId: string | null
  archivedAt: Date | null
}

/**
 * Project credentials — work-account passwords, encrypted at-rest.
 *
 * SECURITY:
 *   - Passwords are stored ONLY as AES-256-GCM ciphertext (CredentialsCryptoService).
 *   - List/read NEVER select the ciphertext column nor return plaintext.
 *   - Plaintext is decrypted only by `reveal`, gated by the same RBAC check.
 *   - Nothing here logs the plaintext password.
 *
 * RBAC (relationship-based, mirrors legends.canAccess):
 *   ADMIN                                  → all projects
 *   JUNIOR active project_member of :id    → yes
 *   HR sharing active team with senior     → yes (HrAccessService)
 *   SENIOR / DROP             → 403 always
 *   anyone not matching                    → 403
 * view == create == edit == delete == reveal (single assertAccess gate).
 */
@Injectable()
export class CredentialsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly crypto: CredentialsCryptoService,
    private readonly hrAccess: HrAccessService,
  ) {}

  // ── RBAC ────────────────────────────────────────────────────────────────

  /**
   * Loads the project and asserts the viewer may act on its credentials.
   * Throws NotFoundException (project missing) or ForbiddenException (no access).
   * Returns the project row for downstream use.
   */
  private async assertAccess(viewer: SessionUser, projectId: string): Promise<ProjectRow> {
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

    // SR-M-1 (security-review round 3, task-project-draft-status): a JUNIOR
    // seated on a DRAFT/REJECTED project (ProjectsService.addMember does not
    // gate on status — see resolveJuniorSalaryPopulation's SR-H-1 comment for
    // why the fix lives elsewhere, not there) must not see its credentials —
    // the project card itself already 404s that same JUNIOR
    // (ProjectsService.assertAccess), so this endpoint gave a different
    // answer to "does this project exist for you" than the project's own
    // page did. ADMIN is exempt, mirroring that method's own ADMIN
    // exemption. No third role to reconcile: `canAccess` below never
    // returns true for SENIOR/DROP (task allowlist is
    // junior+hr+admin only — see that method's own comment), so gating
    // ahead of it only changes JUNIOR/HR from 403 to 404 on a non-ACTIVE
    // project, the SAME existence-oracle shape `assertAccess` uses
    // elsewhere for a non-invited viewer.
    // Owner Q2: a MANAGER's own DRAFT / REJECTED project is in his scope, as on the project page.
    if (
      viewer.role !== 'ADMIN' &&
      project.status !== 'ACTIVE' &&
      !isManagersLiveProject(project, viewer)
    ) {
      throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
    }

    const allowed = await this.canAccess(viewer, project)
    if (!allowed) throw apiError('CREDENTIALS_PROJECT_FORBIDDEN', HttpStatus.FORBIDDEN)

    return project
  }

  /**
   * Pure RBAC predicate. SENIOR / DROP and unrelated users → false.
   * (SENIOR/DROP are NOT excluded "as subject" here the way legends does — the
   * task allowlist is junior+hr+admin only, so any SENIOR/DROP gets 403.)
   */
  private async canAccess(viewer: SessionUser, project: ProjectRow): Promise<boolean> {
    if (viewer.role === 'ADMIN') return true

    // Manager-role plan PR 3 (design §5 "Projects: credentials — in scope"): his live project only.
    if (isManagersLiveProject(project, viewer)) return true

    if (viewer.role === 'JUNIOR') return this.juniorIsActiveMember(viewer.id, project.id)

    if (viewer.role === 'HR') return this.hrAccess.hrCoversProject(viewer.id, project)

    // SENIOR, DROP, and anything else.
    return false
  }

  private async juniorIsActiveMember(juniorId: string, projectId: string): Promise<boolean> {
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

  // ── Queries ───────────────────────────────────────────────────────────────

  /**
   * List credentials for a project. NEVER selects password_ciphertext —
   * the column is omitted from the projection entirely (defense in depth:
   * even an accidental serializer change cannot leak it).
   */
  async list(viewer: SessionUser, projectId: string): Promise<ProjectCredential[]> {
    await this.assertAccess(viewer, projectId)

    const rows = await this.db.db
      .select({
        id: projectCredentials.id,
        projectId: projectCredentials.projectId,
        label: projectCredentials.label,
        login: projectCredentials.login,
        url: projectCredentials.url,
        notes: projectCredentials.notes,
        createdAt: projectCredentials.createdAt,
        updatedAt: projectCredentials.updatedAt,
      })
      .from(projectCredentials)
      .where(eq(projectCredentials.projectId, projectId))
      .orderBy(asc(projectCredentials.createdAt))

    return rows.map((r) =>
      projectCredentialSchema.parse({
        id: r.id,
        projectId: r.projectId,
        label: r.label,
        login: r.login ?? null,
        url: r.url ?? null,
        notes: r.notes ?? null,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      }),
    )
  }

  // ── Mutations ─────────────────────────────────────────────────────────────

  async create(
    viewer: SessionUser,
    projectId: string,
    dto: CreateCredentialDto,
  ): Promise<ProjectCredential> {
    await this.assertAccess(viewer, projectId)

    const now = new Date()
    const rows = await this.db.db
      .insert(projectCredentials)
      .values({
        projectId,
        label: dto.label,
        login: dto.login ?? null,
        // Encrypt — plaintext never persisted, never logged.
        passwordCiphertext: this.crypto.encrypt(dto.password),
        url: dto.url ?? null,
        notes: dto.notes ?? null,
        createdBy: viewer.id,
        createdAt: now,
        updatedAt: now,
      })
      .returning({
        id: projectCredentials.id,
        projectId: projectCredentials.projectId,
        label: projectCredentials.label,
        login: projectCredentials.login,
        url: projectCredentials.url,
        notes: projectCredentials.notes,
        createdAt: projectCredentials.createdAt,
        updatedAt: projectCredentials.updatedAt,
      })

    const row = rows[0]
    if (!row) throw apiError('CREDENTIALS_CREATE_FAILED', HttpStatus.NOT_FOUND)

    return projectCredentialSchema.parse({
      id: row.id,
      projectId: row.projectId,
      label: row.label,
      login: row.login ?? null,
      url: row.url ?? null,
      notes: row.notes ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })
  }

  async update(
    viewer: SessionUser,
    projectId: string,
    credentialId: string,
    dto: UpdateCredentialDto,
  ): Promise<ProjectCredential> {
    await this.assertAccess(viewer, projectId)
    await this.loadOwnedCredentialId(projectId, credentialId)

    // Build a partial update. password is re-encrypted ONLY when a non-empty
    // value is supplied; absent / empty → keep the stored ciphertext untouched.
    const patch: {
      label?: string
      login?: string | null
      url?: string | null
      notes?: string | null
      passwordCiphertext?: string
      updatedAt: Date
    } = { updatedAt: new Date() }

    if (dto.label !== undefined) patch.label = dto.label
    if (dto.login !== undefined) patch.login = dto.login ?? null
    if (dto.url !== undefined) patch.url = dto.url ?? null
    if (dto.notes !== undefined) patch.notes = dto.notes ?? null
    if (dto.password !== undefined && dto.password.length > 0) {
      patch.passwordCiphertext = this.crypto.encrypt(dto.password)
    }

    const rows = await this.db.db
      .update(projectCredentials)
      .set(patch)
      .where(
        and(eq(projectCredentials.id, credentialId), eq(projectCredentials.projectId, projectId)),
      )
      .returning({
        id: projectCredentials.id,
        projectId: projectCredentials.projectId,
        label: projectCredentials.label,
        login: projectCredentials.login,
        url: projectCredentials.url,
        notes: projectCredentials.notes,
        createdAt: projectCredentials.createdAt,
        updatedAt: projectCredentials.updatedAt,
      })

    const row = rows[0]
    if (!row) throw apiError('CREDENTIALS_NOT_FOUND', HttpStatus.NOT_FOUND)

    return projectCredentialSchema.parse({
      id: row.id,
      projectId: row.projectId,
      label: row.label,
      login: row.login ?? null,
      url: row.url ?? null,
      notes: row.notes ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })
  }

  async remove(viewer: SessionUser, projectId: string, credentialId: string): Promise<void> {
    await this.assertAccess(viewer, projectId)
    await this.loadOwnedCredentialId(projectId, credentialId)

    await this.db.db
      .delete(projectCredentials)
      .where(
        and(eq(projectCredentials.id, credentialId), eq(projectCredentials.projectId, projectId)),
      )
  }

  /**
   * Reveal the plaintext password for one credential. Same RBAC gate as list.
   * The plaintext is returned to the caller and never logged / cached here.
   */
  async reveal(
    viewer: SessionUser,
    projectId: string,
    credentialId: string,
  ): Promise<{ password: string }> {
    await this.assertAccess(viewer, projectId)

    const rows = await this.db.db
      .select({ ciphertext: projectCredentials.passwordCiphertext })
      .from(projectCredentials)
      .where(
        and(eq(projectCredentials.id, credentialId), eq(projectCredentials.projectId, projectId)),
      )
      .limit(1)

    const row = rows[0]
    if (!row) throw apiError('CREDENTIALS_NOT_FOUND', HttpStatus.NOT_FOUND)

    return { password: this.crypto.decrypt(row.ciphertext) }
  }

  // ── User-scoped surface (task-junior-ut-round2 §6) ──────────────────────────
  //
  // Credentials of a JUNIOR's projects, viewed from that JUNIOR's profile by
  // ADMIN / HR. This is a DIFFERENT relationship from the project-page RBAC:
  //   viewer = ADMIN || (HR sharing an active team with the SENIOR of a project
  //            where the target JUNIOR is an active member)
  //   target = a JUNIOR user
  // The JUNIOR themselves does NOT use this surface (they have the hub). SENIOR /
  // DROP, unrelated HR and any other role → 403. Plaintext is never returned in the
  // list — only the reveal endpoint, gated by the same check.

  /**
   * Asserts the viewer may see the target user's project credentials from the
   * profile surface, and returns the set of project ids that gate the data.
   * Throws ForbiddenException (no access) — never leaks whether the user exists.
   */
  private async assertUserCredentialsAccess(
    viewer: SessionUser,
    targetUserId: string,
  ): Promise<string[]> {
    // Role fast-path FIRST — roles that NEVER have access (SENIOR, DROP,
    // JUNIOR incl. self, and anything else) get 403 BEFORE any DB
    // read. This avoids leaking membership-shaped timing and keeps the cheap
    // authorization decision ahead of the SELECT.
    if (viewer.role !== 'ADMIN' && viewer.role !== 'HR' && viewer.role !== 'MANAGER') {
      throw apiError('CREDENTIALS_USER_FORBIDDEN', HttpStatus.FORBIDDEN)
    }

    // Active projects the target JUNIOR belongs to.
    const memberships = await this.db.db
      .select({
        projectId: projectMembers.projectId,
        seniorId: projects.seniorId,
        dropId: projects.dropId,
        managerId: projects.managerId,
        archivedAt: projects.archivedAt,
      })
      .from(projectMembers)
      .innerJoin(projects, eq(projectMembers.projectId, projects.id))
      .where(and(eq(projectMembers.userId, targetUserId), isNull(projectMembers.leftAt)))

    if (viewer.role === 'ADMIN') {
      return memberships.map((m) => m.projectId)
    }

    // MANAGER: only those of the target's projects that are his live ones (design §5), per project.
    // HR: only those whose SENIOR or DROP shares an active team with this HR.
    const hrScope = viewer.role === 'HR' ? await getHrScope(this.db, viewer.id) : null
    const allowedProjectIds = memberships
      .filter((m) =>
        hrScope ? hrScopeCoversProject(hrScope, m) : isManagersLiveProject(m, viewer),
      )
      .map((m) => m.projectId)
    if (allowedProjectIds.length === 0) {
      throw apiError('CREDENTIALS_USER_FORBIDDEN', HttpStatus.FORBIDDEN)
    }
    return allowedProjectIds
  }

  /**
   * List the target user's project credentials (across the viewer-allowed
   * projects). NEVER selects password_ciphertext (same projection as `list`).
   */
  async listForUser(viewer: SessionUser, targetUserId: string): Promise<ProjectCredential[]> {
    const projectIds = await this.assertUserCredentialsAccess(viewer, targetUserId)
    if (projectIds.length === 0) return []

    const rows = await this.db.db
      .select({
        id: projectCredentials.id,
        projectId: projectCredentials.projectId,
        label: projectCredentials.label,
        login: projectCredentials.login,
        url: projectCredentials.url,
        notes: projectCredentials.notes,
        createdAt: projectCredentials.createdAt,
        updatedAt: projectCredentials.updatedAt,
      })
      .from(projectCredentials)
      .where(inArray(projectCredentials.projectId, projectIds))
      .orderBy(asc(projectCredentials.createdAt))

    return rows.map((r) =>
      projectCredentialSchema.parse({
        id: r.id,
        projectId: r.projectId,
        label: r.label,
        login: r.login ?? null,
        url: r.url ?? null,
        notes: r.notes ?? null,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      }),
    )
  }

  /**
   * Reveal one of the target user's credentials. Same gate as listForUser; the
   * credential MUST belong to one of the viewer-allowed projects (prevents IDOR
   * across users / projects).
   */
  async revealForUser(
    viewer: SessionUser,
    targetUserId: string,
    credentialId: string,
  ): Promise<{ password: string }> {
    const projectIds = await this.assertUserCredentialsAccess(viewer, targetUserId)
    if (projectIds.length === 0) throw apiError('CREDENTIALS_NOT_FOUND', HttpStatus.NOT_FOUND)

    const rows = await this.db.db
      .select({ ciphertext: projectCredentials.passwordCiphertext })
      .from(projectCredentials)
      .where(
        and(
          eq(projectCredentials.id, credentialId),
          inArray(projectCredentials.projectId, projectIds),
        ),
      )
      .limit(1)

    const row = rows[0]
    if (!row) throw apiError('CREDENTIALS_NOT_FOUND', HttpStatus.NOT_FOUND)

    return { password: this.crypto.decrypt(row.ciphertext) }
  }

  /**
   * Update one of the target user's credentials from the profile surface.
   * ADMIN / HR (same gate). The credential must belong to a viewer-allowed
   * project. JUNIOR can never reach this (assertUserCredentialsAccess → 403).
   */
  async updateForUser(
    viewer: SessionUser,
    targetUserId: string,
    credentialId: string,
    dto: UpdateCredentialDto,
  ): Promise<ProjectCredential> {
    const projectIds = await this.assertUserCredentialsAccess(viewer, targetUserId)
    if (projectIds.length === 0) throw apiError('CREDENTIALS_NOT_FOUND', HttpStatus.NOT_FOUND)

    // Confirm the credential is in an allowed project before mutating (IDOR guard).
    const owned = await this.db.db
      .select({ id: projectCredentials.id })
      .from(projectCredentials)
      .where(
        and(
          eq(projectCredentials.id, credentialId),
          inArray(projectCredentials.projectId, projectIds),
        ),
      )
      .limit(1)
    if (!owned[0]) throw apiError('CREDENTIALS_NOT_FOUND', HttpStatus.NOT_FOUND)

    const patch: {
      label?: string
      login?: string | null
      url?: string | null
      notes?: string | null
      passwordCiphertext?: string
      updatedAt: Date
    } = { updatedAt: new Date() }

    if (dto.label !== undefined) patch.label = dto.label
    if (dto.login !== undefined) patch.login = dto.login ?? null
    if (dto.url !== undefined) patch.url = dto.url ?? null
    if (dto.notes !== undefined) patch.notes = dto.notes ?? null
    if (dto.password !== undefined && dto.password.length > 0) {
      patch.passwordCiphertext = this.crypto.encrypt(dto.password)
    }

    // TOCTOU-safe scoped UPDATE: re-assert the credential is inside the
    // viewer-allowed projects in the WHERE clause itself (mirrors revealForUser
    // :389-394). The `owned` pre-check above narrows error semantics, but the
    // mutation MUST NOT trust it — a concurrent project-membership change between
    // the SELECT and the UPDATE must not let plaintext be re-encrypted on a
    // credential that drifted out of scope.
    const rows = await this.db.db
      .update(projectCredentials)
      .set(patch)
      .where(
        and(
          eq(projectCredentials.id, credentialId),
          inArray(projectCredentials.projectId, projectIds),
        ),
      )
      .returning({
        id: projectCredentials.id,
        projectId: projectCredentials.projectId,
        label: projectCredentials.label,
        login: projectCredentials.login,
        url: projectCredentials.url,
        notes: projectCredentials.notes,
        createdAt: projectCredentials.createdAt,
        updatedAt: projectCredentials.updatedAt,
      })

    const row = rows[0]
    if (!row) throw apiError('CREDENTIALS_NOT_FOUND', HttpStatus.NOT_FOUND)

    return projectCredentialSchema.parse({
      id: row.id,
      projectId: row.projectId,
      label: row.label,
      login: row.login ?? null,
      url: row.url ?? null,
      notes: row.notes ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })
  }

  /**
   * Verifies a credential belongs to the project. Throws 404 otherwise.
   * Prevents cross-project id confusion on update/delete (the credentialId
   * must be scoped to the asserted project).
   */
  private async loadOwnedCredentialId(projectId: string, credentialId: string): Promise<void> {
    const rows = await this.db.db
      .select({ id: projectCredentials.id })
      .from(projectCredentials)
      .where(
        and(eq(projectCredentials.id, credentialId), eq(projectCredentials.projectId, projectId)),
      )
      .limit(1)

    if (!rows[0]) throw apiError('CREDENTIALS_NOT_FOUND', HttpStatus.NOT_FOUND)
  }
}
