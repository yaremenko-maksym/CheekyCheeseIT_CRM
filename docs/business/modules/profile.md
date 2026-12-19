# Module: Profile

## Status: ✅ Implemented

## Implemented

- `/profile` — the user's own profile: avatar, name, contacts, tech stack, language, requisites, notifications
- `/profile/$userId` — another user's profile; the tabs and the edit actions depend on the viewer's role
- Links to profiles from Team/Projects/Interviews cards
- The senior's legend for a client belongs to the project, not to the profile (`apps/api/src/legends`)

## Endpoints

```
GET    /api/users        → list (for dropdowns)
GET    /api/users/:id    → user profile
PATCH  /api/users/me     → update own profile (fields: updateProfileSchema in @crm/shared)
PATCH  /api/users/me/requisites → update own payment requisites
```

## Edge Cases

- The login email is set in the CRM when the account is created; Google sign-in must match it, and the user cannot change it
- SENIOR and ADMIN may save only USDT (ERC-20) requisites
