# Cheeky Cheese IT business model

## Concept

**Cheeky Cheese IT** is a reverse recruiting company.

**The essence of the model:** HR finds vacancies on the market → a SENIOR goes through interviews on behalf of the company → a JUNIOR works in their place → finances are distributed among all participants.

## Roles and access rights

| Role        | Description                                              | Can create                                                                                               | Sees                                                                                         |
| ----------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **ADMIN**   | System owner                                             | Everything                                                                                               | All data of all users                                                                        |
| **SENIOR**  | Goes through interviews, manages the project             | Income transactions, payout requests, interview cards and notes                                          | Their own team, projects, interview board and finances                                       |
| **JUNIOR**  | Works on the project                                     | —                                                                                                        | The project where they are an active member (basic data), their own salary                   |
| **HR**      | Finds vacancies, conducts interviews                     | Seniors (each with their team), projects, interview cards                                                | Their own teams + related seniors/drops/projects, their own salary                           |
| **DROP**    | The project's money passes through their payment details | Income transactions, payout requests                                                                     | Their own team, the projects they are the drop of, their own finances                        |
| **MANAGER** | Runs the projects and teams assigned to them             | Teams, users, projects, interview cards, expenses, salaries — inside their own scope (`getManagerScope`) | The teams, projects and people of that scope, the transactions tied to it, their own account |

## Financial flow

```
SENIOR (or the DROP of a drop-project) receives a payment from the client
        ↓
They enter an income transaction into the system (PENDING)
  (date, amount, currency, project, receipt)
        ↓
ADMIN validates or rejects the transaction
        ↓
Status VALIDATED → the SENIOR or DROP who declared it creates a payout request for the company's share
        ↓
The payout request is paid → the income becomes PAID
        ↓
The payer has kept their own share; on a drop-project the company then owes the SENIOR theirs
```

The senior share comes from the project override, else the team override, else the SENIOR's own percent (`resolveSeniorShare`); a new SENIOR gets `DEFAULT_SENIOR_SHARE_PERCENT` unless another value is entered. The JUNIOR's salary is a separate fixed `SALARY` transaction. A project's MANAGER earns `managerSharePercent` of the profit left after the senior and drop shares, project expenses, junior salary and manager-settlement expenses (`managerEarnedSql`); the rest of the profit is the ADMIN's.

## Organizational structure

- A team = one active SENIOR + at least one HR + the JUNIORs of the senior's projects; a drop-team also has one DROP
- A team can have a MANAGER it is assigned to (`teams.managerId`)
- ADMIN is not a member of any team
- A JUNIOR's team follows from the project they work on (its SENIOR's team); a JUNIOR has at most one active project

## Project lifecycle

```
ADMIN/HR/MANAGER creates a project (DRAFT) → assigns a SENIOR
        ↓
The invited SENIOR (and DROP) confirm it → ACTIVE, or REJECTED
        ↓
JUNIOR is added to the project (ADMIN/HR/MANAGER)
        ↓
SENIOR receives payments → ADMIN validates → financial flow
        ↓
The project ends → ADMIN or its MANAGER archives it (it can be restored)
```

## Implemented modules

- ✅ Auth (Google OAuth, JWT)
- ✅ Teams
- ✅ Projects
- ✅ Interviews Kanban
- ✅ Finance — monitoring (Finance tracking)
- ⬜ Knowledge base + Documents (PHASE 6)
- ⬜ Full profile (PHASE 7)
- ⬜ USDT ERC-20 smart contracts (PHASE 8)
- ⬜ Dashboard (PHASE 9)
