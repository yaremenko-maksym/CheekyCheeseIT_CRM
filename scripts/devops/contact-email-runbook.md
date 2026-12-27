# Contact-email env — runbook (task-infra-contact-email-env)

> **Scope:** forwarding env variables needed by the public landing form
> (`POST /api/public/contact`, implementation — parallel branch
> `feature/landing-contact-form`, sends email to all ADMINs via Resend
> HTTP API). This infra-PR (`infra/contact-email-env`) sets up the infrastructure
> BEFORE the feature branch merges — same order as telemetry (T3 earlier
> T1, see `scripts/devops/telemetry-digest-runbook.md` §1) — so as not to
> repeat the incident "code arrived, infra step missing" (vacancy i18n DDL,
> 2026-07-25).

---

## 1. Variables — names, where from, where to

| Variable               | Type                            | Value / from                                                                | Where it is forwarded                                                                                                                                                                                                                                                        |
| ---------------------- | ------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RESEND_API_KEY`       | GitHub secret (already created) | Resend Dashboard → API Keys                                                 | `deploy.yml` write-env → `/opt/crm/.env.production` (API runtime)                                                                                                                                                                                                            |
| `CONTACT_FROM_EMAIL`   | Constant (NOT a secret)         | `noreply@cheekycheese.tech` — domain verified in Resend, mailbox not needed | `deploy.yml` write-env → `/opt/crm/.env.production` (API runtime)                                                                                                                                                                                                            |
| `CONTACT_PUBLIC_EMAIL` | Constant (NOT a secret)         | `hr@cheekycheese.tech` — backup contact channel the landing shows the user  | `deploy.yml` write-env → `/opt/crm/.env.production` (API runtime); ALSO build-arg `VITE_CONTACT_PUBLIC_EMAIL` in `nginx/Dockerfile` (landing-builder stage) — in case the landing needs to bake the value into static at build time, not read it from the backend at runtime |

**Why `CONTACT_FROM_EMAIL`/`CONTACT_PUBLIC_EMAIL` are not secrets:** these are public company email addresses (similarly `PRERENDER_API_ORIGIN=https://cheekycheese.tech` or `VITE_API_URL=/api` — existing constants directly in `deploy.yml`), not carrying sensitive values. Hardcoded literally in workflow/Dockerfile — changing the value = a normal PR with an explicit diff, not a hidden secret edit.

## 2. `RESEND_API_KEY` — optional, NOT fail-loud (important difference from TURNSTILE)

The `deploy.yml` write-env job has two different patterns for secrets:

- **Fail-loud** (`TURNSTILE_SECRET_KEY`, `TELEMETRY_DIGEST_TOKEN`, `TELEMETRY_SESSION_SALT`) — API crashes in a crash-loop on boot without them (`env.ts` `refine()`), so the deploy stops with an explicit `ERROR` + `exit 1` BEFORE build/pull.
- **Optional, no-op** (`GOOGLE_INDEXING_SA_*`, `PUBLIC_LANDING_ORIGIN`) — the service works without them in no-op mode.

`RESEND_API_KEY` — **the second pattern**: per the task brief the API starts normally without it, the `POST /api/public/contact` endpoint just returns 503 instead of sending email. **NOT** `exit 1` if the secret is empty.

The only difference from `GOOGLE_INDEXING_SA_*`: that secret may be absent indefinitely (the owner creates it later, at will), while `RESEND_API_KEY` **was already created by the owner in advance** (verified at the time of this PR — `gh secret list` shows `RESEND_API_KEY`). So an empty value here is not "not set up yet", but unexpected drift (the secret was accidentally cleared/renamed). write-env prints `::warning::` in the deploy log in this case — the deploy continues anyway (not fail-loud), but the fact is visible in the logs, not silently swallowed.

Like `GOOGLE_INDEXING_SA_*`, the value in `.env.production` is written **conditionally** (`if [ -n "$RESEND_API_KEY" ]`) — an empty string is NOT written as `RESEND_API_KEY=`, to avoid running into the difference between "not set" and "set as an empty string" for the stricter Zod validator on the API side (the same trick already described in `deploy.yml` for `GOOGLE_INDEXING_SA_EMAIL`).

## 3. Changing domain / key

- **Changing the `CONTACT_FROM_EMAIL` address (e.g. a different sending subdomain):**
  1. Make sure the new domain is verified in Resend (Dashboard → Domains → SPF/DKIM/DMARC DNS records added and confirmed).
  2. Update the constant in `deploy.yml` write-env (heredoc `NODE_ENV=production` / `API_PORT=3001` block) — explicit PR, diff visible in review.
  3. Deploy — the next `deploy.yml` run picks up the new value.
- **Changing `CONTACT_PUBLIC_EMAIL`:** likewise — update the constant in `deploy.yml` write-env AND (if the landing feature actually reads `VITE_CONTACT_PUBLIC_EMAIL` at build time, see §1) the build-arg in the block "Build & push nginx image" of the same workflow. Keep both places in sync manually — intentionally constants, not a single source of truth (see §1 "why not secrets").
- **Rotating `RESEND_API_KEY`:**
  1. Generate a new key in Resend Dashboard → API Keys.
  2. Update the value of the existing secret (GitHub → Settings → Secrets and variables → Actions → `RESEND_API_KEY` → Update).
  3. Revoke the old key in Resend Dashboard.
  4. The next deploy picks up the new value automatically — no additional actions required (the key is forwarded via SSH env in the write-env job on every run, not cached on the VPS).

## 4. How to verify delivery (smoke)

After `feature/landing-contact-form` merges and deploys:

1. Send a test request through the public form on the landing (or directly):
   ```bash
   curl -i -X POST https://cheekycheese.tech/api/public/contact \
     -H 'Content-Type: application/json' \
     -d '{"name":"Smoke Test","email":"smoke@example.com","message":"ping"}'
   ```
2. Expected result with correctly configured `RESEND_API_KEY`: `200`/`201` and the email arrives at all ADMIN addresses within a minute.
3. If `RESEND_API_KEY` is empty/invalid: the endpoint responds `503` (not 500) — expected no-op behavior, not a bug. Check `::warning::` in the log of the last `deploy.yml` run (`gh run view <id> --log | grep RESEND_API_KEY`).
4. Check that the email really arrives with `From: noreply@cheekycheese.tech` and that `Reply-To` points to the requester's email (not `noreply@`) — so ADMIN can reply straight from the mail client.
5. Check in Resend Dashboard → Logs that the delivery event is logged without errors (bounce/domain-not-verified and the like).

## 5. Related files

- Workflow (build-arg + write-env): `.github/workflows/deploy.yml`
- `nginx/Dockerfile` — landing-builder stage, `ARG VITE_CONTACT_PUBLIC_EMAIL`
- Feature branch (backend, parallel): `feature/landing-contact-form` — `POST /api/public/contact`
- This infra-PR: `infra/contact-email-env`
