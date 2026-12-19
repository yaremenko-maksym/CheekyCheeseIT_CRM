# User Stories

## Auth

- As a **user**, I want to sign in via Google SSO, so that I don't have to create a separate account
- As a **user**, I want to see a clear error if my email is not registered, so that I understand why I can't sign in
- As a **user**, I want my data to be protected by an HttpOnly cookie, so that the token can't be stolen via XSS

## Teams

- As an **ADMIN/MANAGER**, I want to create a senior together with their team and assign HR, so that I can structure the company
- As an **HR**, I want to see only my own teams, so that I don't get confused by other people's data
- As an **HR**, I want to add juniors and other HRs to my team and leave it when another HR stays, so that I can manage the roster
- As an **HR**, I want to create a SENIOR with their own team, so that I can start working with a new senior
- As a **SENIOR/HR/DROP/MANAGER**, I want to see my team's roster, so that I know who I work with
- ✅ As a **SENIOR/DROP**, I want to land directly on my team's page without extra clicks, so that I can quickly see the roster
- ✅ As an **ADMIN/HR/MANAGER**, I want to see team cards with participant avatars and the number of projects, so that I can quickly assess the roster

## Projects

- As an **ADMIN/HR/MANAGER**, I want to create projects specifying the senior and the rate, so that I can record agreements with clients
- As a **SENIOR**, I want to see only my own projects, so that I'm not distracted by other people's
- As a **JUNIOR**, I want to see the projects I participate in, so that I know where to work
- As an **ADMIN**, I want to see all projects, so that I can track finances for each
- As a **MANAGER**, I want to see the projects assigned to me, so that I can run them and their finances

## Interviews

- As an **HR**, I want to create interview cards for seniors and see them on the kanban board, so that I can track progress
- As an **HR**, I want to move cards between stages via drag-and-drop or buttons, so that I can update the interview status
- As a **SENIOR**, I want to see only my own interview board, so that I don't see colleagues' data
- As a **SENIOR**, I want to fill in notes after each stage, so that I can record information about the company

## Finance

- As a **SENIOR/DROP**, I want to enter transactions with a receipt attached, so that I can confirm receipt of payment
- As an **ADMIN**, I want to validate or reject transactions, so that I can control the financial flow
- As a **SENIOR/DROP**, I want to see the status of my transactions (pending/validated/paid), so that I understand when I can pay the company's share
- As an **ADMIN**, I want to see all transactions of all seniors, so that I have the full financial picture
- As a **MANAGER**, I want to see the transactions of my projects and teams, so that I can pay salaries and expenses in my scope

## Profile

- As **any user**, I want to edit my phone and Telegram, so that colleagues can contact me
- As an **ADMIN, HR or MANAGER**, I want to view the profiles of people in my scope, so that I can find their contacts (a SENIOR and a DROP open only their own profile; a JUNIOR also opens the legend of their project's SENIOR or DROP, without contacts)
