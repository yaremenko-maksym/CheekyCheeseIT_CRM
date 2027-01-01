import { ForbiddenException, HttpStatus, Injectable } from '@nestjs/common'
import { and, asc, count, eq, inArray, isNull, ne, sql, type SQL } from 'drizzle-orm'
import type {
  BoardSeniorDto,
  CreateInterviewDto,
  HrSummaryDto,
  InterviewDto,
  ItDomain,
  MoveInterviewDto,
  Role,
  SessionUser,
  UpdateInterviewDto,
} from '@crm/shared'
import { businessMonthWindow, kyivToday } from '@crm/shared'
import { apiError } from '../common/api-error'
import { DatabaseService } from '../database/database.service'
import { withDeadlockRetry } from '../database/pg-errors'
import { ProjectsService } from '../projects/projects.service'
import {
  interviews,
  meetingRecorderAuditLog,
  teamMembers,
  users,
  visibleProjects,
  type Interview,
  type User,
} from '../database/schema'
import type { DrizzleTx } from '../database/types'
import {
  hasScopedBoards,
  InterviewAccessPolicyService,
  outOfBoardError,
} from './interview-access-policy.service'
import { lockSessionActor } from '../common/lock-session-actor'
import { lockExclusiveForManager } from '../common/manager-write-lock'
import { lockSeniorBoard, type LockedBoardCard } from './senior-board-lock'
import { purgeInterviewRecordingsInTx } from '../integrations/meeting-recorder/media/recording-media-purge.service'

const notInYourTeams = () => apiError('INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS', HttpStatus.FORBIDDEN)
const interviewNotFound = () => apiError('INTERVIEW_NOT_FOUND', HttpStatus.NOT_FOUND)

interface BoardWrite {
  /** The roles of this write; the caller's is read again from his locked row. */
  readonly allowed: readonly Role[]
  /** S18-2: a MANAGER's senior who is not a SENIOR any more. */
  readonly refusal: () => Error
  /** An HR whose teams do not have the senior any more. */
  readonly hrRefusal: () => Error
}

const BOARD_ROLES = ['ADMIN', 'HR', 'MANAGER', 'SENIOR'] as const
const DELETE_ROLES = ['ADMIN', 'HR'] as const
const CREATE_CARD: BoardWrite = {
  allowed: BOARD_ROLES,
  refusal: notInYourTeams,
  hrRefusal: notInYourTeams,
}
const CHANGE_CARD: BoardWrite = {
  allowed: BOARD_ROLES,
  refusal: interviewNotFound,
  hrRefusal: () => new ForbiddenException(),
}
const DELETE_CARD: BoardWrite = {
  allowed: DELETE_ROLES,
  refusal: interviewNotFound,
  hrRefusal: notInYourTeams,
}

/** The HR of the senior's teams: `createFromInterview` seats them on the project of a hire. */
async function seatedHrIds(tx: DrizzleTx, seniorId: string): Promise<string[]> {
  const seniorTeams = tx
    .select({ id: teamMembers.teamId })
    .from(teamMembers)
    .where(and(eq(teamMembers.userId, seniorId), isNull(teamMembers.leftAt)))
  const rows = await tx
    .select({ id: users.id })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(
      and(
        inArray(teamMembers.teamId, seniorTeams),
        isNull(teamMembers.leftAt),
        eq(users.role, 'HR'),
      ),
    )
  return rows.map((row) => row.id)
}

/**
 * Every `users` row of a board write is locked first, in one ascending pass: the caller and the
 * ADMIN behind an impersonation `FOR SHARE`, the senior as strongly as the locks below take him, and
 * for a hire the HR it seats, so that an archive under way is seen before they are read. The caller's
 * role and his team scope are then decided on the locked rows.
 *
 * PR #1580 round 3 (SR-M-R3-1): the one lock order of every board writer is the senior's `users`
 * row first, then the board, then the rows written. For a MANAGER the row is taken `FOR UPDATE`
 * with the exclusivity re-check (`lockExclusiveForManager`); `lockSeniorBoard` then takes it
 * `FOR NO KEY UPDATE` (backlog 476; already covered for a MANAGER) and the cards. Every other
 * writer (HR / SENIOR / ADMIN here, the sourcing queue's `lockSeniorRow` before
 * `assertSeniorEligible`) also holds the row before the board, so no two board writers wait on
 * each other in opposite orders.
 * S18-2: the locked senior must still be a SENIOR, as `getManagerSeniorIds` admitted him; otherwise
 * the caller's own pre-check refusal.
 * SR-L-1 (#1746), owner decision 2026-12-27: a move that creates a project from the hire dialog
 * (`createsProject`) refuses an archived senior to every role, as `lockProjectStaff` does for
 * `POST /projects`; read once the senior's row is locked, so it holds until the commit.
 */
