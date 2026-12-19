# Module: Teams

## Status: ✅ Implemented (PHASE 2)

## Business logic

### Team structure

- One active SENIOR + HR(s) + JUNIOR (a derived state); a drop-team also has one DROP
- A JUNIOR in a team is **derived**: taken from `project_members` WHERE `leftAt IS NULL` AND `project.seniorId` = the team's senior
- A team can be assigned to a MANAGER (`teams.managerId`); this, not a roster row, gives the MANAGER access
- ADMIN is excluded from all teams (manages, but is not a member)

### Deletion protection

- Cannot be removed from a team: the SENIOR (rotate the senior or archive the team), the last HR

### RBAC

"Own" means: for an HR, a team they are an active member of; for a MANAGER, a team assigned to them.

| Action              | ADMIN    | SENIOR   | JUNIOR        | HR          | DROP     | MANAGER     |
| ------------------- | -------- | -------- | ------------- | ----------- | -------- | ----------- |
| Create a team       | ✅       | ❌       | ❌            | ❌ (note 1) | ❌       | ✅          |
| Edit                | ✅       | ❌       | ❌            | ✅ (own)    | ❌       | ✅ (own)    |
| Archive / restore   | ✅       | ❌       | ❌            | ❌          | ❌       | ✅ (own)    |
| Add/remove a member | ✅       | ❌       | ❌            | ✅ (note 2) | ❌       | ✅ (note 3) |
| View                | ✅ (all) | ✅ (own) | API only, own | ✅ (own)    | ✅ (own) | ✅ (own)    |

1. An HR gets a team by creating a SENIOR: the server creates the senior's team with them.
2. In their own teams. They add only a JUNIOR or an HR (`TEAM_ADD_SENIOR_ADMIN_ONLY`, `TEAM_ADD_DROP_ADMIN_ONLY`).
3. In their own teams. They add only people exclusively theirs (`MANAGER_USER_NOT_EXCLUSIVE`).

Nobody can remove a SENIOR (`TEAM_CANNOT_REMOVE_SENIOR`) or the last HR (`HR_REQUIRED_MINIMUM_ONE`).

Only ADMIN adds or removes a MANAGER as a member, and that row gives the MANAGER no access.

## DB tables

The `teams` and `team_members` tables are defined in `apps/api/src/database/schema`. Who may be stored as a member is `MEMBER_TARGET_ROLES`: SENIOR, JUNIOR, HR, DROP, MANAGER. The roster shows juniors from `project_members`, not from `team_members`. A member who left keeps the row with `leftAt` set.

### Filtering the JUNIORs of the roster

Every viewer gets the non-JUNIOR members. The JUNIORs in `members[]` depend on the viewer (`mapTeam`):

- ADMIN, HR: all of the senior's juniors
- MANAGER: only those active on the projects assigned to them
- JUNIOR: only themselves; the contacts of the SENIOR, DROP and MANAGER are masked
- SENIOR: none

A drop-team (`mapDropTeam`) lists no JUNIORs for anyone.

### SENIOR/DROP — auto-redirect

- If `GET /api/teams` returns exactly one team to a SENIOR or DROP, the frontend redirects to `/team/$teamId`
- ADMIN, HR, MANAGER stay on the list page
- A JUNIOR has no access to `/team` (`ROUTE_ACCESS`)

## UI

- **Team list** (`/team`): cards with the avatars of the first 4 participants + "+N", the number of active projects, a hover effect → a click opens `/team/$teamId`
- **Detail page** (`/team/$teamId`): the name + creation date, a list of participants with avatar/name/role, "Add" (ADMIN and an HR of the team) and "Remove" (ADMIN for any other member, an HR only for their own row; never on the SENIOR, a JUNIOR or the last HR, so an HR removes other members through the API only), archive and restore (ADMIN, MANAGER), rotate the senior of a drop-team (ADMIN, HR of the team, its MANAGER)

## Endpoints

```
GET    /api/teams                       → list (ADMIN: all, every other role: own)
POST   /api/teams                       → create (ADMIN, MANAGER)
PATCH  /api/teams/:id                   → edit (ADMIN, HR of the team, its MANAGER)
DELETE /api/teams/:id                   → archive (ADMIN, its MANAGER)
POST   /api/teams/:id/unarchive         → restore (ADMIN, its MANAGER)
GET    /api/teams/:id                   → team details (ADMIN, or a role with access to the team)
GET    /api/users                       → users for select
POST   /api/teams/:id/members           → add a participant (ADMIN, HR of the team, its MANAGER)
DELETE /api/teams/:id/members/:userId   → remove a participant (same roles)
POST   /api/teams/:id/rotate-senior     → replace the senior of a drop-team (ADMIN, HR of the team, its MANAGER)
```
