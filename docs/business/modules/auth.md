# Module: Auth (Authorization)

## Status: ✅ Implemented (PHASE 1)

## Business logic

### Google SSO Only

The only way to sign in is Google OAuth. Access is only for company employees: if the email is not in the `users` table → 403 + redirect `/login?error=unauthorized`.

### JWT in an HttpOnly Cookie

- Lifetime: 7 days
- Cookie: HttpOnly, Secure, SameSite=Strict
- Payload: `SessionUser` (id, email, displayName, avatar, role)
- Signed via `@nestjs/jwt`

### CSRF Protection

- A random `state` parameter on the OAuth redirect
- Stored in the signed cookie `oauth_state`, TTL 600 sec
- Verified on the callback

### Signing in as another user

An ADMIN can open the CRM as an employee, but cannot give that employee's consent. The API answers 403 to accepting the terms, signing a contract or an invoice, creating a payout request, changing notification preferences, and deciding on a project or a share change. It writes each refusal to `user_audit_log` (`denyUnderImpersonation`). A new action that records a person's own decision needs the same check.

## Endpoints

```
GET /api/auth/google           → redirect to Google
GET /api/auth/google/callback  → callback handling
GET /api/auth/me               → current user (requires JWT)
POST /api/auth/logout          → clear cookie
```

## Roles

The role is set in the `users` table when the user is created: `POST /api/users` (ADMIN, HR, MANAGER), `POST /api/users/drops` for a DROP, or the local seed script. An HR can create only a SENIOR, a MANAGER only `MANAGER_CREATABLE_ROLES`, and nobody can create an ADMIN (`ADMIN_CREATION_FORBIDDEN`). Available: `ADMIN | SENIOR | JUNIOR | HR | DROP | MANAGER`.

## Frontend

- Login: `/login` — a Google SSO button, errors: `?error=unauthorized|google_error|invalid_state`
- AuthContext: the `useAuth()` hook, `staleTime: 5 min`
- Protection: `routes/_authenticated/route.tsx` — redirect to `/login` if not authenticated
- A skeleton while the auth state loads

## Edge Cases

- Email not in the DB → redirect `/login?error=unauthorized` (403)
- Google OAuth timeout → `google_error`
- Expired JWT (7 days) → redirect to login
- Invalid `state` → `invalid_state`