async function lockBoardForWrite(
  tx: DrizzleTx,
  accessPolicy: InterviewAccessPolicyService,
  actor: SessionUser,
  seniorId: string,
  write: BoardWrite,
  createsProject = false,
): Promise<LockedBoardCard[]> {
  const hrIds = createsProject ? await seatedHrIds(tx, seniorId) : []
  await lockSessionActor(
    tx,
    actor,
    [
      [seniorId, actor.role === 'MANAGER' ? 'update' : 'no key update'],
      ...hrIds.map((id) => [id, 'share'] as const),
    ],
    write.allowed,
  )
  if (actor.role === 'SENIOR') {
    await accessPolicy.assertSeniorHasActiveTeam(actor.id, { db: tx })
  }
  if (actor.role === 'HR') {
    const seniorIds = await accessPolicy.getAccessibleSeniorIds(actor, { db: tx })
    if (!seniorIds.has(seniorId)) throw write.hrRefusal()
  }
  const senior = await lockExclusiveForManager(tx, actor, seniorId)
  if (senior !== undefined && senior.role !== 'SENIOR') throw write.refusal()
  const cards = await lockSeniorBoard(tx, seniorId)
  if (createsProject) {
    const [row] = await tx
      .select({ archivedAt: users.archivedAt })
      .from(users)
      .where(eq(users.id, seniorId))
    if (row?.archivedAt) {
      throw apiError('ARCHIVED_USER_CANNOT_JOIN_PROJECT', HttpStatus.BAD_REQUEST)
    }
  }
  return cards
}

/**
 * Backlog 468: the `archivedBy` write of a stage change. Entering ARCHIVED records the actor,
 * leaving it clears the column and the re-submitted mark, which speaks of an archived card only;
 * anything else (a reorder inside a column) leaves both alone.
 */
export function archivedByChange(
  oldStage: Interview['stage'],
  newStage: Interview['stage'],
  actorId: string,
): { archivedBy?: string | null; resubmittedAt?: null } {
  if (newStage === 'ARCHIVED' && oldStage !== 'ARCHIVED') return { archivedBy: actorId }
  if (oldStage === 'ARCHIVED' && newStage !== 'ARCHIVED') {
    return { archivedBy: null, resubmittedAt: null }
  }
  return {}
}

/**
 * Backlog 370: one `UPDATE … FROM (VALUES …)` that gives every card of each column its index in
 * that column, instead of one UPDATE per card. Each inner array is one column in board order.
 */
export function positionsUpdate(columns: readonly (readonly string[])[]): SQL {
  const pairs = columns.flatMap((ids) => ids.map((id, i) => sql`(${id}::uuid, ${i}::int)`))
  return sql`UPDATE interviews AS i SET position = v.position
               FROM (VALUES ${sql.join(pairs, sql`, `)}) AS v(id, position)
              WHERE i.id = v.id`
}

/** `GET /interviews?seniorId=all`: every board the caller's board selector offers, in one answer. */
export const ALL_SENIOR_BOARDS = 'all'

/**
 * Does this interview carry a meeting-recorder auto-match key at all?
 *
 * Pure and exported so both branches are unit-testable: in `create` the decision
 * is only observable as the presence of an audit row, which needs real Postgres.
 */
export type InterviewCallKey = { callUrl: string | null; scheduledAt: Date | null }

export function interviewCallKeyIsSet(row: InterviewCallKey): boolean {
  return row.callUrl !== null || row.scheduledAt !== null
}

/**
 * The audit-log shape of an auto-match key change. The link itself stays out: it can name the
 * candidate, and audit rows outlive the 12 months a recording is kept (backlog 280).
 */
export function describeCallKeyChange(
  before: InterviewCallKey,
  after: InterviewCallKey,
): {
  callUrl: 'set' | 'changed' | 'cleared' | 'unchanged'
  scheduledAt: { before: string | null; after: string | null }
} {
  const callUrl =
    before.callUrl === after.callUrl
      ? 'unchanged'
      : before.callUrl === null
        ? 'set'
        : after.callUrl === null
          ? 'cleared'
          : 'changed'
  return {
    callUrl,
    scheduledAt: {
      before: before.scheduledAt?.toISOString() ?? null,
      after: after.scheduledAt?.toISOString() ?? null,
    },
  }
}

type InterviewWithRelations = Interview & {
  senior: User | null
  hr: User | null
}

@Injectable()
export class InterviewsService {
  constructor(
    private db: DatabaseService,
    private projects: ProjectsService,
    private accessPolicy: InterviewAccessPolicyService,
  ) {}

