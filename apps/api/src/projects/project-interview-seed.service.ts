import { Injectable } from '@nestjs/common'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { HiredProjectDto, SessionUser } from '@crm/shared'
import { NOTIFICATION_TITLES } from '@crm/shared'
import { ApprovalsService } from '../approvals/approvals.service'
import {
  projectMembers,
  projects,
  teamMembers,
  type Interview,
  type User,
} from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { resolveTeamManagerId } from '../common/manager-scope'
import { markProjectClientDirty } from '../job-sourcing/dirty-producers'
import { NotificationsService } from '../notifications/notifications.service'
import { PROJECT_APPROVAL_SUBJECT_TYPE } from './project-access.service'
import { bindLogoDocument } from './project-logo.util'

/**
 * Seeds a DRAFT project (plus its approval proposal, senior notification and
 * HR teammates) from a HIRED interview. Extracted verbatim from
 * ProjectsService.createFromInterview; the facade keeps a thin delegate.
 */
@Injectable()
export class ProjectInterviewSeedService {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * Create a project from a HIRED interview.
   *
   * Audit (HIGH): runs on the caller's `tx` (`InterviewsService.move`), the
   * transaction that flips the interview to HIRED, so a failure here rolls the
   * stage change back too.
   *
   * Backlog #136: the HR this seeds onto the new project come from
   * the senior's team membership below — see the `isNull(teamMembers.leftAt)`
   * filters on both queries it runs. Both must stay: one keeps a team the
   * senior has LEFT from contributing staff at all, the other keeps a
   * teammate who left THAT team from being seated even while the team is
   * still active for the senior.
   *
   * security-review round 2 (SR-H-6): this is the SECOND door into
   * `insert(projects)` — `create()` above is the first — and round 1 missed
   * it entirely: no explicit `status: 'DRAFT'` and no approval proposal, so a
   * project hired straight out of an interview shipped fully `ACTIVE` (the
   * column DEFAULT) with zero rows in `approvals`, unconfirmable by
   * construction (`approveDraft` 404s everyone — there is no live row to
   * confirm). BIZ-07 reaches this from `PATCH /api/interviews/:id/move`,
   * which HR and SENIOR can call too, not just ADMIN. Same gate, same
   * reason as `create()`: the senior whose money this project will move
   * should agree to it in CRM before it starts, regardless of which door
   * created the row. Interview-sourced projects never carry a `dropId` (no
   * such field exists on `Interview`), so the senior is the sole invited
   * approver here — no `[seniorId, dropId]` branch to mirror from `create()`.
   *
   * QA-M-40: `project` carries the hire dialog's values, already gated by
   * `ProjectsService.assertMayCreateFromInterview`, so the draft, its approval and the senior's
   * notice are born with the real name and rate. It is required: `move` refuses a hire without it
   * (owner decision 2026-12-27), so no project starts at rate 0.
   */
  async createFromInterview(
    interview: Interview & { senior: User | null },
    currentUser: SessionUser,
    conn: DrizzleTx,
    project: HiredProjectDto,
  ) {
    const [created] = await conn
      .insert(projects)
      .values({
        name: project.name,
        companyName: project.companyName,
        domain: project.domain,
        logoDocumentId: project.logoDocumentId ?? null,
        logoExternalUrl: project.logoExternalUrl ?? null,
        startDate: new Date(project.startDate),
        seniorId: interview.seniorId,
        // Manager-role plan PR 3 (AC 6), as `create()` does: a MANAGER's hire is his project
        // (design §5 "a project he creates gets managerId = me", PR 3b); anyone else's gets the
        // manager of the senior's team.
        managerId:
          currentUser.role === 'MANAGER'
            ? currentUser.id
            : await resolveTeamManagerId(conn, [interview.seniorId]),
        rate: project.rate,
        currency: project.currency,
        techStack: interview.notesTechStack ?? null,
        teamSize: interview.notesTeamSize ?? null,
        benefits: interview.notesBenefits ?? null,
        // task-drop-share-override-and-receiver (D1 / C10). `interview.notesPaymentType`
        // is a free-text interview note — NOT a project_payment_type enum value.
        // Leave paymentType at the DB default ('FOP'); ADMIN set the
        // real enum later via the project edit form.
        salaryReview: interview.notesSalaryReview ?? null,
        corpTech: interview.notesCorpTech ?? null,
        notesGeneral: interview.notesGeneral ?? null,
        // security-review round 2 (SR-H-6). See the method doc above — this
        // is the door round 1 left open.
        status: 'DRAFT',
      })
      .returning()

    if (!created) return created
    await bindLogoDocument(conn, project.logoDocumentId, created.id, currentUser)
    // CR-H-1: a new project with a senior and a client changes that senior's derived exclusions.
    // On `conn`: the caller's transaction (`InterviewsService.move`, the only caller, passes one).
    await markProjectClientDirty(conn, created.id, 'project.create')

    // security-review round 2 (SR-H-6). The approval is opened in the SAME transaction as the
    // insert above, so a DRAFT project without its approval row stays impossible (decision D1,
    // see `create()` above).
    const [approval] = await this.approvals.proposeInTx(conn, {
      subjectType: PROJECT_APPROVAL_SUBJECT_TYPE,
      subjectId: created.id,
      approverUserIds: [interview.seniorId],
      // Backlog 177 (3): the real operator under impersonation, as the author filter below reads it.
      proposedByUserId: currentUser.impersonatorId ?? currentUser.id,
    })
    // Stryker disable next-line all: defensive-only (both the condition and the message text) — `proposeInTx` returns `.returning()` with one row per approver; an empty array with a non-empty `approverUserIds` is impossible on a real Postgres.
    if (!approval) throw new Error('Failed to open project approval')

    // SR-L-1 (security-review round 1): the SECOND door into a project draft, and
    // the producer must stand at both. `create` above already asks the senior to
    // confirm; a project that comes from a hired interview opens exactly the same
    // approval, and without this the senior never learned of it (the "confirm"
    // button was there, the request was not).
    //
    // The same perimeter as in `create`: the recipients are the invited approvers,
    // the author of the action is excluded (§8.1: a toast confirms your own action,
    // not the bell), and the write goes over the same connection as the draft
    // itself, so a rollback of the event takes it away too.
    // SR-H-2 (security-review round 2): exactly HERE the veto was caught by running
    // the code: a `TypeError` on this path rolled back the interview's move to HIRED
    // together with the project creation and the `created_project_id` write (BIZ-07).
    // Now the producer runs in a nested transaction (SAVEPOINT): an error rolls back
    // only that one, and the event lives on.
    await this.notifications.emitInTx(conn, async (sp) => {
      if (interview.seniorId !== (currentUser.impersonatorId ?? currentUser.id)) {
        await this.notifications.createInTx(sp, {
          userId: interview.seniorId,
          type: 'PROJECT_CONFIRM_REQUIRED',
          title: NOTIFICATION_TITLES.PROJECT_CONFIRM_REQUIRED,
          subjectType: 'PROJECT',
          subjectId: created.id,
          // ORCH-3 (fix-round 7): companyName, not projects.name (equal here on
          // creation from an interview, but the source is companyName).
          // QA-H-1 (round 3): plus the id of the approval row that was opened.
          data: { projectName: created.companyName, approvalId: approval.id },
        })
      }
    })

    // Find all teams where this senior is CURRENTLY a member. Backlog #136:
    // this query used to ignore `leftAt`, so a team the senior had already
    // left still fed its HR into a brand-new project — a stale
    // team membership was outliving the membership itself.
    const seniorTeamMemberships = await conn.query.teamMembers.findMany({
      where: and(eq(teamMembers.userId, interview.seniorId), isNull(teamMembers.leftAt)),
    })
    const teamIds = seniorTeamMemberships.map((m) => m.teamId)

    if (teamIds.length > 0) {
      // task-archived-user-completeness (AC1, security-review MED-3). This is
      // the SECOND door into `project_members`, and it was open. `addMember`
      // now refuses to seat a dismissed person on a live project; seeding a
      // project from a HIRED interview has to obey the same invariant, or the
      // rule holds only on the door someone happened to look at.
      //
      // TWO filters, because a dismissed teammate could arrive here by two
      // different routes:
      //
      //   • `isNull(leftAt)` — `UsersService.archive` closes an HR's team
      //     memberships by stamping `leftAt`, and this query
      //     did not look at it. A dismissed HR whose membership had been
      //     closed months ago was still returned here and handed a fresh
      //     ACTIVE row on a brand-new project.
      //   • `archivedAt` — belt and braces for the row that is archived while
      //     its membership is somehow still open (a cascade that missed, a
      //     hand-edited row, a future archive path that forgets). `leftAt`
      //     tracks TEAM membership; `archivedAt` tracks EMPLOYMENT, and the
      //     question "may this person be seated on a project" belongs to the
      //     second one — the same split spelled out on `addMember`.
      //
      // No money moves through this (`createMonthlySalaries` does not take its people
      // from project memberships, and it leaves out archived ones). This is about the invariant being true
      // wherever it is stated, not about a live leak.
      const teammates = await conn.query.teamMembers.findMany({
        where: and(inArray(teamMembers.teamId, teamIds), isNull(teamMembers.leftAt)),
        with: { user: { columns: { id: true, role: true, archivedAt: true } } },
      })

      const addedUserIds = new Set<string>()
      for (const m of teammates) {
        const u = (
          m as typeof m & { user: { id: string; role: string; archivedAt: Date | null } | null }
        ).user
        if (!u) continue
        if (u.archivedAt) continue
        if (u.role !== 'HR') continue
        if (addedUserIds.has(u.id)) continue
        addedUserIds.add(u.id)
        await conn.insert(projectMembers).values({
          projectId: created.id,
          userId: u.id,
        })
      }
    }

    return created
  }
}
