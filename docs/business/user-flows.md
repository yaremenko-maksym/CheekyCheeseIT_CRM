# User Flows

## How to read this file

Each flow is a step-by-step scenario for a specific role. The QA agent uses it as a basis for testing. The AutoTest agent generates tests from it.

---

## Auth

### Flow: Google SSO Login

**Role:** Any

1. The user opens `/login`
2. Clicks "Sign in with Google"
3. Redirect to `GET /api/auth/google` → Google OAuth
4. Google returns to `GET /api/auth/google/callback`
5. The server checks the email in the `users` table
   - Email exists → JWT cookie → redirect to `/`
   - Email does not exist → redirect to `/login?error=unauthorized`
6. `/` — shows the dashboard; JUNIOR and MANAGER land on their role home instead (`ROLE_HOME`: `/project`, `/profile`)

### Flow: Logout

1. The user clicks "Sign out" in the header dropdown
2. Request `POST /api/auth/logout`
3. The cookie is cleared → redirect to `/login`

### Flow: Direct access to a protected page without a session

1. The user opens any workspace page, for example `/projects`
2. `routes/_authenticated/route.tsx` checks the auth state
3. If not authenticated → redirect `/login`

---

## Teams

### Flow: A team is created together with its SENIOR

1. ADMIN creates a SENIOR on `/users`; HR and MANAGER do it from `/team`
2. The server creates the user and, unless the SENIOR joins an existing drop-team, a new team with the SENIOR and the chosen HRs as members
3. The team appears in the list of everyone whose scope covers it

`POST /api/teams` (ADMIN, MANAGER) creates a team directly, but no page of the web app calls it.

### Flow: HR manages the team roster

1. HR sees only their own teams
2. Can add a JUNIOR or an HR to the team
3. CANNOT add a SENIOR or a DROP (`TEAM_ADD_SENIOR_ADMIN_ONLY`, `TEAM_ADD_DROP_ADMIN_ONLY`)
4. CANNOT remove the SENIOR (`TEAM_CANNOT_REMOVE_SENIOR`)
5. CANNOT remove the last HR, themselves included (`HR_REQUIRED_MINIMUM_ONE`)
6. CANNOT see/edit other teams

### Flow: SENIOR/DROP opens their team

1. A SENIOR or DROP goes to `/team`
2. Request `GET /api/teams` returns their own teams
3. If there is exactly one, the frontend automatically redirects to `/team/$teamId`
4. On the detail page they see the participants except JUNIORs (read-only)

A JUNIOR has no access to `/team` (`ROUTE_ACCESS`). `GET /api/teams/:id` still answers a JUNIOR of that team, without the other JUNIORs (server-side filtering).

### Flow: Viewing the team detail page

1. ADMIN/HR/MANAGER click a team card in the list
2. `/team/$teamId` opens
3. The roster is shown (avatar, name, role badge) + the team creation date
4. ADMIN and an HR of that team see "Add". "Remove" is shown to ADMIN for any other member, and to an HR only on their own row; it is never shown on the SENIOR, a JUNIOR or the last HR. Wider removals are API only

---

## Projects

### Flow: ADMIN/HR/MANAGER creates a project

1. Go to `/projects`
2. The "Create project" button
3. Form: name, client company, domain, start date, SENIOR, rate, currency
4. Create → a project with status `DRAFT`
5. The invited SENIOR (and the DROP of a drop-project) confirm it → `ACTIVE`; a rejection → `REJECTED`

### Flow: Add a JUNIOR to a project

1. ADMIN/HR/MANAGER opens the project
2. The "Add participant" button
3. Select a user with the JUNIOR role (at most one active JUNIOR per project)
4. The JUNIOR now sees the project on `/project`

### Flow: Archive a project

1. ADMIN, or the MANAGER of the project, archives it from the project page
2. Confirmation
3. The project gets `archivedAt`; its status does not change
4. The project stays in the archive and can be restored (`POST /api/projects/:id/unarchive`)

---

## Interviews Kanban (Interviews)

### Flow: HR creates an interview card

1. HR on `/interviews` selects a senior's board (`?seniorId=uuid`)
2. The "Create interview" button
3. Form: company, vacancy link, call link
4. The card appears in the `HR_SCREEN` column

### Flow: Advancing a card (DnD or button)

1. HR/SENIOR drags the card to the next column
   **OR** opens the dialog → the "Move →" button
2. Stages: `SUBMITTED` (new cards only from the vacancy queue) → `HR_SCREEN` → `ENGLISH_CHECK` → `TECH_INTERVIEW` → `FINAL_INTERVIEW` → `CLIENT_INTERVIEW` → `OFFER_RECEIVED`
3. Terminal: `HIRED`, `REJECTED`, `ARCHIVED`

### Flow: SENIOR fills in data after the interview

1. The SENIOR opens the card
2. In the notes form enters: domain, technologies, technique, team composition, benefits, payment type
3. Saves the notes (does not change the stage)

---

## Finance

### Flow: SENIOR/DROP enters a transaction

1. The SENIOR (or the DROP, for a drop-project) on `/finance`
2. The "Add transaction" button
3. Form: project, date, amount, currency, upload a receipt (file)
4. The transaction is created with status `PENDING`

### Flow: ADMIN validates a transaction

1. The ADMIN sees all transactions, including those with status `PENDING`
2. Opens a transaction → views the receipt
3. The "Validate" button → status `VALIDATED`
   OR "Reject" → status `REJECTED` + reason

The row button appears on `SENIOR_INCOME` only. `PATCH /api/transactions/:id/validate` accepts `DROP_INCOME` too, and the open dialog moves on to pending `DROP_INCOME` rows.

### Flow: SENIOR/DROP pays the company's share

1. Once their income is `VALIDATED`, the SENIOR or DROP can create a payout request for it
2. Creating it (`POST /api/payout-requests`) moves the linked income to `PENDING_PAYMENT`
3. After the payment is confirmed → `PAID`

---

## Profile

### Flow: Editing your own profile

1. The user on `/profile`
2. Edits: phone, Telegram
3. Saves → the data is updated

### Flow: Viewing another user's profile

1. A click on a user's name in a Team / Project / Interview
2. `/profile/$userId` opens; a JUNIOR is sent back to their own `/profile`
3. Read-only (not their own page)