  private mapInterview(i: InterviewWithRelations): InterviewDto {
    return {
      id: i.id,
      seniorId: i.seniorId,
      seniorName: i.senior?.displayName ?? '',
      hrId: i.hrId ?? null,
      hrName: i.hr?.displayName ?? null,
      companyName: i.companyName,
      vacancyUrl: i.vacancyUrl ?? null,
      callUrl: i.callUrl ?? null,
      scheduledAt: i.scheduledAt ? i.scheduledAt.toISOString() : null,
      resubmitted: Boolean(i.resubmittedAt),
      stage: i.stage,
      notesDomain: (i.notesDomain ?? null) as ItDomain | null,
      notesTechStack: i.notesTechStack ?? null,
      notesTeamSize: i.notesTeamSize ?? null,
      notesBenefits: i.notesBenefits ?? null,
      notesPaymentType: i.notesPaymentType ?? null,
      notesSalaryReview: i.notesSalaryReview ?? null,
      notesCorpTech: i.notesCorpTech ?? null,
      notesGeneral: i.notesGeneral ?? null,
      position: i.position,
      // BIZ-07: surface the linked project id so callers can navigate to it
      // without a separate lookup. Null when the interview has not yet reached HIRED.
      createdProjectId: i.createdProjectId ?? null,
      createdAt: i.createdAt.toISOString(),
      updatedAt: i.updatedAt.toISOString(),
    }
  }

  async findBySenior(
    seniorId: string | undefined,
    currentUser: SessionUser,
  ): Promise<InterviewDto[]> {
    // SENIOR with `all` falls through to his own board below (teamless refusal included);
    // JUNIOR, DROP and unnamed roles fall through to their refusals.
    if (
      seniorId === ALL_SENIOR_BOARDS &&
      (currentUser.role === 'ADMIN' || hasScopedBoards(currentUser.role))
    ) {
      return this.findAllBoards(currentUser)
    }
    // SENIOR can only see their own board
    if (currentUser.role === 'SENIOR') {
      // Drop role - phase 1: teamless SENIORs are blocked at the controller level.
      await this.accessPolicy.assertSeniorHasActiveTeam(currentUser.id)
      seniorId = currentUser.id
    } else if (hasScopedBoards(currentUser.role)) {
      if (!seniorId) throw apiError('INTERVIEW_SENIOR_ID_REQUIRED', HttpStatus.FORBIDDEN)
      const accessibleSeniorIds = await this.accessPolicy.getAccessibleSeniorIds(currentUser)
      if (!accessibleSeniorIds.has(seniorId)) {
        throw apiError('INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS', HttpStatus.FORBIDDEN)
      }
    } else if (currentUser.role === 'JUNIOR') {
      throw apiError('INTERVIEW_JUNIOR_FORBIDDEN', HttpStatus.FORBIDDEN)
    } else if (currentUser.role !== 'ADMIN') {
      // Allowlist, not fall-through: a role the chain does not name (DROP) reads no board.
      throw apiError('FORBIDDEN_INSUFFICIENT_ROLE', HttpStatus.FORBIDDEN)
    } else if (!seniorId) {
      throw apiError('INTERVIEW_SENIOR_ID_REQUIRED', HttpStatus.FORBIDDEN)
    }
    // ADMIN: can query any senior — no check needed

    return this.readBoards(eq(interviews.seniorId, seniorId!))
  }

  /**
   * D1 (interviews redesign): the union of the boards the caller's board selector offers, never more.
   * Every role follows `getBoardSeniors`: ADMIN gets every non-archived SENIOR; HR and MANAGER get
   * `getAccessibleSeniorIds` minus archived seniors (SR-M-1), a subset of what the one-by-one gate
   * admits, so nobody gains a row. An archived senior's board still opens by id, but `all` shows no
   * card of a senior the selector hides.
   * An empty set answers [] with no query: the senior filter is never dropped.
   */
  private async findAllBoards(currentUser: SessionUser): Promise<InterviewDto[]> {
    const seniorIds = (await this.getBoardSeniors(currentUser)).map((s) => s.id)
    if (seniorIds.length === 0) return []
    return this.readBoards(inArray(interviews.seniorId, seniorIds))
  }

  private async readBoards(where: SQL): Promise<InterviewDto[]> {
    // CR2-L-1: `position` is NOT unique. The sourcing queue assigns a new SUBMITTED card
    // `max(position) + 1` read in the same transaction, so two concurrent submits for one senior
    // can land on the same number; `[stage, position]` alone then leaves their order to whatever
    // Postgres happens to return, and two reads of one board can disagree. `created_at` (then `id`,
    // for rows created inside the same millisecond) makes the order total and stable.
    const rows = await this.db.db.query.interviews.findMany({
      where,
      with: { senior: true, hr: true },
      orderBy: [
        asc(interviews.stage),
        asc(interviews.position),
        asc(interviews.createdAt),
        asc(interviews.id),
      ],
    })

    return (rows as InterviewWithRelations[]).map((i) => this.mapInterview(i))
  }

  /** The caller's current role, before any answer about a card or a senior. */
  private async assertCallerMay(write: BoardWrite, currentUser: SessionUser): Promise<void> {
    await this.db.db.transaction((tx) => lockSessionActor(tx, currentUser, [], write.allowed))
  }

