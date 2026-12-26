import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common'

import {
  addTeamMemberSchema,
  createTeamSchema,
  rotateSeniorSchema,
  type SessionUser,
  updateTeamSchema,
} from '@crm/shared'
import { CurrentUser } from '../auth/current-user.decorator'
import { Roles } from '../common/decorators/roles.decorator'
import { RolesGuard } from '../common/guards/roles.guard'
import { TeamAuditLogService } from './team-audit-log.service'
import { TeamsService } from './teams.service'

// JwtAuthGuard runs globally (AppModule APP_GUARD); RolesGuard remains
// controller-level because it depends on `req.user.role`. Endpoints without
// @Roles(...) are open to any authenticated user (RolesGuard passes when
// ROLES_KEY is empty).
@Controller('teams')
@UseGuards(RolesGuard)
export class TeamsController {
  constructor(
    private readonly teamsService: TeamsService,
    private readonly teamAuditLogService: TeamAuditLogService,
  ) {}

  @Post()
  create(@Body() body: unknown, @CurrentUser() user: SessionUser) {
    const { name, seniorId, hrIds } = createTeamSchema.parse(body)
    return this.teamsService.create(name, seniorId, hrIds, user)
  }

  @Get()
  findAll(@CurrentUser() user: SessionUser, @Query('archived') archivedParam?: string) {
    // round 7 (ut-44): tri-state filter — 'true' / 'all' / default ('active').
    const archived: boolean | 'all' = archivedParam === 'all' ? 'all' : archivedParam === 'true'
    return this.teamsService.findAll(user, { archived })
  }

  /** The HR choice of the "create or choose a team" dialog. Declared before `:id`. */
  @Get('hr-options')
  @Roles('SENIOR')
  hrOptions() {
    return this.teamsService.findHrOptions()
  }

  /** The drop-team choice of the same dialog. Declared before `:id`. */
  @Get('rejoin-options')
  @Roles('SENIOR')
  rejoinOptions(@CurrentUser() user: SessionUser) {
    return this.teamsService.findRejoinOptions(user.id)
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: SessionUser) {
    return this.teamsService.findOne(id, user)
  }

  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() user: SessionUser,
  ) {
    const { name, notes, seniorSharePercentOverride, managerId } = updateTeamSchema.parse(body)
    return this.teamsService.update(id, name, notes, user, {
      seniorSharePercentOverride,
      managerId,
    })
  }

  @Delete(':id')
  @Roles('ADMIN', 'MANAGER')
  archive(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: SessionUser) {
    return this.teamsService.archive(id, user)
  }

  @Post(':id/unarchive')
  @Roles('ADMIN', 'MANAGER')
  unarchive(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: SessionUser) {
    return this.teamsService.unarchive(id, user)
  }

  @Get(':id/archive-impact')
  @Roles('ADMIN', 'MANAGER')
  archiveImpact(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: SessionUser) {
    return this.teamsService.getArchiveImpact(id, user)
  }

  @Get(':id/audit-log')
  @Roles('ADMIN')
  async auditLog(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SessionUser,
    @Query('page') pageParam?: string,
    @Query('limit') limitParam?: string,
  ) {
    // Defense-in-depth: keep the inline ADMIN check even though @Roles('ADMIN')
    // already gates the handler — removing/reordering guards must not regress.
    if (user.role !== 'ADMIN') throw new ForbiddenException()
    const page = Math.max(1, parseInt(pageParam ?? '1', 10))
    const limit = Math.min(100, Math.max(1, parseInt(limitParam ?? '20', 10)))
    const { entries, total } = await this.teamAuditLogService.list(id, page, limit)
    return { entries, total, page, limit }
  }

  @Post(':id/members')
  addMember(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() user: SessionUser,
  ) {
    const { userId } = addTeamMemberSchema.parse(body)
    return this.teamsService.addMember(id, userId, user)
  }

  @Delete(':id/members/:userId')
  removeMember(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @CurrentUser() user: SessionUser,
  ) {
    return this.teamsService.removeMember(id, userId, user)
  }

  /**
   * Drop role - phase 1 (AC5 frontend). HTTP boundary for the
   * `TeamsService.rotateSenior` primitive — replaces the current active
   * senior of a drop-team with a new SENIOR that has no active team
   * membership. The guard admits ADMIN and MANAGER (owner decision
   * 2026-12-23); the service narrows a MANAGER (issue #1615 group 4) to a
   * live team he manages and a senior exclusively his.
   */
  @Post(':id/rotate-senior')
  @Roles('ADMIN', 'MANAGER')
  rotateSenior(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() user: SessionUser,
  ) {
    const { newSeniorId } = rotateSeniorSchema.parse(body)
    return this.teamsService.rotateSenior(id, newSeniorId, user)
  }
}
