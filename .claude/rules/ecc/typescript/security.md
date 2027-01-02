---
paths:
  - '**/*.ts'
  - '**/*.tsx'
  - '**/*.js'
  - '**/*.jsx'
---

# TypeScript/JavaScript Security

> This file extends [common/security.md](../common/security.md) with TypeScript/JavaScript specific content.

## Secret Management

```typescript
// NEVER: Hardcoded secrets
const apiKey = 'sk-proj-xxxxx'

// ALWAYS: Environment variables
const apiKey = process.env.OPENAI_API_KEY

if (!apiKey) {
  throw new Error('OPENAI_API_KEY not configured')
}
```

## Logging a caught error

A log line about a caught error names its class and a known code. It never carries `err.message`, `detail`,
`params` or the error object: a storage, driver or provider message can quote an object key, a row or an address.

- Any error → `errorName(err)` (`apps/api/src/common/error-name.ts`)
- A database error that needs its table or constraint → `describeDbError(err)` (`apps/api/src/database/pg-errors.ts`)
- A mail provider error → `safeErrorReason(err)` (`apps/api/src/contact/mailer-retry.util.ts`)

The telemetry store keeps the message of a 5xx. `telemetry-exception.filter.ts` removes the parameters of a database
error, and `sanitizeText` removes only what has a known shape: tokens, passwords, cookies, e-mail addresses. A name,
an amount or an object key in another error's message is stored, so never put such a value into a message you throw.

## Endpoint throttles

Put every per-endpoint throttle, for reads and writes, on `RelaxableThrottle` or one of its wrappers in
`apps/api/src/config/throttle-decorators.ts`. CI sets `THROTTLE_RELAXED=true` for E2E, and an inline
`@Throttle({ ... })` ignores it, so a suite that calls the endpoint often gets HTTP 429. Production always
applies the strict limit. `throttle-decorators.spec.ts` fails when a controller uses `@Throttle` directly.

## Agent Support

- Use **security-reviewer** skill for comprehensive security audits