  async create(dto: CreateInterviewDto, currentUser: SessionUser): Promise<InterviewDto> {
    await this.assertCallerMay(CREATE_CARD, currentUser)

    let seniorId = dto.seniorId

    if (currentUser.role === 'SENIOR') {
      // Drop role - phase 1: teamless SENIOR cannot create.
      await this.accessPolicy.assertSeniorHasActiveTeam(currentUser.id)
      // SENIOR always creates on their own board
      seniorId = currentUser.id
    } else if (hasScopedBoards(currentUser.role)) {
      // HR: a senior of one of their teams; MANAGER: a senior he reads
      const accessibleSeniorIds = await this.accessPolicy.getAccessibleSeniorIds(currentUser)
      if (!accessibleSeniorIds.has(seniorId)) {
        throw apiError('INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS', HttpStatus.FORBIDDEN)
      }
      await this.accessPolicy.assertManagerOwnsBoard(currentUser, seniorId)
    }
    // ADMIN: no check needed

    const hrId = currentUser.role === 'HR' ? currentUser.id : null

    const insertCard = async (tx: DrizzleTx) => {
      // CR6-L-3: the position is computed under the same board lock `move` takes, so a create
      // racing a move reads the move's committed renumbering instead of a stale column.
      // CR-H-2 / SR-M-R3-1: a MANAGER's senior is locked and re-checked first (`lockBoardForWrite`).
      await lockBoardForWrite(tx, this.accessPolicy, currentUser, seniorId, CREATE_CARD)
      // SO6-2: Position = coalesce(max(position), -1) + 1 for HR_SCREEN cards of this senior.
      // `count()` produces duplicate positions when cards were removed without renumbering.
      const maxResult = await tx
        .select({
          value: sql<number>`coalesce(max(${interviews.position}), -1) + 1`.mapWith(Number),
        })
        .from(interviews)
        .where(and(eq(interviews.seniorId, seniorId), eq(interviews.stage, 'HR_SCREEN')))
      const position = maxResult[0]?.value ?? 0

      const [row] = await tx
        .insert(interviews)
        .values({
          seniorId,
          hrId,
          companyName: dto.companyName,
          vacancyUrl: dto.vacancyUrl ?? null,
          callUrl: dto.callUrl ?? null,
          scheduledAt: dto.scheduledAt ? new Date(dto.scheduledAt) : null,
          stage: 'HR_SCREEN',
          position,
          // Backlog 291: the database clock, which the recording matcher orders against.
          matchKeyChangedAt: sql`now()`,
        })
        .returning()
      // A single-row insert with .returning() always yields exactly one row; the
      // assertion matches the pre-existing style on this call site.
      const createdRow = row!
      if (interviewCallKeyIsSet(createdRow)) {
        await this.auditCallChange(
          tx,
          createdRow.id,
          currentUser,
          { callUrl: null, scheduledAt: null },
          createdRow,
        )
      }
      return createdRow
    }
    const created = await withDeadlockRetry(() => this.db.db.transaction(insertCard))

    const row = (await this.db.db.query.interviews.findFirst({
      where: eq(interviews.id, created.id),
      with: { senior: true, hr: true },
    })) as InterviewWithRelations

    return this.mapInterview(row)
  }

