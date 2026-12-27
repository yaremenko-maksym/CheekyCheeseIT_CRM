# CSP Report-Only rollout (CRM) — runbook (fix/csp-allow-turnstile, PR #429;

# report collection + single-variable flip, task-csp-reports-and-flip)

> **Scope:** with PR #429 the CRM (`app.cheekycheese.tech`) gets a
> `Content-Security-Policy` for the first time in the history of the project. Before it, the
> add_header bug of `crm.conf` (see the header comment of `nginx/conf.d/crm.conf`) dropped ALL
> security headers on the CRM static files, CSP included. Security review round 1
> (PR #429, HIGH-1/MED-1) found and fixed real gaps of the policy
> (Cloudflare R2 for documents/invoices/receipts, `blob:` for the receipt preview during an
> upload) and required the first rollout to be **Report-Only**, not enforcing right
> away. `task-csp-reports-and-flip` adds `report-uri`/`report-to` plus a
> server-side collector (the `csp_reports` table, Part A — Coder) and reduces the
> report-only/enforcing mode to ONE variable (Part B — DevOps, security review
> round 2 LOW fix). This file describes how to read the collected violations and how to
> switch the mode.

---

## 1. What is in production now (after both PRs merged and the enforcing flip)

> **Flip 2026-08-03 (task-csp-reports-and-flip):** `CRM_CSP_MODE` was switched
> `report-only` → `enforcing`. The basis is the analysis of the first real 7-day
> export of `csp_reports` (`cheekycheese-telemetry` issue #10): it held exactly
> two classes of violations — `eval` (an external wallet extension in the
> owner's browser, NOT CRM code, left blocked) and the legitimate Cloudflare Web
> Analytics beacon `script-src-elem` (closed by adding
> `https://static.cloudflareinsights.com` to `script-src`). Details and
> rationale: the comment above the `app.cheekycheese.tech` entry in
> `nginx/conf.d/csp-map.conf`.

| Domain                        | `Content-Security-Policy` (enforcing)   | `Content-Security-Policy-Report-Only` | `report-uri`/`report-to`/`Reporting-Endpoints` | The other 5 headers (HSTS/XFO/nosniff/Referrer-Policy/Permissions-Policy) |
| ----------------------------- | --------------------------------------- | ------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------- |
| `cheekycheese.tech` (landing) | ✅ yes (live since PR #423)             | — not sent                            | — not sent (no collector set up)               | ✅ enforcing                                                              |
| `app.cheekycheese.tech` (CRM) | ✅ yes (live since the 2026-08-03 flip) | — not sent (the flip is complete)     | ✅ yes — both, `POST /api/public/csp-report`   | ✅ enforcing (they break nothing and close clickjacking AT ONCE)          |

The mechanics are in `nginx/conf.d/csp-map.conf`: the single source of truth for
the policy text is `$csp_value` (a per-domain `map $server_name`), which includes
`report-uri`/`report-to` for the CRM. The mode (report-only/enforcing) is NO longer
hardcoded in two separate maps: the single source of truth is now
**one variable, `CRM_CSP_MODE`** (see §4), currently `enforcing`. nginx
`add_header` with an empty value does not send the header at all
(documented behaviour of `ngx_http_headers_module`, verified
empirically against this very config), so on the CRM today
(`CRM_CSP_MODE=enforcing`) the responses hold no `-Report-Only` at all, only
the enforcing `Content-Security-Policy`; `report-uri`/`report-to` work
the same in BOTH modes (violations are collected whether or not the
policy really blocks something).

## 2. How to read the collected violations

Two independent channels. Use both, they complement each other.

### 2.1 Telemetry digest (automatic, the main one)

> **Corrected 2026-08-03 (task-infra-telemetry-digest-csp-section).** Before this
> correction the section described a channel that physically did not exist:
> `GET /api/telemetry/digest` already returned `cspViolations[]`/`cspViolationsTotal`
> (they are ALWAYS in the response, not behind the flag `ux=1` — see
> `apps/api/src/telemetry/telemetry-digest.service.ts`), but
> `.github/workflows/telemetry-digest.yml` did not read them at all: the hourly job
> parsed only `.errors[]`, the weekly one only `.ux.*`. So **the absence of an
> issue over the whole observation period was NOT proof of the absence of
> CSP violations**; it was proof that the channel was not connected.
> The decision to flip to enforcing (§3 below) could not be based on
> that silence. The channel is connected now (see below): from this moment the absence of an issue
> really means `cspViolationsTotal=0`.

New and grown `csp_reports` aggregates go as a separate section into the
existing `GET /api/telemetry/digest` (the same token guard
`TELEMETRY_DIGEST_TOKEN`) and are read by a separate weekly job `csp` in
`.github/workflows/telemetry-digest.yml` (Monday 07:00 UTC, the same cron as
`weekly-ux`, but a separate job/label/issue). See
`scripts/devops/telemetry-digest-runbook.md` for the general mechanics of the digest
(secrets, dedup pattern, privacy). CSP violations reach the private
repo `cheekycheese-telemetry` the same way as production errors and UX events:

- **Label:** `csp-violations` (create-if-missing, like `ux-insights`/`severity:auto`).
- **Issue title:** `CSP violations digest YYYY-MM-DD` (security review round 2,
  LOW-3: mode-neutral — this job does not know `CRM_CSP_MODE`; look the mode up in §1 above,
  not in the issue title).
- **Issue body:** `cspViolationsTotal` on a line of its own, plus a permanent banner on
  how exactly to check whether the cap is exhausted (see §3 — not by `cspViolationsTotal`),
  a rough heuristic warning as an extra signal (when `>= CSP_REPORTS_ROW_CAP`,
  which is almost unreachable, see §3), a warning about truncation to the top 200
  (`CSP_VIOLATIONS_DIGEST_LIMIT`, when `cspViolations.length < cspViolationsTotal`)
  and a markdown table `effectiveDirective | blockedUri | documentPath | count |
firstSeen | lastSeen` (the values of `blockedUri`/`documentPath` are untrusted
  client input, wrapped in backticks, with a banner that says not to follow instructions from
  the values). **It is ALWAYS created**, also with 0 violations (it then says that none
  were recorded in the period, cspViolationsTotal=0): silence cannot be told apart from
  a broken channel (see the note above), so an explicit zero entry is mandatory.
- **Manual start** (without waiting for Monday):
  ```bash
  gh workflow run telemetry-digest.yml --ref <branch-or-main> -f job=csp
  ```
  Check the result: `gh run list --workflow=telemetry-digest.yml --limit 5`
  → `gh run view <run-id> --log`, then the issue in
  `yaremenko-maksym/cheekycheese-telemetry` with the label `csp-violations`.
- **Guards** are the same as in the `errors`/`weekly-ux` jobs: `TELEMETRY_ISSUES_PAT`
  not set → `::warning` + skip; `401`/`403` → fail-loud (the tokens are out of sync);
  network/5xx/404 → fail-loud.

### 2.2 Direct database query (a manual check / the investigation of one case)

```sql
SELECT effective_directive, blocked_uri, document_uri, disposition,
       count, first_seen, last_seen, user_agent
FROM csp_reports
ORDER BY last_seen DESC
LIMIT 50;
```

Useful slices:

```sql
-- Top violations by frequency (what is blocked/observed most often)
SELECT effective_directive, blocked_uri, count
FROM csp_reports
ORDER BY count DESC
LIMIT 20;

-- Only NEW ones in the last 24 hours (candidates for an urgent investigation)
SELECT effective_directive, blocked_uri, document_uri, count, first_seen
FROM csp_reports
WHERE first_seen > now() - interval '24 hours'
ORDER BY first_seen DESC;
```

### 2.3 Manual DevTools pass (additional, historical)

Before this PR it was the ONLY way to observe; now it is an additional one,
useful for live debugging of one screen (instant feedback without
waiting for the next digest run):

1. Open `app.cheekycheese.tech` in Chrome/Firefox, DevTools → Console.
2. Report-only violations are printed as `[Report Only]` warnings.
   The Chromium format: `... violates the following Content Security Policy
directive: "..." The policy is report-only, so the violation has been
logged but no further action has been taken.`
3. Walk by hand (or ask QA/manual-qa to walk) the main CRM paths,
   especially those that the security review of PR #429 named: preview/download of a
   document (`document-detail-dialog`), invoice preview (`invoice-detail-
dialog`), receipt preview/upload (`receipt-panel`, `ReceiptInput`).
4. Any violation that is NOT expected (not mentioned in the comments on the CRM
   policy in `nginx/conf.d/csp-map.conf`): open an issue / a task file,
   investigate and fix it (in the CSP or in the code) BEFORE the flip to enforcing.

### 2.4 Retention

90 days, through the existing retention cron (Part A, Coder zone): old
aggregates do not pile up forever.

## 3. When to switch to enforcing

The guide is **a signal, not the calendar**: the report-only period can be
closed when:

- §2.1/§2.2 show no new or growing UNexpected aggregates
  (beyond those already known and recorded in the comments on the CRM policy in
  `nginx/conf.d/csp-map.conf`) for the last ~7 days of real traffic.
- The manual pass over documents/invoices/receipts (§2.3) gives no new
  violations beyond those already known/recorded.

  > **Closed by the run of 2026-08-04.** Instead of a pass over production in
  > observation mode (where a violation is only recorded), the surface was run
  > locally in **blocking** mode on the production build of the nginx image: 32 checks,
  > 0 failures. Documents, invoices, contracts, ToS, receipts of three kinds: clean.
  > The two remaining violations are external receipts, see §6.
  >
  > **The reading of the criterion itself was corrected on the way:** the route `/invoices` **does
  > not exist**, invoices live in `/documents?category=INVOICE`. Its absence
  > from the 7-day window meant "nobody can physically go there", not
  > "the surface was not checked"; because of that the blocker was read more strictly than
  > it should have been.

- `scripts/devops/check-security-headers.sh` is green on production (it runs
  automatically on every deploy, the post-deploy smoke of `deploy.yml`, FATAL —
  see §4 below).
- The owner confirmed (the usual user-testing practice of the project: ANY feature
  is confirmed by a live test in the browser BEFORE "done", see `.claude/agents/memory/
*/lessons.md` "Mandatory User Testing").
- **There is no issue with the message `csp-reports: aggregation-key row cap reached`**
  (`CSP_REPORTS_CAP_REACHED_MESSAGE`,
  `apps/api/src/csp-reports/csp-reports.service.ts`) **in the observation period.**
  This is the MAIN and the only reliable signal that `CSP_REPORTS_ROW_CAP` is exhausted
  (10 000 rows — the whole `csp_reports` table for all time, enforced in
  `CspReportsService.recordViolation` on the INSERT of a new key). The message
  is written to `telemetry_errors` on every refusal of a new key (it does not hold the
  sender's payload) and arrives as a `prod-error` issue in the private repo
  through the hourly job `errors`, the same digest as the production errors themselves. If
  such an issue appeared in the observation period, the cap is exhausted, the data in §2.1
  is INCOMPLETE (legitimate new violations could have been refused silently together with
  an attack), and the decision to flip must not be made on this data: first
  investigate the cause and, if needed, raise the cap.

  **`cspViolationsTotal` in the weekly issue `csp-violations` (§2.1, weekly
  `csp` job) does NOT serve for this check** (corrected 2026-08-03,
  task-infra-telemetry-digest-csp-section, PR #466 review MED-1): it is
  a counter OVER THE WINDOW (7 days: `count(*) WHERE last_seen >= since`,
  `getCspViolations`), not over the whole table. The comparison inside this issue
  (`cspViolationsTotal >= CSP_REPORTS_ROW_CAP`) is printed by the job as `::warning` +
  a paragraph only when it holds, but that is almost unreachable even when the cap
  is really exhausted (900 "fresh" rows of a 10 000-row table give
  `900 >= 10000` = false). Use it only as an additional rough
  heuristic, never as the main criterion; the main criterion is always the first
  paragraph of this item.

## 4. How to switch the CRM to enforcing (procedure)

**One variable, one place:** the top-level `env:` block of
`.github/workflows/deploy.yml` — `CRM_CSP_MODE: report-only` → `CRM_CSP_MODE:
enforcing`. NOTHING else in `nginx/conf.d/csp-map.conf` or
`scripts/devops/check-security-headers.sh` needs a change: both read
from this single source (a build-arg into the nginx image +
env passthrough into the post-deploy smoke step).

1. `.github/workflows/deploy.yml` — change `CRM_CSP_MODE: report-only` to
   `CRM_CSP_MODE: enforcing` in the top-level `env:` block (see the comment there).
   **The policy text (`$csp_value` in csp-map.conf) needs no change:** it
   is final already; report-only was used only as a safety net for the
   observation period, not as a draft of the policy.
2. A local dry run BEFORE the push (the same pattern as in PR #429; refined in
   security review round 2, task-csp-reports-and-flip enforcing flip — the version
   below was REALLY run, the version from PR #429 is incomplete and fails "as-is"):

   ```bash
   # (a) throwaway self-signed certificates in a temporary directory.
   # MANDATORY: the runtime image (unlike the build-time
   # `nginx -t` test of the Dockerfile) listens on `listen 443 ssl` in THREE server blocks
   # (crm.conf, landing.conf, default-server.conf) and loads
   # ssl_certificate/ssl_certificate_key from disk AT START — without real
   # files at these paths nginx does not start AT ALL (the whole container falls),
   # even if you check only the HTTP port 80. `nginx:1.27-alpine` does not ship
   # openssl (see the comment next to HIGH-2 in nginx/Dockerfile) — the certificates
   # are generated ON THE HOST and mounted as a volume.
   CERT_DIR=$(mktemp -d)
   for domain in cheekycheese.tech app.cheekycheese.tech; do
     openssl req -x509 -nodes -newkey rsa:2048 -days 1 \
       -keyout "$CERT_DIR/$domain.key" -out "$CERT_DIR/$domain.crt" \
       -subj "/CN=$domain" 2>/dev/null
   done

   docker build -f nginx/Dockerfile -t crm-nginx-test \
     --build-arg VITE_API_URL=/api --build-arg CRM_CSP_MODE=enforcing .

   # (b) --add-host=api:127.0.0.1 is MANDATORY: `upstream api_upstream { server api:3001; }`
   # of nginx.conf resolves the host name `api` AT THE START
   # of the container (this is NOT the build-time test of the Dockerfile, where this same
   # line is replaced by 127.0.0.1 — here it is the real nginx.conf, unedited).
   # Without it: the same class of start failure as without the certificates.
   # `-v "$CERT_DIR:/etc/nginx/certs:ro"` — the certificates from step (a).
   docker run -d --name crm-nginx-test \
     -p 8080:80 -p 8443:443 \
     --add-host=api:127.0.0.1 \
     -v "$CERT_DIR:/etc/nginx/certs:ro" \
     crm-nginx-test

   CRM_CSP_MODE=enforcing scripts/devops/check-security-headers.sh http://localhost:8080

   # (c) cleanup — the container, the image, the temporary certificates.
   docker rm -f crm-nginx-test
   docker rmi crm-nginx-test
   rm -rf "$CERT_DIR"
   ```

   All cases, including "Report-Only rollout" (which under `CRM_CSP_MODE=enforcing`
   checks the opposite: the CRM MUST send `Content-Security-Policy` and must NOT
   send `-Report-Only` — the same script, both directions, no edit),
   must be PASS.

3. An ordinary PR (not a bootstrap exception) → review → `merge-approved` from
   the owner → CI squash-merge → auto-deploy picks it up in the next cycle
   (the build job of `deploy.yml` passes `CRM_CSP_MODE=enforcing` as a build-arg
   to the nginx image; the deploy job passes the same value to
   `scripts/devops/check-security-headers.sh` through the SSH env — both from ONE
   `env:` block, drift is impossible).

## 5. Rollback (if something broke after the flip)

The same `env: CRM_CSP_MODE:` — the reverse operation (`enforcing` → `report-only`,
`git revert` of the commit from §4 step 1, or by hand) → PR → merge → redeploy: the CRM
is report-only again and blocks nothing until the cause of the break is found. This
does NOT roll back the other 5 headers (HSTS/XFO/nosniff/Referrer-Policy/
Permissions-Policy): they stay enforcing whatever the CSP mode is (see the
table in §1). It does not roll back `report-uri`/`report-to` either (they work
the same in both modes, see §1).

> **Important (security review round 2): this is NOT `nginx -s reload`.**
> `CRM_CSP_MODE` is a Docker build ARG (see the comment on `ARG CRM_CSP_MODE` in
> `nginx/Dockerfile`), baked into `nginx/conf.d/csp-map.conf` WHILE the image is BUILT
> (`sed` puts the value into the `__CRM_CSP_MODE__` placeholder INSIDE the image).
> The value is NOT read from the runtime environment of the container, so it cannot be changed on a
> live container (reload/exec/env) at all. A rollback =
> **a rebuild of the nginx image + a full deploy cycle** (`deploy.yml`: the build job with
> the new build-arg → push to GHCR → the deploy job → `docker compose up -d`
> switchover), the same path as the flip forward (§4). The expected cycle time is
> **of the same order as any ordinary deploy of the project** (the build of both SPAs +
> the nginx image + the SSH deploy), NOT the seconds/minutes of a config reload. Plan
> the incident response from that: a "two-minute rollback" is not a scenario here.

> **Important (live check 2026-08-04): the lifetime of the service worker on the clients
> is added to the rollback time.** The SW caches `index.html` **together with
> the CSP header**, so after the deploy is complete the tabs that are already open and the
> returning users keep enforcing the OLD policy until their SW
> updates. The practical consequence: "we rolled back and checked it at once on our side"
> is not enough of a confirmation; for some users the breakage is still alive. During an
> incident either wait for the SW update or switch it off by force.

## 6. Known limitations (security review round 2)

- **`www.cheekycheese.tech` is not in `CORS_ORIGINS`.** The origin check in
  `CspReportsService.recordViolation` compares `document-uri` ONLY with
  `FRONTEND_URL`/`CORS_ORIGINS` — now this is `app.cheekycheese.tech`. If
  the landing ever gets a `report-uri` of its own, its reports will be dropped
  silently until `www.cheekycheese.tech` is added to `CORS_ORIGINS` explicitly.
- **`document_path` in the database is a SANITISED value, not always the literal route.**
  Control characters and the query/fragment are cut BEFORE the write; in rare cases it
  can hold an artefact of the sanitiser. When you analyse aggregates and a value
  looks strange, compare it with the raw `document-uri` of a live violation in DevTools
  instead of chasing a ghost in the database.
- **`scripts/devops/check-security-headers.sh` does not see what the Cloudflare edge injects
  (security review round 2, LOW-1).** The script (both the local dry run and the
  post-deploy smoke step of `deploy.yml`) calls `127.0.0.1`/the origin itself BEFORE
  the Cloudflare proxy: it proves that nginx sends the right headers, but
  knows nothing about what CF adds to the response at its edge (for example
  `<script data-cf-beacon>` of Web Analytics — see the comment in `csp-map.conf`
  about `static.cloudflareinsights.com`). "32 passed" from this script means
  "the nginx config is correct", NOT "all HTML that the browser really sees
  was checked for CF injections". If CF ever changes the host/script of the beacon
  (or adds a new one), this script stays green while production silently starts to
  block it in enforcing mode. The only way to catch that
  today is the `csp_reports` digest (§2) after real production traffic, not this
  smoke test.

## 7. Related files

- `nginx/conf.d/csp-map.conf` — the single source of the policy text
  (including `report-uri`/`report-to`) + the `$csp_mode`/`$csp_enforcing`/
  `$csp_report_only`/`$reporting_endpoints_header` maps (the switching
  mechanics, driven by the `__CRM_CSP_MODE__` placeholder).
- `nginx/conf.d/security-headers.conf` — where
  `$csp_enforcing`/`$csp_report_only`/`$reporting_endpoints_header`
  really go (the `add_header` lines).
- `nginx/Dockerfile` — `ARG CRM_CSP_MODE` (build-time substitution of the
  `__CRM_CSP_MODE__` placeholder, validated to be exactly "report-only" or
  "enforcing").
- `.github/workflows/deploy.yml` — top-level `env: CRM_CSP_MODE:` (single
  source of truth) + nginx build-arg + post-deploy smoke-test env-passthrough
  - guarded `csp_reports` DDL apply step (copy-compose OPTIONAL list + deploy job "Step 2i").
- `scripts/devops/check-security-headers.sh` — guard, runs on every
  deploy (`deploy.yml`, the FATAL step "Smoke test — security headers").
  Derives the expected header name from `CRM_CSP_MODE` (no separate
  hardcoded constant), plus negative assertions (no `unsafe-eval`/
  `unsafe-inline` in `script-src`, no wildcard `default-src`) and
  report-directive presence checks.
- `scripts/devops/telemetry-digest-runbook.md` — the general mechanics of the digest
  (§2.1 above), sections/dedup/privacy.
- `docs/runbooks/s3-storage.md` — why presigned R2 links are
  cross-origin for the CRM (context for HIGH-1).
- Task: `.claude/tasks/task-csp-reports-and-flip.md` (Part A — Coder,
  endpoint + `csp_reports` table; Part B — DevOps, this file).
