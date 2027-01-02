# Module: Projects

## Status: ✅ Implemented (PHASE 3)

## Business logic

### What a project is

A CHEEKY CHEESE IT contract with a client company. Contains: company, domain, SENIOR, JUNIOR(s), optional DROP and MANAGER, rate, currency, status (DRAFT/ACTIVE/REJECTED).

**Critical rule:** at most 1 active JUNIOR per project — a hard constraint, enforced on the backend AND in the UI.

### Lifecycle

```
ADMIN/HR/MANAGER create a project (status DRAFT)
→ the invited SENIOR (and DROP) confirm it (ACTIVE) or reject it (REJECTED)
→ add a JUNIOR → SENIOR works → transactions → financial flow
→ The project ends: ADMIN or its MANAGER archives it (archivedAt); it can be restored
```

### RBAC — visibility

| Role    | Sees                                                                       |
| ------- | -------------------------------------------------------------------------- |
| ADMIN   | All projects                                                               |
| SENIOR  | Their own projects (seniorId = user.id)                                    |
| HR      | Projects whose SENIOR or DROP is in one of their teams (`hrCoversProject`) |
| JUNIOR  | Projects where they are an active member (leftAt IS NULL)                  |
| DROP    | Projects they are the drop of (dropId = user.id)                           |
| MANAGER | Projects assigned to them (managerId = user.id)                            |

### What is hidden inside a project

`GET /api/projects` and `GET /api/projects/:id` return the same object to every role and blank fields by viewer (`project-map.util.ts`).

- **JUNIOR** never learns who the SENIOR is or that a DROP exists. They see the persona from the project's legend in place of the senior. Rate, currency, shares, payment type, salary review, internal notes and the member list are blank. `benefits` stays visible.
- **SENIOR** gets the DROP's id and percent, without the name.
- **DROP** does not get the rate, the internal notes or the members' emails.

A new JUNIOR screen that reuses a management response must list the fields it allows. A list of fields to hide misses the next field somebody adds.

## DB tables

The `projects` and `project_members` tables are defined in `apps/api/src/database/schema`. A member who left keeps the row with `leftAt` set; an archived project keeps the row with `archivedAt` set.

## Endpoints

```
GET    /api/projects                         → list (RBAC filtered)
POST   /api/projects                         → create (ADMIN, HR, MANAGER)
PATCH  /api/projects/:id                     → edit (ADMIN, HR and MANAGER in their scope)
DELETE /api/projects/:id                     → archive (ADMIN, MANAGER of the project)
POST   /api/projects/:id/unarchive           → restore (ADMIN, MANAGER of the project)
POST   /api/projects/:id/members             → add a JUNIOR or HR (ADMIN, HR and MANAGER in their scope)
DELETE /api/projects/:id/members/:userId     → remove a member, leftAt = now (same roles)
```