  async update(
    id: string,
    dto: UpdateInterviewDto,
    currentUser: SessionUser,
  ): Promise<InterviewDto> {
    await this.assertCallerMay(CHANGE_CARD, currentUser)
    const interview = (await this.db.db.query.interviews.findFirst({
      where: eq(interviews.id, id),
      with: { senior: true, hr: true },
    })) as InterviewWithRelations | undefined

    if (!interview) throw apiError('INTERVIEW_NOT_FOUND', HttpStatus.NOT_FOUND)

    await this.accessPolicy.assertUpdateAccess(interview, currentUser)

    const updateData: Partial<typeof interviews.$inferInsert> = {
      updatedAt: new Date(),
    }

    if (dto.companyName !== undefined) updateData.companyName = dto.companyName
    if (dto.vacancyUrl !== undefined) updateData.vacancyUrl = dto.vacancyUrl ?? null
    if (dto.callUrl !== undefined) updateData.callUrl = dto.callUrl ?? null
    if (dto.scheduledAt !== undefined) {
      updateData.scheduledAt = dto.scheduledAt ? new Date(dto.scheduledAt) : null
    }
    // Audit (HIGH): stage is NEVER written here — `updateInterviewSchema` no
    // longer carries `stage`, and stage transitions are owned exclusively by
    // `move()` (which holds transition rules + the HIRED side-effect). Any stray
    // `stage` in the payload is already stripped by Zod at the controller.
    if (dto.notesDomain !== undefined) updateData.notesDomain = dto.notesDomain ?? null
    if (dto.notesTechStack !== undefined) updateData.notesTechStack = dto.notesTechStack ?? null
    if (dto.notesTeamSize !== undefined) updateData.notesTeamSize = dto.notesTeamSize ?? null
    if (dto.notesBenefits !== undefined) updateData.notesBenefits = dto.notesBenefits ?? null
    if (dto.notesPaymentType !== undefined)
      updateData.notesPaymentType = dto.notesPaymentType ?? null
    if (dto.notesSalaryReview !== undefined)
      updateData.notesSalaryReview = dto.notesSalaryReview ?? null
    if (dto.notesCorpTech !== undefined) updateData.notesCorpTech = dto.notesCorpTech ?? null
    if (dto.notesGeneral !== undefined) updateData.notesGeneral = dto.notesGeneral ?? null

    const writeCard = async (tx: DrizzleTx) => {
      // CR-H-2 / SR-M-R3-1: a MANAGER's senior, still exclusively his, then the board.
      const lockedCards = await lockBoardForWrite(
        tx,
        this.accessPolicy,
        currentUser,
        interview.seniorId,
        CHANGE_CARD,
      )
      // S19-3: the card was deleted between the read above and the lock: no write, no audit.
      if (!lockedCards.some((card) => card.id === interview.id)) throw interviewNotFound()
      // S19-3: the call key is re-read under the lock; the pre-transaction one may be stale.
      const [before] = await tx
        .select({ callUrl: interviews.callUrl, scheduledAt: interviews.scheduledAt })
        .from(interviews)
        .where(eq(interviews.id, interview.id))
      if (!before) throw interviewNotFound()
      const callChanged =
        (updateData.callUrl !== undefined && updateData.callUrl !== before.callUrl) ||
        (updateData.scheduledAt !== undefined &&
          updateData.scheduledAt?.getTime() !== before.scheduledAt?.getTime())
      // Backlog 291: the database clock, which the recording matcher orders against.
      const data = callChanged ? { ...updateData, matchKeyChangedAt: sql`now()` } : updateData
      await tx.update(interviews).set(data).where(eq(interviews.id, interview.id))
      if (callChanged) {
        await this.auditCallChange(tx, interview.id, currentUser, before, {
          callUrl: updateData.callUrl === undefined ? before.callUrl : updateData.callUrl,
          scheduledAt:
            updateData.scheduledAt === undefined ? before.scheduledAt : updateData.scheduledAt,
        })
      }
    }
    await withDeadlockRetry(() => this.db.db.transaction(writeCard))

    const updated = (await this.db.db.query.interviews.findFirst({
      where: eq(interviews.id, id),
      with: { senior: true, hr: true },
    })) as InterviewWithRelations

    return this.mapInterview(updated)
  }

  /**
   * SR-865-H-1: `callUrl` / `scheduledAt` are the meeting-recorder auto-match key
   * and are user-editable, so every change (including at create) is recorded in the
   * meeting-recorder audit log against the interview.
   *
   * The row says who touched the link and whether they set, changed or cleared it, and gives the
   * time before and after. Never the link (`describeCallKeyChange`).
   */
  private async auditCallChange(
    tx: DrizzleTx,
    interviewId: string,
    actor: SessionUser,
    before: InterviewCallKey,
    after: InterviewCallKey,
  ): Promise<void> {
    await tx.insert(meetingRecorderAuditLog).values({
      action: 'interview-call-changed',
      actorUserId: actor.id,
      interviewId,
      metadata: describeCallKeyChange(before, after),
    })
  }

  async move(id: string, dto: MoveInterviewDto, currentUser: SessionUser): Promise<InterviewDto> {
    await this.assertCallerMay(CHANGE_CARD, currentUser)
    const interview = (await this.db.db.query.interviews.findFirst({
      where: eq(interviews.id, id),
      with: { senior: true, hr: true },
    })) as InterviewWithRelations | undefined

    if (!interview) throw apiError('INTERVIEW_NOT_FOUND', HttpStatus.NOT_FOUND)

    await this.accessPolicy.assertUpdateAccess(interview, currentUser)
    // QA-M-40: the hire dialog's values pass create()'s gates before anything moves.
    if (dto.project) {
      await this.projects.assertMayCreateFromInterview(interview.seniorId, dto.project, currentUser)
    }

    const newStage = dto.stage
    const newPosition = dto.position

    // Audit (HIGH): the stage flip, BOTH position-renormalization loops AND the
    // HIRED → createFromInterview side-effect run in ONE transaction. Previously
    // the stage UPDATE committed before createFromInterview, so a failure there
    // orphaned the interview in HIRED with no project. Threading `tx` everywhere
    // makes the whole transition atomic — any throw rolls the stage back too.
    const moveCard = async (tx: DrizzleTx) => {
      // R5-L-5 / CR6-L-1: serialise every position writer on one senior's board; why the
      // whole board and not the target column is on `lockSeniorBoard`. The stage is re-read
      // under the lock, the pre-transaction one may be stale.
      // CR-H-2 / SR-M-R3-1: a MANAGER's senior row first, then the board; it covers the HIRED seed too.
      const lockedCards = await lockBoardForWrite(
        tx,
        this.accessPolicy,
        currentUser,
        interview.seniorId,
        CHANGE_CARD,
        dto.project !== undefined,
      )
      // SO6-1: compare against interview.id (the row read from DB) rather than the route id as
      // typed, because Postgres matched case-insensitively but returns canonical lowercase uuid.
      const lockedStage = lockedCards.find((card) => card.id === interview.id)?.stage
      // CR6-L-2: the card was deleted between the read above and the lock.
      if (lockedStage === undefined) throw apiError('INTERVIEW_NOT_FOUND', HttpStatus.NOT_FOUND)
      // CR-M-2 (#1746): the dialog's values are for a project this move creates. A card that has
      // one (another hire won, or a stale re-hire) refuses them before anything is written. A card
      // that has none cannot be hired without them: its project would start at rate 0.
      if (newStage === 'HIRED') {
        const [card] = await tx
          .select({ createdProjectId: interviews.createdProjectId })
          .from(interviews)
          .where(eq(interviews.id, interview.id))
        if (dto.project && card?.createdProjectId) {
          throw apiError('INTERVIEW_PROJECT_ALREADY_EXISTS', HttpStatus.CONFLICT)
        }
        if (!dto.project && !card?.createdProjectId) {
          throw apiError('INTERVIEW_HIRE_PROJECT_REQUIRED', HttpStatus.BAD_REQUEST)
        }
      }
      // The value is read from the `stage` enum column itself, so the narrowing is exact.
      const oldStage = lockedStage as Interview['stage']

      // Update this card; its position is written by the new-column renumbering below.
      // Backlog 468: `archivedBy` is set on entering ARCHIVED and cleared on leaving it; a reorder
      // inside ARCHIVED keeps the original archiver. `currentUser.id`, the attribution this
      // service's audit rows use.
      await tx
        .update(interviews)
        .set({
          stage: newStage,
          updatedAt: new Date(),
          ...archivedByChange(oldStage, newStage, currentUser.id),
        })
        .where(eq(interviews.id, interview.id))

      // Renormalize positions in old column (if stage changed)
      const renumbered: string[][] = []
      if (oldStage !== newStage) {
        const cardsInOldColumn = await tx.query.interviews.findMany({
          where: and(
            eq(interviews.seniorId, interview.seniorId),
            eq(interviews.stage, oldStage),
            ne(interviews.id, interview.id),
          ),
          orderBy: [asc(interviews.position), asc(interviews.createdAt), asc(interviews.id)],
        })
        renumbered.push(cardsInOldColumn.map((card) => card.id))
      }

      // Renormalize positions in new column:
      // CR4-M-1 / SPEC-L-1: read the target column excluding the moved card, splice the
      // moved card in at newPosition (clamped to [0, length]), and renumber so the moved
      // card sits at the index it was dropped on and positions are distinct 0..n-1.
      const otherCardsInNewColumn = await tx.query.interviews.findMany({
        where: and(
          eq(interviews.seniorId, interview.seniorId),
          eq(interviews.stage, newStage),
          ne(interviews.id, interview.id),
        ),
        orderBy: [asc(interviews.position), asc(interviews.createdAt), asc(interviews.id)],
      })
      const targetIndex = Math.max(0, Math.min(newPosition, otherCardsInNewColumn.length))
      const reorderedIds = otherCardsInNewColumn.map((card) => card.id)
      reorderedIds.splice(targetIndex, 0, interview.id)
      renumbered.push(reorderedIds)
      // Backlog 370: both columns in one statement (the id sets are disjoint; never empty, the
      // moved card is always in it), under the board lock taken above.
      await tx.execute(positionsUpdate(renumbered))

      const refreshed = (await tx.query.interviews.findFirst({
        where: eq(interviews.id, interview.id),
        with: { senior: true, hr: true },
      })) as InterviewWithRelations

      // BIZ-07: auto-create project when moved to HIRED — idempotent.
      // If `created_project_id` is already set (e.g. HIRED → REJECTED → HIRED),
      // skip project creation and return the existing project id. This prevents
      // duplicate projects and duplicate project_members on re-hire.
      // The unique index `uq_interviews_created_project_id` (WHERE IS NOT NULL)
      // is the DB-level backstop for concurrent races.
      let projectId: string | null = refreshed.createdProjectId ?? null
      if (dto.project && projectId === null) {
        // QA-M-40: decided under the board lock; a linked project is never overwritten.
        const project = await this.projects.createFromInterview(
          refreshed,
          currentUser,
          tx,
          dto.project,
        )
        projectId = project?.id ?? null
        // Persist the linked project id on the interview row so subsequent
        // HIRED transitions are no-ops for project creation.
        if (projectId !== null) {
          await tx
            .update(interviews)
            .set({ createdProjectId: projectId })
            .where(eq(interviews.id, interview.id))
        }
      }

      return { updated: refreshed, createdProjectId: projectId }
    }
    const { updated, createdProjectId } = await withDeadlockRetry(() =>
      this.db.db.transaction(moveCard),
    )

    return { ...this.mapInterview(updated), createdProjectId }
  }

  async remove(id: string, currentUser: SessionUser): Promise<void> {
    // Owner 2026-12-05 (decision (c) on #1593): a MANAGER never deletes a card — refused before
    // any lookup, so every id answers the same 403. HR keeps its scoped delete.
    await this.assertCallerMay(DELETE_CARD, currentUser)

    const interview = await this.db.db.query.interviews.findFirst({
      where: eq(interviews.id, id),
    })
    if (!interview) throw apiError('INTERVIEW_NOT_FOUND', HttpStatus.NOT_FOUND)

    if (hasScopedBoards(currentUser.role)) {
      const accessibleSeniorIds = await this.accessPolicy.getAccessibleSeniorIds(currentUser)
      if (!accessibleSeniorIds.has(interview.seniorId))
        throw outOfBoardError(
          currentUser.role,
          apiError('INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS', HttpStatus.FORBIDDEN),
        )
      await this.accessPolicy.assertManagerOwnsBoard(currentUser, interview.seniorId)
    }

    const deleteCard = async (tx: DrizzleTx) => {
      await lockBoardForWrite(tx, this.accessPolicy, currentUser, interview.seniorId, DELETE_CARD)
      // Backlog 280: the transcripts go with the card. Media objects are removed after
      // commit by RecordingMediaPurgeService.retryPendingPurges (artifacts left `purging`).
      await purgeInterviewRecordingsInTx(tx, id, currentUser.id)
      await tx.delete(interviews).where(eq(interviews.id, id))
    }
    await withDeadlockRetry(() => this.db.db.transaction(deleteCard))
  }

  /** Allow-list mapper — id/displayName/avatar only, never email/techStack/finance. */
  private mapBoardSenior(u: User, canWrite: boolean): BoardSeniorDto {
    return {
      id: u.id,
      displayName: u.displayName,
      avatarUrl: u.avatarUrl ?? null,
      avatarDocumentId: u.avatarDocumentId ?? null,
      canWrite,
    }
  }

  /**
   * Board selector data source — `GET /api/interviews/seniors`
   * (task-hr-drop-team-senior-board).
   *
   * Single source of truth for "whose interview board can the viewer open".
   * Before this method, the /interviews board selector was computed
   * CLIENT-SIDE from `GET /users` × `GET /teams`, which silently diverged
   * from this service's OWN access gate: `TeamsService.findAll` filters out
   * DROP-type teams for an HR caller (an unrelated decision about the
   * team-LIST page), so a SENIOR whose only team was a drop-team fell out of
   * the client's intersection even though `getAccessibleSeniorIds` — the
   * function that actually gates `GET /interviews` — granted that HR access
   * to the board the whole time. HR here reuses that EXACT function, so the
   * selector and the list endpoint can never disagree again.
   *
   *   - ADMIN  — every active (non-archived) SENIOR, mirrors the old
   *              client-side `allSeniors` derivation.
   *   - HR     — `getAccessibleSeniorIds` (same function GET /interviews
   *              gates on): active, non-archived SENIOR members of every
   *              team this HR is itself an ACTIVE member of, regardless of
   *              team type — same archival filter as the ADMIN branch
   *              (SR-M-1; see `notArchived` below).
   *   - SENIOR — themselves only (the selector isn't shown to SENIOR on the
   *              frontend; this exists for symmetry/completeness).
   *   - anyone else — 403 (also enforced by the controller's @Roles guard).
   */
  async getBoardSeniors(currentUser: SessionUser): Promise<BoardSeniorDto[]> {
    if (currentUser.role === 'SENIOR') {
      const self = await this.db.db.query.users.findFirst({
        where: eq(users.id, currentUser.id),
      })
      if (!self) throw new ForbiddenException()
      // the web reads `canWrite` only for a MANAGER; a SENIOR's own write gate stays in `assertUpdateAccess`
      return [this.mapBoardSenior(self, true)]
    }

    /**
     * SR-M-1 (PR #662 round 2): shared "not archived" predicate for the
     * ADMIN and HR branches below. Archiving a SENIOR intentionally leaves
     * `teamMembers.leftAt` untouched for them AND for their team's
     * HR (see `UsersService.archive`'s own docblock — resetting
     * it would break salary accrual for the rest of the team), so
     * `getAccessibleSeniorIds` alone cannot tell an archived senior apart
     * from an active one. The ADMIN branch used to filter `users.archivedAt`
     * from the start; the HR branch used to skip it entirely, so an archived
     * senior — invisible to ADMIN's selector — stayed visible in HR's
     * selector for the exact same request. Both branches below read this ONE
     * local instead of maintaining two copies that can drift apart again.
     */
    const notArchived = isNull(users.archivedAt)

    if (hasScopedBoards(currentUser.role)) {
      const accessibleSeniorIds = [...(await this.accessPolicy.getAccessibleSeniorIds(currentUser))]
      if (accessibleSeniorIds.length === 0) return []
      const rows = await this.db.db.query.users.findMany({
        where: and(inArray(users.id, accessibleSeniorIds), notArchived),
      })
      // HR writes every board in scope; a MANAGER only the exclusively-his ones (one batch).
      const writable = await this.accessPolicy.ownedBoards(
        currentUser,
        rows.map((u) => u.id),
      )
      return rows.map((u) => this.mapBoardSenior(u, writable.has(u.id)))
    }

    if (currentUser.role === 'ADMIN') {
      const rows = await this.db.db.query.users.findMany({
        where: and(eq(users.role, 'SENIOR'), notArchived),
      })
      return rows.map((u) => this.mapBoardSenior(u, true))
    }

    throw new ForbiddenException()
  }

  /**
   * HR dashboard / HR hub KPI snapshot — `GET /api/interviews/hr-summary`.
   *
   * RBAC: HR + ADMIN + MANAGER (his seniors, his projects) ONLY. The ForbiddenException is thrown BEFORE any DB
   * access so no team-scoped recruiting figures ever leak to other roles.
   *
   * KPI (all SQL-aggregated):
   *   - openInterviews  — active-stage cards scoped to accessible seniors.
   *   - hiredThisMonth  — HIRED cards since the start of the current Kyiv month,
   *                       same scope.
   *   - activeProjects  — non-archived projects whose seniorId ∈ accessible
   *                       seniors (HR-scoped count; ADMIN sees all).
   *
   * Team-scope note: for HR with NO accessible seniors all three KPI are 0
   * (short-circuit avoids empty `IN ()` predicate).
   */
  async getHrSummary(currentUser: SessionUser): Promise<HrSummaryDto> {
    if (!hasScopedBoards(currentUser.role) && currentUser.role !== 'ADMIN') {
      throw apiError('INTERVIEW_HR_SUMMARY_FORBIDDEN', HttpStatus.FORBIDDEN)
    }

    // `updated_at` is a real instant, so the bound is Kyiv midnight of the 1st.
    const monthStart = businessMonthWindow(kyivToday().slice(0, 7)).instantStart

    // Terminal stages are excluded from openInterviews (anything not actively in
    // the pipeline). Active = every stage that is NOT one of these.
    const terminalStages = sql`${interviews.stage} not in ('HIRED', 'REJECTED', 'ARCHIVED')`

    // Team-scope predicate. HR → only its accessible seniors' boards; ADMIN →
    // all boards (no scope filter). An HR with no accessible seniors gets 0 for
    // all KPI without issuing an empty `IN ()` predicate.
    // task-project-draft-status: sourced from `visibleProjects` — a DRAFT or
    // REJECTED project must not count toward the "active projects" HR/ADMIN
    // KPI, exactly like an archived one already doesn't.
    let scope: SQL = sql`true`
    let projectScope: SQL | undefined = undefined

    if (hasScopedBoards(currentUser.role)) {
      const accessibleSeniorIds = [...(await this.accessPolicy.getAccessibleSeniorIds(currentUser))]
      if (accessibleSeniorIds.length === 0) {
        return { openInterviews: 0, hiredThisMonth: 0, activeProjects: 0 }
      }
      scope = inArray(interviews.seniorId, accessibleSeniorIds)
      // A MANAGER counts his own projects only (design §5: projects.managerId = me) — a senior he
      // shares with another manager must not bring that manager's projects into his KPI.
      projectScope =
        currentUser.role === 'MANAGER'
          ? eq(visibleProjects.managerId, currentUser.id)
          : inArray(visibleProjects.seniorId, accessibleSeniorIds)
    }

    // Single aggregating pass — conditional COUNT via FILTER (WHERE ...).
    const [row] = await this.db.db
      .select({
        openCount: sql<number>`count(*) filter (where ${terminalStages})`.mapWith(Number),
        hiredThisMonthCount:
          sql<number>`count(*) filter (where ${interviews.stage} = 'HIRED' and ${interviews.updatedAt} >= ${monthStart})`.mapWith(
            Number,
          ),
      })
      .from(interviews)
      .where(scope)

    // Active projects count — status='ACTIVE' + non-archived (via
    // `visibleProjects`), HR-scoped (seniorId ∈ accessible seniors);
    // undefined `projectScope` (ADMIN) means no additional filter.
    const [projectRow] = await this.db.db
      .select({ cnt: count() })
      .from(visibleProjects)
      .where(projectScope)

    return {
      openInterviews: row?.openCount ?? 0,
      hiredThisMonth: row?.hiredThisMonthCount ?? 0,
      activeProjects: projectRow?.cnt ?? 0,
    }
  }
}
