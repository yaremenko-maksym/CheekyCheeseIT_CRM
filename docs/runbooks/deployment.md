# Deployment Runbook — CheekyCheeseIT CRM

> **Status:** the first deploy was done on 2026-06-27. Auto-deploy was enabled on 2026-07-12.
> Sections that require verification on a live server are marked `[UNTESTED]`.

## Architecture overview

```
User → Cloudflare (DNS/TLS/CDN/DDoS) → Hetzner VPS (CX33)
                                                       │
                                          nginx (80/443)
                                          ├── cheekycheese.tech → Landing SPA
                                          └── app.cheekycheese.tech → CRM SPA
                                                       │
                                                 api (NestJS :3001, internal)
                                                 └── postgres:5432 (internal)

Documents: Cloudflare R2
```

| Service    | Image                                                     | Reachable from outside       |
| ---------- | --------------------------------------------------------- | ---------------------------- |
| `postgres` | postgres:16-alpine                                        | no (only inside Docker)      |
| `api`      | `ghcr.io/yaremenko-maksym/cheekycheeseit-crm-api:<tag>`   | no (only through nginx /api) |
| `nginx`    | `ghcr.io/yaremenko-maksym/cheekycheeseit-crm-nginx:<tag>` | 80, 443                      |

Cookie auth works same-origin: `app.cheekycheese.tech/api/...` → nginx `/api/` → api:3001.

---

## 1. Owner's provisioning checklist

> **The repo owner does this by hand, once. The assistant has no access to
> these systems and cannot do it for you.**

### 1.1 Hetzner VPS

1. Create a server: **CX33** (4 vCPU, 8 GB RAM), location **Nuremberg or Helsinki** (EU).
2. OS: **Ubuntu 24.04.3 LTS** (kernel 6.8, x86_64; the fact was taken from the prod host `ubuntu-8gb-hel1-5`
   on 2026-09-03 — when creating a new server, check against the current Ubuntu LTS release at the time of
   creation, not against this line).
3. Add an SSH key at creation — this will be the deploy key (see §1.4).
4. Remember the assigned VPS IP address — it will be needed for the DNS A records (§1.2).

### 1.2 Cloudflare — add the domain and configure DNS

> **CRITICAL: before changing the NS servers, make sure all existing DNS records
> are migrated to Cloudflare (especially MX, SPF, DKIM — the @cheekycheese.tech mail is live!).**

**Steps:**

1. In Cloudflare → "Add a Site" → enter `cheekycheese.tech`.
2. Cloudflare will show a list of existing DNS records, imported automatically.
   **Check for all MX, SPF (TXT `v=spf1 ...`), DKIM (TXT `_domainkey.*`), DMARC.**
   If some records are missing — add them by hand before changing the NS.
3. Change the NS servers at the domain registrar to those Cloudflare shows.
4. Wait for the green status ("Active") in Cloudflare — usually 5-30 minutes.
5. Add/update the A records:

   | Record                  | Type | Value      | Proxied |
   | ----------------------- | ---- | ---------- | ------- |
   | `cheekycheese.tech`     | A    | `<VPS IP>` | yes ✓   |
   | `www.cheekycheese.tech` | A    | `<VPS IP>` | yes ✓   |
   | `app.cheekycheese.tech` | A    | `<VPS IP>` | yes ✓   |

6. Configure TLS: SSL/TLS → mode **Full (strict)**.
   - "Full (strict)" requires a valid certificate on the origin (VPS).
   - Option A (recommended): issue a **Cloudflare Origin Certificate** (15 years):
     SSL/TLS → Origin Server → Create Certificate → enter `cheekycheese.tech,*.cheekycheese.tech`.
     Download the `.pem` and `.key`. Place them on the VPS (see §4).
   - Option B: Let's Encrypt on nginx (certbot standalone) — nginx must be stopped
     while issuing. Less convenient (renewal every 90 days).

### 1.3 Google OAuth — update the redirect URI

In **Google Cloud Console → APIs & Services → Credentials → OAuth 2.0 Client IDs**:

- Authorized JavaScript origins: `https://app.cheekycheese.tech`
- Authorized redirect URIs: `https://app.cheekycheese.tech/api/auth/google/callback`

Remove old localhost / tunnel records (if any).

### 1.4 SSH deploy key — create it and add it to GitHub Secrets

```bash
# Generate the key (no passphrase — CI cannot enter a password):
ssh-keygen -t ed25519 -f ~/.ssh/crm_deploy_key -C "crm-deploy@github-actions" -N ""

# Print the public key — add it on the VPS to ~/.ssh/authorized_keys:
cat ~/.ssh/crm_deploy_key.pub

# Print the private key — add it to the GitHub Secret VPS_SSH_KEY:
cat ~/.ssh/crm_deploy_key
```

On the VPS:

```bash
echo "<public key>" >> ~/.ssh/authorized_keys
chmod 600 ~/.ssh/authorized_keys
```

### 1.5 Cloudflare R2 — create a bucket for documents and a bucket for backups

1. Cloudflare → R2 Object Storage → Create Bucket:
   - `crm-documents-prod` — for user-uploaded documents
   - `crm-backups` — for nightly PG dumps (§8)
2. Create **TWO SEPARATE** R2 API Tokens — one per bucket, **not one shared**
   (`task-infra-prod-backup-safety-net`, round 2, 2026-08-03 — before this there was one
   token for both buckets; split deliberately, see the box below):
   - **Documents token** — scope: Object Read & Write, bucket `crm-documents-prod`
     ONLY. Goes into GitHub Secrets `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`
     (§3) → `.env.production` on the VPS → read by `apps/api`.
   - **Backups token** — scope: Object Read & Write, bucket `crm-backups` ONLY
     (the same token both writes via `pg-backup.sh` and deletes by the retention
     period — no separate read-only token is set up, see §8). Goes **ONLY**
     into `/etc/crm-backup.env` on the VPS (§8) — **never** into GitHub Secrets.
   - For each token remember: Access Key ID, Secret Access Key.
3. The R2 endpoint looks like this: `https://<account-id>.r2.cloudflarestorage.com`
   (the same endpoint for both tokens — the endpoint is not tied to the scope).
4. **The CORS policy of the bucket `crm-documents-prod` is mandatory, added 2026-08-05.**
   R2 → bucket → Settings → CORS Policy:

   ```json
   [
     {
       "AllowedOrigins": ["https://app.cheekycheese.tech"],
       "AllowedMethods": ["GET"],
       "AllowedHeaders": ["*"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

   The bucket `crm-backups` needs no policy — the browser does not access it.

> **Why this is not cosmetic and why the failure is silent.** Since 2026-08-05
> (`task-scan-cache-leak`, PR #479) `document-image.tsx` requests images in
> CORS mode (`crossOrigin="anonymous"`). This was done not for convenience: without it
> the storage response is **opaque**, `Cache-Control` cannot be read from it, and
> the `cacheWillUpdate` check in the service worker let **everything** into the cache —
> document scans and resumes sat on devices for 30 days despite an honest
> `private, no-store` from `s3.service.ts`. A readable response is the only way
> to tell an avatar (`public, immutable`, we cache) from a passport scan (`no-store`,
> we do not cache).
>
> The cost: **if the policy is removed or narrowed, images stop loading at all** —
> all 17 places in the CRM where this component is used (avatars, project logos,
> document previews). The failure is visually silent: `onError` hides the element
> (`display:none`), in the console — an ordinary CORS error, no message to
> the user. That is, "there are no images" will look like "there never were images".
>
> Check the policy without going into the panel (the endpoint is taken from the file already on the VPS;
> only the access headers appear in the output, the keys — no):
>
> ```bash
> ( set -a; . /etc/crm-backup.env; set +a
>   curl -sI -X OPTIONS "$S3_ENDPOINT/crm-documents-prod/" \
>     -H 'Origin: https://app.cheekycheese.tech' \
>     -H 'Access-Control-Request-Method: GET' ) | grep -i '^access-control'
> ```
>
> Expected `Access-Control-Allow-Origin: https://app.cheekycheese.tech` and
> `Access-Control-Allow-Methods: GET`. Empty — the policy was not applied.
> Additionally, `Access-Control-Expose-Headers` is **not needed**: `Cache-Control`
> is in the list of headers readable under CORS by default.

> **Why two tokens, not one for both buckets.** A single account-wide token
> meant: compromising the `api` container (the only place where the
> GitHub-secret creds live) = reading and deleting 30 days of PG dumps. After the split, a
> secret that reaches GitHub Actions/`.env.production`/the `api` container
> physically cannot touch `crm-backups` — the token with access to backups does not exist anywhere
> except `/etc/crm-backup.env` on the VPS itself. This same property is the
> reason the automatic backup-freshness check (§8.1) goes over
> SSH right from the server, not from GitHub Actions: the runner simply has no, and must not
> have, creds for `crm-backups`.

> **The correct S3-env values for Cloudflare R2 (our prod provider):**
> The validator (`apps/api/src/config/env.ts`) expects `S3_ENDPOINT` to be a valid URL
> (`.string().url()`) — the R2 endpoint `https://<account-id>.r2.cloudflarestorage.com`
> satisfies it. For R2:
>
> - `S3_USE_SSE=false` — R2 **does not support** the SSE-S3 header (`ServerSideEncryption: AES256`)
>   and rejects PutObject if it is present. R2 encrypts data at-rest itself (AES-256), so
>   the absence of the header is correct and safe. In `deploy.yml` this value is **hardcoded `false`**
>   (not a secret). Set `true` only when migrating to AWS S3.
> - `S3_FORCE_PATH_STYLE=false` — R2 (like AWS S3) uses virtual-hosted-style URLs
>   (`bucket.host/key`). `true` — **only** for the local dev/CI S3 stand (path-style `host/bucket/key`).
> - `S3_REGION=auto` for R2 (`eu-central-1` is for AWS S3).
>
> The code already supports both providers via the `S3_USE_SSE` flag (see PR #292: `s3.service.ts`
> sends the SSE header only when `S3_USE_SSE=true`). No code changes are required.

### 1.5.1 Meeting Recorder media R2 bucket (R0 pilot)

Meeting Recorder media uses its own private R2 bucket and its own bucket-scoped
credential. Do not reuse the documents credential: the API signs direct browser
multipart uploads, so compromising that credential must not expose CRM documents.

For the R0 pilot the bucket is `crm-meeting-recorder-media-staging`. Configure its
CORS policy from the checked-in file:

```bash
npx --yes wrangler@latest r2 bucket cors set crm-meeting-recorder-media-staging \
  --file scripts/devops/meeting-recorder-media-r2-cors.json
npx --yes wrangler@latest r2 bucket cors list crm-meeting-recorder-media-staging
```

The CORS policy allows `GET`/`PUT`/`HEAD` from the stable Chrome extension origin,
but only `GET`/`HEAD` from the production CRM origin. It exposes `ETag` so the
extension can submit the exact multipart manifest to CRM. The bucket stays private;
CORS does not make objects public.

Create a Cloudflare R2 API token with **Object Read & Write** scoped only to
`crm-meeting-recorder-media-staging`, then set these GitHub Actions secrets:

```text
MEETING_RECORDER_MEDIA_S3_BUCKET=crm-meeting-recorder-media-staging
MEETING_RECORDER_MEDIA_AWS_ACCESS_KEY_ID=<R2 Access Key ID>
MEETING_RECORDER_MEDIA_AWS_SECRET_ACCESS_KEY=<R2 Secret Access Key>
```

`deploy.yml` derives and writes the remaining production values:

```text
MEETING_RECORDER_MEDIA_S3_ENDPOINT=https://<CLOUDFLARE_ACCOUNT_ID>.r2.cloudflarestorage.com
MEETING_RECORDER_MEDIA_S3_FORCE_PATH_STYLE=false
MEETING_RECORDER_MEDIA_S3_REGION=auto
MEETING_RECORDER_MEDIA_S3_USE_SSE=false
```

The deploy fails before rewriting `.env.production` when any of the three media
secrets is missing. In dev/CI, omitting all media-specific variables deliberately
falls back to the ordinary S3 configuration so the existing local S3 stand keeps
covering the media code path.

After the bucket-scoped R2 key exists, run the first real integration gate against
an isolated local CRM database and the real private R2 bucket:

```bash
export MEETING_RECORDER_MEDIA_S3_ENDPOINT='https://<account_id>.r2.cloudflarestorage.com'
export MEETING_RECORDER_MEDIA_AWS_ACCESS_KEY_ID='<bucket-scoped R2 access key id>'
export MEETING_RECORDER_MEDIA_AWS_SECRET_ACCESS_KEY='<bucket-scoped R2 secret access key>'
scripts/devops/run-meeting-recorder-r0-pilot.sh
```

The runner creates/reuses only the local `crm_meeting_recorder_r0` scratch database,
starts CRM on port 3011, builds the Chrome extension, and executes
`tests/e2e/crm-media-r0.spec.ts`. That spec provisions a dedicated CRM connection,
performs signed capability discovery, uploads the captured OPFS media directly to
R2 through presigned multipart PUTs, waits until CRM's post-completion object HEAD
check has made the artifact ready, verifies the CRM recording-to-artifact
association, obtains the CRM playback URL, performs a ranged browser read and
actual media seek, and confirms that R0 retained the OPFS source.

### 1.6 Host firewall — allow :80/:443 ONLY from Cloudflare (MANDATORY)

> **Why (security-critical):** nginx trusts the `CF-Connecting-IP` header from the Cloudflare ranges
> and restores the real client IP from it. This IP is written as **legal evidence**
> at contract and ToS signing. If someone reaches the origin IP of the VPS **directly, bypassing Cloudflare**
> (the origin IP often leaks), they will hit the same nginx and be able to send a **forged** `CF-Connecting-IP`
> → a forged legal IP. Therefore the origin MUST accept HTTP(S) only from Cloudflare.

**Option A (simpler): host firewall `ufw` — allow :80/:443 only from the Cloudflare CIDRs.**

```bash
# On the VPS. SSH (port 22) — keep open (better to restrict to your own IP separately).
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp                       # SSH (consider `ufw allow from <your-IP> to any port 22`)
# Allow 80/443 ONLY from the current Cloudflare ranges:
for cidr in $(curl -s https://www.cloudflare.com/ips-v4) $(curl -s https://www.cloudflare.com/ips-v6); do
  ufw allow from "$cidr" to any port 80  proto tcp
  ufw allow from "$cidr" to any port 443 proto tcp
done
ufw enable
ufw status numbered
```

> The CF range list changes rarely — on a change (see §11) re-run the loop and remove the old rules.

**Option B (more reliable): Cloudflare Authenticated Origin Pulls (mTLS)** — the origin accepts TLS only
from Cloudflare by a CF client certificate. Enabled in Cloudflare → SSL/TLS → Origin Server →
Authenticated Origin Pulls + `ssl_client_certificate`/`ssl_verify_client on` in nginx. Apply it if
the firewall lockdown is insufficient (for example, a dynamic set of outbound IPs).

> Without §1.6 the real-IP restore (§11) is bypassed → do not treat the IP evidence as trustworthy until the lockdown.

### 1.7 Cloudflare Turnstile — spam guard for the vacancy form (task-vacancies-api, PR #390)

> **CRITICAL — order of actions:** `apps/api/src/config/env.ts` fails the **prod boot** of the API
> (crash-loop) if `TURNSTILE_SECRET_KEY` is not set or stays at the default dev value of
> Cloudflare's "always passes" (a conscious security fix, not a bug). **Do NOT merge PR #390**
> (the public vacancy-apply endpoint) until the secret `TURNSTILE_SECRET_KEY` is set up in GitHub —
> otherwise the very first deploy after merge will drop the prod API into a crash-loop.
> One set-up secret is not enough: **PR #391 (this deploy.yml wiring) must be merged
> BEFORE (or at the same time as) PR #390** — on the current `main` the variable physically will not reach
> `.env.production`, and the vacancy DDL will not be applied. Order: secret → merge #391 → merge #390.

**Owner's steps in the Cloudflare Dashboard:**

1. Cloudflare → **Turnstile** → **Add site**.
2. Domains: `cheekycheese.tech` **and** `localhost` (the second — so the widget works in dev/locally).
3. Widget mode: Managed (recommended).
4. After creation Cloudflare will show the **Site Key** (public) and the **Secret Key** (private).

**Set up in GitHub → Settings → Secrets and variables → Actions:**

| Secret                    | Value                        | Where it goes                                                                                         |
| ------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------- |
| `TURNSTILE_SECRET_KEY`    | Secret Key from step 4 above | `write-env` job → `.env.production` on the VPS → read by `apps/api` (`env.ts`)                        |
| `VITE_TURNSTILE_SITE_KEY` | Site Key from step 4 above   | `build` job → build-arg in `nginx/Dockerfile` (landing-builder stage) → baked into the landing bundle |

- `TURNSTILE_SECRET_KEY` follows the same path as the other API secrets (`JWT_SECRET`,
  `SESSION_SECRET`, ...): the SSH env channel in the `write-env` job → a line in `/opt/crm/.env.production`
  (mode 600) → read by the `api` container via `env_file` in `docker-compose.prod.yml`. `deploy.yml`
  is **fail-loud**: if the secret is empty, the `write-env` job fails BEFORE anything is deployed
  (an explicit check `if [ -z "$TURNSTILE_SECRET_KEY" ]`), with a message linking to this section.
- `VITE_TURNSTILE_SITE_KEY` — a build-time (not runtime) secret: it enters the `build` job as a
  Docker build-arg when building `nginx/Dockerfile` (the stage that actually builds
  `apps/landing` for prod — NOT `apps/landing/Dockerfile`, which only duplicates the ARG for
  a standalone local build). An empty value **does not break the build** — before PR #390 is merged (the form
  does not yet exist in the bundle) this is expected; the `build` job prints `::warning::` in the log if
  the secret is not set.
- Dev/locally: the default value is the CF-documented always-pass site key
  `1x00000000000000000000AA` (see `apps/landing/.env.example` and the root `.env.example`).
  On the API side — the corresponding always-pass secret key is already in `apps/api/.env.example`.

### 1.8 Google Indexing API — instant (re)indexing of vacancies (task-google-indexing-api)

> **Fully optional.** Without the keys, `apps/api` starts the indexing service in no-op mode
> (one warning in the logs at boot) — publishing/closing vacancies works as usual, just without a
> push notification to Google. This does NOT block the deploy and is NOT like Turnstile (§1.7) — there is no
> fail-loud check in `deploy.yml`.

**Why.** The Google Indexing API officially supports **only JobPosting pages**: after
`publish` the notification enters the index in minutes (not weeks, as with ordinary crawling), after
`close` — instant removal of a stale vacancy from the results. The public vacancy URL:
`https://cheekycheese.tech/careers/<slug>/` (the trailing `/` is required).

**Owner's steps in the Google Cloud Console:**

1. Open/create a GCP project (you can reuse an existing one if there already is one for other
   Google integrations of the project).
2. **APIs & Services → Library** → find **Web Search Indexing API** → **Enable**.
3. **APIs & Services → Credentials → Create Credentials → Service Account** → set a name/description
   (for example `crm-indexing`) → **Create and Continue** → roles can be skipped (rights are granted
   via Search Console, not via IAM) → **Done**.
4. Open the created service account → the **Keys** tab → **Add Key → Create New Key** → format
   **JSON** → a file like `<project-id>-xxxxxxxxxxxx.json` is downloaded.
5. Extract `client_email` and `private_key` from the downloaded JSON and immediately encode the private key
   in base64 as one line (important: `jq -r` expands the literal `\n` inside the JSON string into
   real newlines of the PEM block BEFORE encoding; `tr -d '\n'` after `base64` removes
   the line wrap — on Linux `base64` without `-w0` wraps the output at 76 characters, on macOS
   `base64` does not wrap at all, so `tr -d '\n'` gives the same result on both OSes):

   ```bash
   # The path to the JSON key downloaded in step 4:
   KEY_FILE=~/Downloads/<project-id>-xxxxxxxxxxxx.json

   # → the value for the secret GOOGLE_INDEXING_SA_EMAIL:
   jq -r '.client_email' "$KEY_FILE"

   # → the value for the secret GOOGLE_INDEXING_SA_KEY_B64 (one line, no newlines):
   jq -r '.private_key' "$KEY_FILE" | base64 | tr -d '\n'
   ```

6. **Google Search Console → property `cheekycheese.tech`** (the same verified property from §11 item 5;
   indexing is requested only for the landing, so there is no need to additionally verify
   `app.cheekycheese.tech`) → **Settings → Users and permissions** → at the bottom of the page the link
   **Add an owner** (not the ordinary "Add user" — an ordinary user gets `403`, you need exactly an
   **Owner**) → paste the service account's `client_email` from step 5 → confirm.
7. Set up in **GitHub → Settings → Secrets and variables → Actions → Secrets** (repository level,
   through the same channel as `TURNSTILE_SECRET_KEY` — see the §3 table below):

   | Secret                       | Value                                                                                                                                                                                                              |
   | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
   | `GOOGLE_INDEXING_SA_EMAIL`   | `client_email` from step 5                                                                                                                                                                                         |
   | `GOOGLE_INDEXING_SA_KEY_B64` | base64(`private_key`) from step 5 — one line                                                                                                                                                                       |
   | `PUBLIC_LANDING_ORIGIN`      | Optional — only if the landing base URL ever changes from `https://cheekycheese.tech` (this address is already embedded as the default in the `apps/api` code; the secret is NOT required at the first provision). |

   All three are read by the `write-env` job of `deploy.yml` and written to `/opt/crm/.env.production` **only
   if non-empty** (an empty string is not written at all — otherwise there is a risk that even an empty
   `GOOGLE_INDEXING_SA_EMAIL=` would confuse the Zod validator on the `apps/api` side, which distinguishes
   "the variable is absent" from "the variable is empty"). Nothing set up → the service stays in no-op.

**How to check that it works:**

- Publish (or close) any vacancy in the CRM → within a minute open **Search Console →
  URL Inspection**, paste `https://cheekycheese.tech/careers/<slug>/` and see that the
  indexing status updated (or request **Request Indexing** by hand if you want to force it).
- API logs on the VPS: `docker compose ... logs api | grep -i indexing` — successful notifications
  are logged; Google API errors are logged but **never** block the publishing/closing of
  a vacancy (fail-soft by design, see task-google-indexing-api).
- The weekly refresh of all `PUBLISHED` vacancies (API cron) and the weekly deploy rebuild are
  INDEPENDENT mechanisms with the common goal of "JobPosting freshness": the cron sends URL_UPDATED to Google,
  the rebuild updates validThrough/sitemap in the static assets
  (see the `schedule:` trigger in `.github/workflows/deploy.yml`, task-infra-weekly-rebuild) — both
  tied to the same "do not go stale between merges" logic as the sliding `validThrough`
  (build-time + 60 days).
- The default quota is 200 requests/day at onboarding; at the current vacancy volume (occasional
  publish/close + one weekly pass over all `PUBLISHED`) this is more than enough.

---

### 1.9 Cloudflare Workers AI — resume generation (task-infra-wire-cloudflare-ai)

> **The secrets are already set up by the owner** (`CLOUDFLARE_AI_TOKEN` / `CLOUDFLARE_ACCOUNT_ID`) — this
> section documents what they mean and how their working state is checked, not how to create them
> again.

**Why.** The next layer of the "apply to vacancies" feature generates resumes via Cloudflare Workers AI.
There is no need to deploy a Worker — `apps/api` calls the REST API directly:

```
POST https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/ai/run/{model}
Authorization: Bearer {TOKEN}
```

| Secret                  | Value                                                                                              |
| ----------------------- | -------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_AI_TOKEN`   | An API token with **Workers AI — Read** and **Workers AI — Edit** rights (My Profile → API Tokens) |
| `CLOUDFLARE_ACCOUNT_ID` | The Cloudflare account ID (Dashboard → right column of any domain)                                 |

**Both are OPTIONAL until the generation layer is merged** — `apps/api` does not read them yet (the code will arrive in a separate
PR). The `write-env` job of `deploy.yml` writes them to `/opt/crm/.env.production` **only if non-empty**
(the same conditional-write pattern as `GOOGLE_INDEXING_SA_*`/`RESEND_API_KEY`, see §3) — the deploy does not
fail either in their absence or in their presence before the consumer code appears.

**Token check on every deploy.** The `deploy` job's step **"Verify Cloudflare Workers AI token"**
(the first step of the job, before `docker compose up`) hits `GET .../ai/models/search?per_page=1` —
deliberately NOT `.../ai/run/<model>` (that entry point spends neurons of the free tier, 10,000/day
— the catalog `models/search` spends nothing). Three outcomes:

- **HTTP 200** — the token works.
- **HTTP 401** — the token is wrong or copied incompletely. Reissue/repaste the secret.
- **HTTP 403** — the token lacks the `Workers AI — Read`/`Workers AI — Edit` rights. Recreate with
  the needed scopes.
- Network/5xx/unexpected code — Cloudflare's side or a temporary problem, not our configuration.

Secrets not set → `::notice::` and a soft skip (the same pattern as the guarded DDL steps and
the IndexNow ping). A failure of the check itself (401/403/network) **does not fail the deploy** —
`continue-on-error: true`, the same principle as the backup-freshness check (§8.1): this is a signal about
configuration, not about the application's working state. Not a single character of the token enters the log —
the value is passed only through the `env:` block (never substituted into the text of the `run:` script), the body
of the response is discarded (`-o /dev/null`), only the 3-digit HTTP code is logged.

---

## 2. Installing Docker on the VPS

```bash
# On the VPS (as root or with sudo):
apt update && apt install -y ca-certificates curl gnupg
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg \
  | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
chmod a+r /etc/apt/keyrings/docker.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] \
  https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  | tee /etc/apt/sources.list.d/docker.list > /dev/null
apt update && apt install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin

# Allow the deploy user to run docker without sudo:
usermod -aG docker $USER
# Re-login or: newgrp docker

# Check:
docker compose version   # should show Compose plugin v2.x
```

> **Compose ≥ v2.22 is required** — `docker-compose.ghcr.yml` uses `build: !reset null` to
> reset the `build:` directive from the base compose (the syntax appeared in Compose v2.22). On a fresh
> install of `docker-compose-plugin` from the official repo (above) the version is modern — but if there is a
> "`!reset` not recognized" problem, upgrade the plugin: `apt update && apt install --only-upgrade docker-compose-plugin`.

---

## 3. GitHub Secrets — the full list

Add to **GitHub → Settings → Secrets and variables → Actions → Secrets** (Repository level).
Secrets and variables are repository-level only: no job uses a GitHub Environment (task-audit-hardening §M2), so none is created for them.

| Secret                       | Value / how to get it                                                                                                                                                                   |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VPS_HOST`                   | The VPS IP address (from §1.1)                                                                                                                                                          |
| `VPS_USER`                   | The SSH user (usually `root` or a dedicated deploy user)                                                                                                                                |
| `VPS_SSH_KEY`                | The contents of the private key `~/.ssh/crm_deploy_key` (the whole file including `-----BEGIN...-----`)                                                                                 |
| `POSTGRES_PASSWORD`          | `openssl rand -base64 32` — a strong password (≥32 characters)                                                                                                                          |
| `JWT_SECRET`                 | `openssl rand -base64 48` — at least 32 characters                                                                                                                                      |
| `SESSION_SECRET`             | `openssl rand -base64 48` — at least 32 characters                                                                                                                                      |
| `CREDENTIALS_ENC_KEY`        | `openssl rand -base64 32` — must be exactly 32 bytes for AES-256                                                                                                                        |
| `GOOGLE_CLIENT_ID`           | From Google Cloud Console → OAuth 2.0 Client (§1.3)                                                                                                                                     |
| `GOOGLE_CLIENT_SECRET`       | From the same place                                                                                                                                                                     |
| `S3_ENDPOINT`                | R2: `https://<account-id>.r2.cloudflarestorage.com`; AWS S3: leave empty (the SDK uses the default endpoint)                                                                            |
| `S3_REGION`                  | R2: `auto`; AWS S3 Frankfurt: `eu-central-1`                                                                                                                                            |
| `S3_BUCKET`                  | `crm-documents-prod` (documents — **NOT** `crm-backups`, see the box below)                                                                                                             |
| `S3_FORCE_PATH_STYLE`        | R2: `false`; AWS S3: `false` (virtual-hosted style). `true` — only the local dev/CI S3 stand                                                                                            |
| `AWS_ACCESS_KEY_ID`          | **Documents token** Access Key ID (§1.5) — scope ONLY `crm-documents-prod`, or an AWS IAM key                                                                                           |
| `AWS_SECRET_ACCESS_KEY`      | **Documents token** Secret (§1.5) — the same scope as above, or an AWS IAM secret                                                                                                       |
| `TURNSTILE_SECRET_KEY`       | Cloudflare Turnstile Secret Key (§1.7). **Required BEFORE merging PR #390** — otherwise the prod API crash-loops at boot.                                                               |
| `VITE_TURNSTILE_SITE_KEY`    | Cloudflare Turnstile Site Key (§1.7). Optional before #390 — an empty value does not break the landing build.                                                                           |
| `GOOGLE_INDEXING_SA_EMAIL`   | Fully optional (§1.8). `client_email` from the GCP service-account JSON key. Empty → the indexing service is in no-op mode, the deploy is not blocked.                                  |
| `GOOGLE_INDEXING_SA_KEY_B64` | Fully optional (§1.8). base64(`private_key` PEM) from the same JSON key, one line.                                                                                                      |
| `PUBLIC_LANDING_ORIGIN`      | Fully optional (§1.8). Needed only if the landing base URL changes — the code already has the default `https://cheekycheese.tech`.                                                      |
| `CLOUDFLARE_AI_TOKEN`        | Fully optional until the resume-generation layer is merged (§1.9). Rights `Workers AI — Read` + `Workers AI — Edit`. Every deploy checks its working state (does not block the deploy). |
| `CLOUDFLARE_ACCOUNT_ID`      | The Cloudflare account ID (§1.9) — not a secret in essence, but set up through the same channel as the token above.                                                                     |
| `ETHERSCAN_API_KEY`          | Optional for the boot, needed for on-chain payouts. An Etherscan API V2 key (etherscan.io → API Keys). Empty → the deploy warns and every on-chain payment answers 503.                 |

> `GITHUB_TOKEN` (for the GHCR login in deploy) is generated by GHA automatically — no need to add it.
>
> `S3_USE_SSE` is **not in** the secrets list — it is hardcoded `false` right in `deploy.yml`
> (the write-env step), because our prod provider is Cloudflare R2 (see §1.5). Change it only when migrating to AWS S3.
>
> **The `crm-backups` token is NOT in this list, deliberately** — it lives ONLY in
> `/etc/crm-backup.env` on the VPS, never in GitHub Secrets (§1.5, §8). `AWS_ACCESS_KEY_ID`/
> `AWS_SECRET_ACCESS_KEY` above are a separate, documents-only token.

**Secret generation commands:**

```bash
openssl rand -base64 48   # JWT_SECRET, SESSION_SECRET
openssl rand -base64 32   # CREDENTIALS_ENC_KEY, POSTGRES_PASSWORD
```

---

## 4. TLS — configuring the certificate on the VPS

### Option A (recommended): Cloudflare Origin Certificate

The Origin Certificate is issued in the Cloudflare Dashboard (§1.2, step 6) and is valid for 15 years.
Cloudflare → Full (strict) terminates TLS at the edge and establishes a new TLS connection to the VPS.

> **Order MATTERS (we avoid a plaintext CF→origin window):** bring up 443 on the origin (origin cert +
> uncommented `listen 443 ssl`) and switch Cloudflare to **Full (strict)** BEFORE you
> enable Proxied / switch the NS to live traffic. If you enable Proxied while the origin is still `Flexible`/only-:80,
> the CF→origin leg will go over HTTP. After a valid origin cert, immediately uncomment HSTS in
> `security-headers.conf`.

```bash
# On the VPS — create a directory for the certs:
mkdir -p /etc/nginx/certs

# Copy the files downloaded from the Cloudflare Dashboard:
# origin-cert.pem → contains the certificate (CF issues .pem or .crt)
# origin-key.key  → the private key
scp origin-cert.pem root@<VPS_IP>:/etc/nginx/certs/cheekycheese.tech.crt
scp origin-key.key  root@<VPS_IP>:/etc/nginx/certs/cheekycheese.tech.key
# For app.* you can use the same wildcard cert (*.cheekycheese.tech):
cp /etc/nginx/certs/cheekycheese.tech.crt /etc/nginx/certs/app.cheekycheese.tech.crt
cp /etc/nginx/certs/cheekycheese.tech.key /etc/nginx/certs/app.cheekycheese.tech.key

chmod 600 /etc/nginx/certs/*.key
```

After placing the certs, uncomment the `listen 443 ssl` blocks in:

- `nginx/conf.d/crm.conf`
- `nginx/conf.d/landing.conf`

And uncomment the HSTS header in `nginx/conf.d/security-headers.conf`.

In `docker-compose.prod.yml` uncomment the `volumes:` section of the nginx service:

```yaml
volumes:
  - /etc/nginx/certs/cheekycheese.tech:/etc/nginx/certs/cheekycheese.tech:ro
  - /etc/nginx/certs/app.cheekycheese.tech:/etc/nginx/certs/app.cheekycheese.tech:ro
```

### Option B: Let's Encrypt (certbot)

```bash
# On the VPS (nginx must be stopped for standalone mode):
docker compose -f /opt/crm/docker-compose.prod.yml stop nginx
apt install -y certbot
certbot certonly --standalone \
  -d cheekycheese.tech -d www.cheekycheese.tech
certbot certonly --standalone \
  -d app.cheekycheese.tech
```

Renewal every 90 days — set up `cron` or a `systemd timer`:

```bash
# /etc/cron.d/certbot-renew
0 3 1 * * root certbot renew --pre-hook "docker stop crm-nginx-1" \
                               --post-hook "docker start crm-nginx-1"
```

---

## 5. Drizzle migrations in production [UNTESTED]

> The `db:push` (drizzle-kit push) strategy — idempotent schema synchronization.
> Safe to re-run. **Do NOT run `db:seed` in production.**

Current production strategy: the `deploy.yml` workflow has a step that attempts to run
`drizzle-kit push` inside the running API container. However, `drizzle-kit` is a dev
dependency and is **absent from the prod image of the API** (which is run through `pnpm deploy --prod`).

**Practical solution (recommended until automation):**

```bash
# On the VPS after `docker compose up -d`:
# Temporarily add DATABASE_URL from .env.production and run push via node:

docker run --rm \
  --network crm_backend \
  --env-file /opt/crm/.env.production \
  node:22-alpine \
  sh -c "
    npm install -g drizzle-kit &&
    # Need the schema — mount it or use another approach
    echo 'Requires schema files — use approach below'
  "
```

**A more reliable approach (once on a schema change):**

```bash
# Locally, with DATABASE_URL pointing to production via an SSH tunnel:
ssh -L 5433:postgres:5432 <VPS_USER>@<VPS_HOST> -N &
DATABASE_URL=postgresql://crm_user:<POSTGRES_PASSWORD>@localhost:5433/crm_db \
  pnpm --filter @crm/api db:push
kill %1  # stop the tunnel
```

**Long-term solution (Coder task):** add `drizzle-kit` as a runtime dep in
the prod image of the API or create a separate migrate container in `docker-compose.prod.yml`.

### 5.1 Database roles in the deploy: apply order and how the `crm_app` credential reaches the VPS

**Apply order inside the "Pull, up, migrate, health-check via SSH" step** (positions count distinct
manual files in textual order, which is execution order; 66 distinct files run in that one step,
derived from the script on 2026-10-27 with the wiring guard's own `applied_commands()`; re-derive
rather than trust the numbers, they shift whenever a file is added above):

| Position | File                                                   | Why it sits there                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1        | `2026-10-18_db_roles.sql`                              | Roles first: the grants file and the append-only triggers file need them                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 51       | `2026-10-04_multiple_salary_transactions_prepare.sql`  | Creates `salary_month_initializations`; must precede the grants. Back-compat                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 52       | `2026-10-17_job_opportunities_store.sql`               | Creates the job-store tables                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 55       | `2026-10-24_job_run_single_flight.sql`                 | Needs `job_collection_runs` and `job_account_meters` (position 52); before the grants and both checks. One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 56       | `2026-10-24_job_sources_manifest_delta.sql`            | Writes `job_sources` columns position 52 adds, so AFTER it (not after the 2026-10-05 seed); TEMP tables. One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 57       | `2026-10-24_job_source_hosts.sql`                      | Creates `job_source_hosts`, so before the grants. One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 58       | `2026-10-24_job_sources_host_keys.sql`                 | Needs `job_source_hosts` (57) and the delta's `manifest_id` (56). One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 59       | `2026-10-25_job_record_store.sql`                      | Creates the job record-store tables, so before the grants. One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 60       | `2026-10-27_transactions_tx_date_not_null.sql`         | Permanent, idempotent; fails the deploy on any NULL `tx_date` before the swap. Creates no relation. One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 60b      | `2026-11-02_job_source_records_source_id.sql`          | Adds `job_source_records.source_id` + FK + index, backfills; after the record store, grants nothing. One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 60c      | `2026-10-31_job_run_metrics_slowdown.sql`              | Run-metrics columns + `job_sources.slowdown_level` (backlog 434). Creates no relation. One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 60d      | `2026-10-31_job_source_health_events.sql`              | Creates append-only `job_source_health_events` (A-log); before the grants (unconditional grant). One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 60e      | `2026-11-02_job_sources_inventory_uniqueness.sql`      | ATS `(type, namespace)` unique index; fails on a duplicate or empty namespace (audit first). One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 60f      | `2026-11-04_job_queue_submissions_per_senior.sql`      | Per-senior `job_queue_assignments` key; hand-applied before backlog 434, re-apply is a no-op. One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 60g      | `2026-11-04_job_opportunities_evaluation_verdict.sql`  | Verdict enum + evaluation columns; hand-applied before backlog 434, re-apply is a no-op. One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 60h      | `2026-11-05_job_opportunities_role_family.sql`         | `job_opportunities.role_family`; hand-applied before backlog 434, re-apply is a no-op. One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 60i      | `2026-11-05_job_opportunities_manual_team.sql`         | `manual_team_id` + `resume_id` FKs; hand-applied before backlog 434, re-apply is a no-op. One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 60j      | `2026-11-06_job_model_health.sql`                      | Creates the two model-health tables (class A) and widens their route and flag CHECKs in place (re-runnable, widening only); before the grants (unconditional grant). One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 60k      | `2026-11-14_senior_availability.sql`                   | Creates `senior_availability` (class A); before the grants (unconditional grant). One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 60l      | `2026-11-11_senior_resumes_verification.sql`           | Adds the verified-resume columns + enum to `senior_resumes`; before the swap, grants nothing. One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 60m      | `2026-11-16_senior_resumes_recheck_needed.sql`         | Adds `recheck_needed_at` to `senior_resumes`; before the swap, grants nothing. One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 60ma     | `2026-11-24_senior_resumes_header.sql`                 | Adds `header` (HR's resume header overrides) to `senior_resumes`; after 60m, before the swap, grants nothing. One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 60n      | `2026-11-17_technical_roles.sql`                       | Role columns on `users` + `job_opportunities`, creates `job_role_classifications` (class A); before the grants. One tx                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 60o      | `2026-11-18_job_opportunities_role_pending_index.sql`  | Partial index `idx_job_opportunities_role_pending` for the role-AI PENDING candidate scan; needs `role_status` from 60n (42703 otherwise). Creates no relation. One tx                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 60p      | `2026-11-19_role_status_out_of_scope.sql`              | Widens `ck_job_opportunities_role_status` to include OUT_OF_SCOPE; before the swap, grants nothing. One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 60pa     | `2026-11-21_job_opportunities_salary.sql`              | Five nullable salary columns + three CHECKs + partial index on `job_opportunities`; after 60p, before the swap (else 42703). Creates no relation. One tx                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 60q      | `2026-11-19_interview_stage_submitted.sql`             | Adds `SUBMITTED` to `interview_stage` before `HR_SCREEN`; before the swap (else 22P02). Own tx: a new value cannot be USED in the tx that adds it. No relation. IRREVERSIBLE                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 60r      | `2026-11-19_interviews_job_opportunity.sql`            | Nullable `interviews.job_opportunity_id` FK + partial unique index `uq_interviews_job_opportunity_senior`; after 60q, before the swap (else 42703). Creates no relation. One tx                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 60s      | `2026-11-21_tailored_resumes.sql`                      | Creates `tailored_resumes` (class A) and the `user_audit_log_action_created_at_idx` index (daily cap count); before the grants (unconditional grant). The table is inert until `TAILORED_RESUME_ENABLED`; the index builds on the first deploy (a brief write lock on `user_audit_log`). One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 60sa     | `2026-11-24_job_opportunity_relevance.sql`             | Creates `job_opportunity_relevance` (class A, Jev fit grade per vacancy-senior pair); before the grants (unconditional grant). The table is inert until `JOB_RELEVANCE_AI_ENABLED`. Rollback: no drop needed, nothing reads the table with the flag off. One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 60t      | `2026-11-23_remove_muse_api.sql`                       | Deletes the MUSE_API source, runs and health events (owner A3, the one sanctioned append-only exception) and rebuilds `job_source_type` without MUSE_API; as POSTGRES_USER (toggles the row-guard trigger), before the swap (new enum has no MUSE_API). Creates no relation. One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 60ta     | `2026-11-25_job_queue_entries_published_at.sql`        | Adds nullable `published_at` (the published-sort snapshot) and `published_order_key` (its stored order, `>= 0`) to `job_queue_generation_entries`, plus the unique index `uq_job_queue_generation_entries_published_order (generation_id, published_order_key)`; before the swap (the new API writes both on every queue publish and reads them on every list). Creates no relation, grants nothing. Rollback: the old API neither reads nor writes these columns, so leaving them is safe; to remove them, after the old image is back run the file header's rollback: `DROP INDEX IF EXISTS uq_job_queue_generation_entries_published_order;` then `ALTER TABLE job_queue_generation_entries DROP COLUMN IF EXISTS published_order_key, DROP COLUMN IF EXISTS published_at;`. One transaction                                                                                                                                                                                                                                                                       |
| 60tb     | `2026-11-27_accountant_role_retire.sql`                | Deletes the ACCOUNTANT contract templates created before 2026-11-29 00:00 UTC (owner A3 Q-C). Refuses first, deleting nothing, when an ACCOUNTANT template is newer than that cutoff or when any row references one (every FK onto `contract_templates` is read from `pg_constraint`; a multi-column FK refuses too); then fails while any `users.role` / `contract_templates.target_role` holds ACCOUNTANT. Before the swap and before PR 1d's `role` rebuild. Compares through `::text`. Creates no relation. Rollback: none from the file (owner backup). One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 60tba    | `2026-11-28_role_type_drop_accountant.sql`             | Rebuilds the `role` enum type without ACCOUNTANT (manager-role plan PR 1d, owner Q-B: recreate): `role_new` from `pg_enum` minus the label, every `role` column converted through `::text` (indexes rebuilt), old type dropped without CASCADE, renamed back, owner and defaults restored. Refuses on an unknown dependent of the type, on any row still holding ACCOUNTANT, or on an index/default naming the label. Right after 60tb and before the swap. ACCESS EXCLUSIVE on `users` / `contract_templates` (small), `lock_timeout` 10s. No-op once the label is gone. Rollback: `ALTER TYPE role ADD VALUE 'ACCOUNTANT'` in its own file. One transaction                                                                                                                                                                                                                                                                                                                                                                                                         |
| 60tbb    | `2026-11-29_role_manager.sql`                          | Adds the MANAGER label to the `role` enum type (manager-role plan PR 2): `ALTER TYPE role ADD VALUE IF NOT EXISTS 'MANAGER'`, the only statement in the file, because a value added by `ADD VALUE` cannot be used before its transaction commits. Right after 60tba (either order is safe: 60tba copies the labels from `pg_enum`) and before the swap: the new API writes and reads MANAGER. No-op on replay. Rollback: none in place (Postgres cannot drop an enum label); leave it while no row holds MANAGER, or rebuild the type the way 60tba does. One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 60tbc    | `2026-11-30_manager_scope_columns.sql`                 | Adds nullable `projects.manager_id`, `teams.manager_id` and `users.created_by_id` (manager-role plan PR 3), each an FK to `users(id)` `ON DELETE SET NULL` (constraint names as `drizzle-kit push` derives them); no default, no backfill, so no table rewrite (the FK validation scans the small tables). Re-creates the `SELECT *` views `visible_projects` / `confirmed_projects` so they carry `manager_id`. Right after 60tbb and before the swap: the new API reads and writes the columns; the old API ignores them. No-op on replay. Rollback (after the API is back below PR 3): `DROP COLUMN IF EXISTS` of the three columns, per the file header. One transaction                                                                                                                                                                                                                                                                                                                                                                                          |
| 60tbd    | `2026-12-02_telemetry_main_thread_stall.sql`           | Adds the `main_thread_stall` label to the `telemetry_event_type` enum: `ALTER TYPE telemetry_event_type ADD VALUE IF NOT EXISTS 'main_thread_stall'`, one statement. Right after 60tbc and before the swap: the new API inserts a telemetry batch in one statement, so one unknown label fails the whole batch. No-op on replay. Rollback: none needed (an unused label is harmless). One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 60tbe    | `2026-12-02_transactions_period_month.sql`             | Adds nullable `transactions.period_month` (`varchar(7)`, `YYYY-MM` in Europe/Kyiv; manager-role plan PR 4) and re-creates the `SELECT *` view `non_deleted_transactions` with it, each only on the first apply (while its relation lacks the column): a replay takes no ACCESS EXCLUSIVE lock and leaves the view alone. Backfills every NULL row in ordered steps (SALARY from `salary_month`; plain rows and batch incomes from the Kyiv month of `tx_date`; payout batch rows from the batch's latest income period; company IOUs from their batch / source income / obligation creation month; pre-ADR closing rows from the IOU they close; the rest from `tx_date`), then raises with the NULL count if any row is left. Right after 60tbd and before the swap: the new API writes the column on every insert. Replay stamps only rows still NULL. Rollback: leave the column (nullable, unread below PR 4); dropping it needs the view dropped first and 2026-08-03 view + 61 grants re-applied. Once 60tbf has run, the column is NOT NULL: see its rollback. |
| 60tbf    | `2026-12-03_transactions_period_month_not_null.sql`    | Sets `transactions.period_month` NOT NULL (manager-role plan PR 4b). Permanent, idempotent: a three-way guard on `information_schema.columns` raises when the column is missing, prints a NOTICE and takes no table lock when it is already NOT NULL, and otherwise raises with the NULL-row count (count only) before the `SET NOT NULL`. `lock_timeout` 10s bounds the one ACCESS EXCLUSIVE lock of the first apply. Right after 60tbe (whose replay stamps old-image rows) and before the swap. The view `non_deleted_transactions` needs nothing (a view column carries no NOT NULL). Rollback: `ALTER TABLE transactions ALTER COLUMN period_month DROP NOT NULL`; needed only before running an image below PR 4, whose transaction inserts omit the column.                                                                                                                                                                                                                                                                                                    |
| 60tbg    | `2026-12-03_manager_share_snapshot.sql`                | Adds nullable `users.manager_share_percent`, `teams.manager_share_percent_override`, `projects.manager_share_percent_override` and the income snapshot `transactions.manager_id` (FK `users`, `ON DELETE SET NULL`) / `manager_share_percent` / `manager_share_percent_source` (manager-role plan PR 5a), and re-creates the `SELECT *` views `visible_projects`, `confirmed_projects` and `non_deleted_transactions` with them. No backfill. Each step runs only while its object is missing; raises naming any column still missing. Right after 60tbf and before the swap: the new API reads and writes the columns. Rollback: leave the columns (nullable, unread below PR 5a); dropping them needs the three views dropped first and the 2026-11-30 + 2026-08-03 views + 61 grants re-applied.                                                                                                                                                                                                                                                                   |
| 60tbh    | `2026-12-06_expense_attribution.sql`                   | Creates the enum types `expense_category` (`CURRENCY_CONVERSION`, `TRANSFER_FEE`, `TAX`, `OTHER`) and `expense_scope` (`PROJECT`, `GENERAL`, `MANAGER_SETTLEMENT`) and adds nullable `transactions.expense_category` / `expense_scope` (manager-role plan PR 5c), and re-creates the `SELECT *` view `non_deleted_transactions` with them. No backfill (legacy expenses keep their category in `receiver_label`). Each step runs only while its object is missing; raises naming any type or column still missing. Right after 60tbg and before the swap: the new API reads and writes the columns. Rollback: leave the columns and types (nullable, unread below PR 5c); dropping them needs the view dropped first and the 2026-08-03 view + 61 grants re-applied.                                                                                                                                                                                                                                                                                                  |
| 60tbh1   | `2026-12-28_drop_salary_override_columns.sql`          | Drops the dead columns `project_finance_settings.junior_salary_override` and `transactions.salary_override_conflict` (owner decision 2026-12-27) and re-creates the `SELECT *` view `non_deleted_transactions` with the owner, options and grants it had. Refuses, with nothing changed, when a row holds a value in either column. `lock_timeout` 10s; locks the view before its table, as readers do; a replay finds no column and takes no lock on a table. Right after 60tbh (an older copy of that file adds the flag again) and before the swap. Rollback: the `image_tag` workflow refuses every commit without this file, so an image from before it needs the "Emergency SSH path" (applies no DDL). An image from before the columns left the Drizzle schema selects both: first add them back and re-create the view (statements in the file header), then run no deploy workflow, merges and the Sunday rebuild included, until this file is reverted in `main`, because it drops the columns again before the swap, while that image is live.            |
| 60tbi    | `2026-12-07_transaction_type_manager_payout.sql`       | Adds the label `MANAGER_PAYOUT` to `transaction_type` (manager-role plan PR 7a: a manager's payout, CASH in the profit layer, the tenth company-account ledger term when paid from the company account). One statement, one transaction (the label is usable once it commits); `lock_timeout` 10s. Idempotent (`ADD VALUE IF NOT EXISTS`). Right after 60tbh and before the swap: the new API names it in the ledger SUM. Rollback: leave the label (an older API runs while no row holds it); Postgres cannot drop a label in place.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 60tbj    | `2026-12-09_users_admin_until.sql`                     | Adds nullable `users.admin_until` (`date`, no default; manager-role plan PR 9: the last day a former admin partner was an ADMIN). No backfill: every row keeps NULL. No view selects `users.*`. Idempotent (`ADD COLUMN IF NOT EXISTS`), one transaction. Right after 60tbi and before the swap: the PR 9 API names the column in every `users` select. Rollback: `ALTER TABLE users DROP COLUMN IF EXISTS admin_until;` only after the API is rolled back below PR 9.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 60tbk    | `2026-12-09_transactions_party_indexes.sql`            | Creates `idx_transactions_sender_id` and `idx_transactions_receiver_id` (plain b-tree, not CONCURRENTLY: one transaction; manager-role plan PR 9, speeds the `sender_id = $1 OR receiver_id = $1` reads). Idempotent (`CREATE INDEX IF NOT EXISTS`). Right after 60tbj and before the swap; correctness does not depend on it. Rollback: `DROP INDEX IF EXISTS` both.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 60tbl    | `2026-12-07_finance_create_idempotency.sql`            | Creates the partial unique indexes `uq_transactions_expense_idempotency_key`, `uq_transactions_admin_transfer_idempotency_key` and `uq_transactions_company_deposit_idempotency_key` on `transactions(idempotency_key)` (redesign plan Task 1.1: stops two concurrent creates with one key). Plain build, one transaction, ten lock attempts of 2s: if a long writer blocks them all, the deploy fails before the swap; re-run. Idempotent (`IF NOT EXISTS`). Right after 60tbk and before the swap. Rollback: `DROP INDEX IF EXISTS` all three; never drop the column.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 60tbla   | `2026-12-25_finance_read_indexes.sql`                  | Creates `idx_payout_requests_senior_id`, `idx_transactions_payout_request_id` and `idx_transactions_recipient_id` (backlog 369). Enables a disabled `trg_transactions_salary_creation_intent_immutable` again, puts an edited view `non_deleted_transactions` back, and gives a `WARNING` for a finance index that is not valid or has another definition (backlog 562): rebuild that index by hand. Plain build, one transaction, ten lock attempts of 2s: a blocked build fails the deploy before the swap; re-run. After every file that adds a column to `transactions`, before the grants. Rollback: `DROP INDEX IF EXISTS` all three.                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 60tbm    | `2026-12-16_payout_wallet_switch_guard.sql`            | S2 payout wallet-switch guard (company-account removal plan §5 S2, gate 1; see §5.3). One `DO` block, one transaction, `lock_timeout` 10s. First run only (no run marker): refuses with aggregate counts when a `PENDING` payout request exists (Q-M), an active ADMIN's USDT wallet equals the company wallet, a payout request has more than one `PAYOUT_CONFIRMED` row (Q-N), or a `PENDING` obligation is already partly settled from the company account; then creates `uq_transactions_payout_confirmed_per_request` and sets the marker (its index comment). Later runs print a NOTICE and skip. Creates no relation. Right after 60tbl and before the swap. Copied only when the deployed commit has it (not hard-required); a rollback without the file skips it. Rollback: image rollback is safe, leave the index and its comment.                                                                                                                                                                                                                         |
| 60tc     | `2026-11-28_nbu_daily_rates.sql`                       | Creates `nbu_daily_rates` (class A, the official NBU USD/UAH and EUR/UAH rate of one past day, no personal data); before the grants (unconditional grant, else 42P01). Until applied the API prices past days at the live rate with `stale=true`. Rollback: none needed; by hand `DROP TABLE IF EXISTS nbu_daily_rates;` (loses only cached rates). One transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 60td     | `2026-12-06_retained_iou_close_backup.sql`             | Creates `_retained_iou_close_backup_20261206` (class E: ids and the prior `funding_source` of the IOUs 66a closes; no app grant); before the grants. Idempotent, one transaction. Runs on a rollback deploy too (it never sets 66a's marker; the privileges check fails on a missing classified table). Rollback: none needed (an empty table; never drop it after 66a ran: it is 66a's rollback source). De-wire with 66a after the prod run                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 60te     | `2026-12-21_company_details.sql`                       | Creates the one-row table `company_details` with its seed row, and the nullable `employee_contracts.company_details_snapshot` column; before the grants (unconditional grant, else 42P01) and before the swap (the new API reads both). Safe to replay: the seed is inserted only when the row is absent, so edited values are never overwritten. One transaction, `lock_timeout`. Rollback: first return contracts marked ready with edited details to draft (the old code would sign them with the old constants), then merge a revert PR of the application code only: keep this SQL file, its wiring, the Drizzle declarations and the privilege class. Keep both objects (they hold edited details and frozen contract copies)                                                                                                                                                                                                                                                                                                                                   |
| 61       | `2026-10-18_db_grants.sql`                             | After EVERY file that creates a table, view or sequence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 62       | `2026-10-17_job_opportunities_store_indexes.sql`       | Indexes only, creates no relation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 62a      | `2026-11-02_job_dirty_work_pending_partial.sql`        | `CREATE INDEX CONCURRENTLY`, so NOT one transaction; creates no relation. Sweeps + refuses an INVALID index (§9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 62b      | `2026-11-03_job_dirty_work_partition_partial.sql`      | `CREATE INDEX CONCURRENTLY`, so NOT one transaction; creates no relation. Sweeps + refuses an INVALID index (§9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 62c      | `2026-12-15_job_collection_runs_quarantined.sql`       | Adds `job_collection_runs.quarantined` and rebuilds the three count CHECKs with it (backlog 471). After the store DDL and its indexes file, before the swap (the new API writes the column on every run finish). One transaction, `lock_timeout` 10s; creates no relation. Replay-safe (`ADD COLUMN IF NOT EXISTS`, each CHECK `DROP IF EXISTS` + `ADD`). Rollback: the file's ROLLBACK header                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 62d      | `2026-12-15_membership_indexes.sql`                    | `team_members` / `project_members` indexes (backlog 16, 369b). The partial unique active-pair index is created only when no duplicate active pair exists, else a WARNING and the deploy continues (audit SELECT in the file). One transaction, ten lock attempts of 2s; creates no relation. Idempotent (`IF NOT EXISTS`). Rollback: `DROP INDEX IF EXISTS` all four                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 62e      | `2026-12-15_interviews_senior_index_archived_by.sql`   | `interviews(senior_id)` index and the nullable `interviews.archived_by` column, FK to `users` `ON DELETE SET NULL` (backlog 476, 468). Before the swap (the new API names the column in every `interviews` select). One transaction, `lock_timeout` 10s; creates no relation. Idempotent (`IF NOT EXISTS`, the FK behind a `pg_constraint` check). Rollback: the file's ROLLBACK header                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 62f      | `2026-12-19_interviews_resubmitted_at.sql`             | The nullable `interviews.resubmitted_at` column (backlog 468). Before the swap (the new API names the column in every `interviews` select). One transaction, `lock_timeout` 10s; creates no relation. Idempotent (a catalog check). Rollback: the file's ROLLBACK header                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 62g      | `2026-12-22_senior_resumes_pdf_render_claimed_at.sql`  | The nullable `senior_resumes.pdf_render_claimed_at` column (backlog 459). Before the swap (the new API names the column in every `senior_resumes` select). One transaction, `lock_timeout` 10s; creates no relation. Idempotent (a catalog check). Rollback: the file's ROLLBACK header                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 62h      | `2026-12-22_senior_resumes_verified_text_latin.sql`    | The nullable `senior_resumes.verified_text_latin` and `verified_text_latin_at` columns (backlog 489). Before the swap (the new API names both in every `senior_resumes` select). One transaction, ten lock attempts of 2s each; creates no relation. Idempotent (a catalog check). No backfill: the first tailored-resume read of a row fills them. Rollback: the file's ROLLBACK header                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 62i      | `2026-12-23_manager_payout_idempotency.sql`            | Creates the partial unique index `uq_transactions_manager_payout_idempotency_key` (backlog 529). Before the swap (the new API writes the manager payout key; without the index two concurrent requests with one key book two payouts). After `2026-12-07_transaction_type_manager_payout.sql` (the label). Ten lock attempts of 2s; replays take no lock.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 65       | `2026-10-18_db_privileges_check.sql`                   | First run: before the container swap, so a drift fails while the old API serves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 66       | `2026-10-04_multiple_salary_transactions_activate.sql` | Breaking half, must follow the swap and the health gate; creates no relation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 66a      | `2026-12-06_retained_iou_close.sql`                    | ONE-TIME data-fix (owner decision 2026-12-05, after #1594): closes the open company IOUs booked before #1594 for a share the payer kept (tx PAID + `RETAINED`, obligation CANCELLED). After the swap and the health gate (the #1594 API is live); creates no relation. One transaction, fail-loud counts; the backup table comment is the run marker, so later deploys print `already applied`. Skipped on a rollback deploy (no marker set). Details: §5.2. Data rollback SQL: the file header. De-wire with 60td into `KNOWN_NOT_WIRED` after the prod run                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 66b      | `2026-12-07_cash_manager_snapshot_backfill.sql`        | ONE-TIME data-fix (manager-role plan PR 7a): copies the income's manager snapshot onto the IOU and cash rows of a period after `2026-11` written before PR 7a (through `source_income_transaction_id`, or through the payout batch), only where `manager_id IS NULL`. After the swap and the health gate (the PR 7a API is live); creates no relation. One transaction, fail-loud on a mismatched manager, aggregate counts only. Idempotent (a replay writes nothing). Skipped on a rollback deploy. Data rollback: the file header. De-wire into `KNOWN_NOT_WIRED` after the prod run                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 66c      | `2026-12-27_onchain_claim_backfill.sql`                | ONE-TIME data-fix (#1688): writes the missing `consumed_tx_hashes` claims of old settled incomes and salaries. Runs after the swap and the health gate, in one transaction; creates no relation. Right before the deploy run `apps/api/drizzle/manual-private/2026-12-27_onchain_claim_listing.sql` (read-only) and compare its fingerprint: any other set, or a transfer an ADMIN released, is refused. **First run: the log must say `claims written`; then the listing shows none of these rows, and `claims_of_the_backfill` is the number of its earlier rows with no holder and `shared = false`.** `nothing to claim` or `already applied, skipped` on the first run means nothing was written. **On a refusal** nothing is written, but the new code is live, the deploy is red without its final privileges check, and later deploys stop here (a rollback deploy skips the step); ways out: file header, "WHEN IT REFUSES". A replay writes nothing. Data rollback: file header. De-wire into `KNOWN_NOT_WIRED` after the prod run                          |
| 66d      | `2026-12-27_onchain_claim_backfill_tron.sql`           | ONE-TIME data-fix (#1721): row 66c for the transfers that a tronscan.org link names. Same transaction, refusals, log checks, replay and way back as 66c. Its read-only listing: `apps/api/drizzle/manual-private/2026-12-27_onchain_claim_listing_tron.sql`. The log line of the first run is `tron claim backfill: claims written`. De-wire into `KNOWN_NOT_WIRED` after the prod run                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| (end)    | `2026-10-18_db_privileges_check.sql` (second run)      | The last database step, after the post-cutover `drop_cascade_origin` marker re-run, so the END state is what is validated                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

**The one-time `2026-10-25_tx_date_kyiv_backfill.sql` (backlog 338) is no longer in this order.** It was applied
on production on 2026-10-26 (deploy run 40319307008) and then de-wired: it is in `KNOWN_NOT_WIRED`, the deploy
does not copy it, and the rollback preflight does not require it. Its backup table
`_tx_date_kyiv_backfill_backup_20261025` stays (privilege class E) and is never dropped. Manual health query,
read-only, run by the owner through `ssh crm-vps`:

```sql
SELECT count(*) FROM transactions WHERE tx_date IS NULL;   -- must be 0
```

A non-zero count means some writer persists a NULL `tx_date` again: find and fix that writer, then fix the rows
by hand. To roll the backfill back, follow the ROLLBACK ORDER in the file's header; its step 1 (de-wiring) is
already done.

**Since `2026-10-27_transactions_tx_date_not_null.sql` (backlog 338, final step) the database itself refuses a NULL
`tx_date`**, so a writer that tries one now fails its insert instead of persisting it. The file stays wired
permanently: it is idempotent (already NOT NULL prints a NOTICE and writes nothing) and, on its first apply, RAISES
with the NULL-row count if any row still has `tx_date IS NULL`, failing the deploy before the container swap. Run
the query above before that first deploy. The file also sets `lock_timeout = '10s'`: if the still-serving old API
holds a lock on `transactions` longer than that, the step fails with `lock_not_available` (55P03) instead of
queueing every read and write behind the ALTER. That failure is harmless — nothing was changed, the deploy stops
before the swap and the old API keeps serving — so simply retry the deploy. Schema rollback, if ever needed (owner, through `ssh crm-vps`):
`ALTER TABLE public.transactions ALTER COLUMN tx_date DROP NOT NULL;` — then de-wire the file, or the next deploy
re-adds the constraint. Rolling back only the API image needs no schema rollback: every image since #1158 writes a
non-null `tx_date`.

Two invariants, both enforced by `scripts/devops/check-prod-ddl-wiring.py` (it derives the apply order
from `deploy.yml` and reads each file's SQL, with no list of file names): a file whose first
application comes after the grants may not create a table, view, materialized view or sequence
(`GRANTS-AFTER-CREATORS`), and the privileges check must be the last file psql applies
(`CHECK-LAST`). The `drop_cascade_origin` marker is re-applied at the very end as a post-cutover
sweep; its `CREATE TABLE IF NOT EXISTS` already ran at its first application far above the grants, so
that re-run is allowed, but it is exactly why the final check sits after it. Moving the `prepare` file ahead of the grants
means a fresh database ends the deploy with every relation granted, instead of relying on production
already having the table. What was traded: `prepare` now runs a few steps earlier (it is
backward-compatible, so this is safe), and the check runs twice (the extra run costs one read-only
query; it keeps the fail-before-swap property that a single end-of-script check would lose).

**Rollout step 5 handoff for the app credential** (not wired yet; the secret does not exist yet):

1. The owner adds the repository secret `CRM_APP_DB_PASSWORD` (`openssl rand -hex 32`). The collector's
   `CRM_COLLECTOR_DB_PASSWORD` (GUC `crm_roles.collector_verifier`) follows the same way later.
   There is no owner secret: rotating `crm_user` is a deliberate manual owner step, not part of the
   deploy (roles file header, "WHY `crm_user`'s OWN PASSWORD IS NOT SET HERE").
2. On the runner, in the deploy job: a sparse `actions/checkout@v7` of
   `apps/api/src/database/privileges/scram-verifier.cli.mjs` (`persist-credentials: false`), then one
   step with the password in its own `env:` runs `printf %s "$CRM_APP_DB_PASSWORD" | node <cli>.mjs`
   (stdin, so no argv), masks the result with `::add-mask::`, and writes `CRM_APP_DB_VERIFIER` to
   `$GITHUB_ENV`.
3. The runner reaches the VPS through the existing `envs:` passthrough of the ssh step (add the name
   `CRM_APP_DB_VERIFIER`, as `GHCR_TOKEN` already does). Only the verifier travels; the password never
   reaches the VPS.
4. On the VPS the roles file is applied as
   `PGOPTIONS="-c crm_roles.app_verifier=${CRM_APP_DB_VERIFIER}" docker compose ... exec -T -e PGOPTIONS postgres psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 < "$DB_ROLES_FILE"`.
   The variable names are the script's own, `PGUSER` and `PGDB` (not `PGDATABASE`). `-e PGOPTIONS` is the
   name only; `-e NAME=value` and `psql -v name=value` would put the value in argv.
5. Nothing reaches a command line, a process list or the server log: the verifier is stdin on the
   runner, an environment value afterwards, and a startup `options` parameter at the server (not a
   statement, so not in `log_statement` output or a failing statement's logged text).

To confirm at rollout rather than assume: `docker compose exec -e NAME` pass-through on the VPS's
compose version, and `ps -ef` during the apply showing no `SCRAM-SHA-256`.

### 5.2 One-time retained IOU close (PR #1596): runs once, skipped on a rollback

**What it does.** `2026-12-06_retained_iou_close.sql` (row 66a) closes the open company IOUs booked
before #1594 for a share the payer already kept: it gives each one the shape a new row gets (transaction
`PAID` + `funding_source = 'RETAINED'`, obligation `CANCELLED`). It closes an IOU only when it is
clean: open, untouched by money, not legacy, in USDT, and its obligation amount equals its transaction
amount (`pending_obligations.amount = transactions.amount`). "Legacy" means booked
(`transactions.created_at`) before the constant `markers_live_from` = 2026-08-23 00:00 UTC: the money
markers reached prod with PR #599 on 2026-08-22, so an earlier payment may have left no trace. The match
rule, per payout request: every payer IOU of the request that is open or money touched must be clean,
and the SUM of those clean IOUs must match what the payer kept within one cent in both directions,
inclusive (`abs(sum - kept) <= 0.01`; a difference of exactly 0.01 still closes). A payer with a
money-touched company IOU that has no payout link gets none of its IOUs closed. Everything else is left
alone and counted. Its backup table `_retained_iou_close_backup_20261206` is created by
`2026-12-06_retained_iou_close_backup.sql` (row 60td) before the grants.

**When it runs.** In `scripts/devops/deploy-stack-on-vps.sh`, after the container swap and the health
gate, before the final privileges check. One transaction with `lock_timeout` 5 s. On a first run it locks
the rows it reads in the live API's order: obligations first (`ORDER BY id FOR UPDATE`), then
transactions (`ORDER BY id FOR UPDATE`), in two statements — the same order as `settleObligationInTx`
and the edit cascade (obligations, then transactions, each by id). That ordering is checked by review,
not by a test; the only executed lock test is the `lock_timeout` failure (55P03) while a live
transaction holds a row the close reads. Any failure (a lock wait over 5 s, a count mismatch) rolls everything back and fails the
deploy, so retry the deploy.

**When it is skipped.**

- **Already applied.** The run marker is the comment on the backup table, written in the same
  transaction as the close (even when nothing is closed). Every later deploy prints the "already applied"
  line below and changes nothing.
- **Rollback deploy** (`workflow_dispatch` with `image_tag` set). A rollback never runs a one-time data
  change: it restores a known state, it does not move data forward. deploy.yml passes
  `DEPLOY_IS_ROLLBACK=true` to the VPS script, which does not call psql for the close, so the marker is
  not set and the next forward deploy runs it. The first layer is the hard-required rollback preflight:
  it refuses a rollback target older than this wiring, so a rollback image always has the #1594 API.
  The skip is the second layer. The deploy log shows:
  `::notice::retained IOU close SKIPPED: rollback deploy (image_tag=<tag>); run marker not set, the next forward deploy runs it.`
  The backup table file still runs on a rollback: it never sets the marker, and the privileges check
  fails on a classified table that does not exist.

**Expected deploy-log lines.** First run (two lines):

```
NOTICE:  retained iou close: prior_run=false
NOTICE:  retained iou close: candidates=<n> closed=<n> left_money_touched=<n> left_legacy_pre_markers=<n> left_currency_mismatch=<n> left_obligation_amount_mismatch=<n> left_unlinked_paid_sibling=<n> left_sibling_not_closable=<n> left_kept_mismatch=<n> open_payer_unresolved=<n>
```

Every later run:

```
NOTICE:  retained iou close: prior_run=true; already applied, skipped (closable_now=<n>)
```

`closable_now` above 0 on a later run is a real signal, never noise: an open IOU is now in the closable
shape although the close already ran. Either the live API still books the pre-#1594 shape (a #1594
regression), or a row the first run left became closable later. The close will not run again. Run the
read-only listing below, then raise it with Master with the count only (no ids in a PR or a log).

Errors print in psql terse mode (`-v VERBOSITY=terse`): the primary error line only. `DETAIL` and
`CONTEXT`, which can carry row values, stay out of the deploy log and the summary. A failure still
fails the deploy.

**Where the summary lands.** The same lines (under a `=== retained IOU close … ===` header, or the
`SKIPPED` line on a rollback) are appended to `/opt/crm/.last-ddl-summary.txt` and shown in the deploy
job summary by the "Publish drop-share-pending-parity DDL summary to job summary" step. Counts only.

**The read-only listing (owner).** `apps/api/drizzle/manual-private/2026-12-06_retained_iou_listing.sql`
lists what the close left and every kept share that was also paid with money. It is never wired into a
deploy or CI: its output has ids and amounts, so it stays in the owner chat, never in a PR or a log.
It opens `BEGIN TRANSACTION READ ONLY` and ends with `ROLLBACK`. From a checkout of `main`, owner only:

```bash
# 1. Confirm the database first.
ssh crm-vps 'cd /opt/crm && docker compose -f docker-compose.prod.yml -f docker-compose.ghcr.yml --env-file .env.production exec -T postgres psql -U crm_user -d crm_db -c "SELECT current_database();"'
# 2. Run the listing (the file goes over stdin; nothing is copied to the VPS).
ssh crm-vps 'cd /opt/crm && docker compose -f docker-compose.prod.yml -f docker-compose.ghcr.yml --env-file .env.production exec -T postgres psql -U crm_user -d crm_db -v ON_ERROR_STOP=1' \
  < apps/api/drizzle/manual-private/2026-12-06_retained_iou_listing.sql
```

One line per transaction. Zero lines means there is nothing to decide. The `reason` column (one per
transaction; for a payer IOU, the first that matches, in this order, wins — the same order as the
close's `left_*` counts):

- `PAID_TWICE`: the payer kept the share and was also paid it with money (the IOU was settled).
- `MONEY_TOUCHED`: an open IOU the settle already wrote on (for example settled, then reopened); not closed.
- `LEGACY_PRE_MARKERS`: an open, untouched IOU booked before `markers_live_from` (2026-08-23 00:00 UTC), so the SQL cannot prove it was never paid with money; not closed.
- `CURRENCY_MISMATCH`: an open, untouched IOU not in USDT (the kept amount is USDT); not closed.
- `OBLIGATION_AMOUNT_MISMATCH`: an open, untouched USDT IOU whose obligation amount differs from its transaction amount; not closed.
- `UNLINKED_PAID_SIBLING`: the payer has a money-touched company IOU with no payout link (open or not, for example settled before the link existed), so the sibling rule cannot see it; none of that payer's IOUs is closed.
- `SIBLING_NOT_CLOSABLE`: clean itself, but another payer IOU of the same payout request is not clean (money touched, legacy, another currency, amount mismatch); not closed.
- `KEPT_MISMATCH`: the sum of the payer's clean IOUs of the payout request differs from the kept amount by more than one cent (±0.01 inclusive still closes); not closed.

Two more reasons are not part of the ordered chain: each is its own branch of the listing, on company
IOUs with no payout link. The close counts `PAYER_UNRESOLVED` as `open_payer_unresolved` (not a `left_*`
count); `UNLINKED_PAID` has no count in the close. `open_payer_unresolved` in the close NOTICE uses the
same condition as the listing's `PAYER_UNRESOLVED` branch (no payout link, IOU open: obligation
`PENDING`, transaction `PENDING_PAYMENT`, type `DROP_PENDING_PAYOUT` or `SENIOR_PENDING_PAYOUT`). "Open"
means exactly that everywhere in this section.

- `PAYER_UNRESOLVED`: an open company IOU with no payout link, so the payer is unknown; the close never
  writes it. When its money was touched (for example settled, then reopened), it can also be the row
  that blocks a close behind an `UNLINKED_PAID_SIBLING` line.
- `UNLINKED_PAID`: a company IOU with no payout link, no longer open, whose money was touched, of a
  creditor who, as a payer, has an `UNLINKED_PAID_SIBLING` line: the row that blocks that close. Listing only, the
  close never writes it. An open one is `PAYER_UNRESOLVED` instead; one of a creditor with no
  `UNLINKED_PAID_SIBLING` line blocks nothing and is not listed.

Recover or write off is the owner's per-row decision.

**Data rollback.** The SQL is in the header of `2026-12-06_retained_iou_close.sql`, between
`ROLLBACK SQL (begin)` and `ROLLBACK SQL (end)`. It restores only rows still in the shape the close
wrote, from the backup table. De-wire the close step first. Never drop the backup table: it is the
rollback source.

**After the prod run.** De-wire both files into `KNOWN_NOT_WIRED` (and out of the `copy-compose` list and
both hard-required lists), as was done for `2026-10-25_tx_date_kyiv_backfill.sql` above.

### 5.3 S2 payout wallet-switch guard: refuses the first S2 deploy until payouts are clear

**What it does.** `2026-12-16_payout_wallet_switch_guard.sql` (row 60tbm) runs on every deploy, before
the container swap. On its first run it refuses (the deploy stops, the old API keeps serving) when any
of these counts is above 0:

- `pending_requests`: a payout request is still `PENDING` (Q-M). Every request created before S2
  stores the company wallet, and the S2 API pays to the sole ADMIN's personal wallet instead.
- `admin_wallet_is_company_wallet`: an active ADMIN's USDT wallet equals the company wallet, so the S2
  pay path could not tell the two wallets apart.
- `duplicate_payout_confirmed`: a payout request already has more than one `PAYOUT_CONFIRMED` row
  (Q-N), a pre-existing double credit.
- `company_funded_partial_obligations`: a `PENDING` obligation whose source transaction was already partly
  settled from the company account. The S2 API settles only from `ADMIN_PERSONAL` and refuses to mix
  funding sources on one settlement, so nothing could close such an obligation after S2.

**Not covered by the guard:** a partly settled source transaction with a NULL sender and no
`COMPANY_ACCOUNT` marker (a NULL-sender partial). The fourth count matches `funding_source = 'COMPANY_ACCOUNT'` only, so such a
row passes the guard. It fails closed after the deploy: the S2 API refuses to settle the rest, and no
money moves.

The error line names only these counts: no ids, no personal data. When all four are 0, it creates
`uq_transactions_payout_confirmed_per_request` and sets its run marker, the index comment
`s2-payout-wallet-switch-guard:applied`. Every later deploy sees the marker, prints a NOTICE and
changes nothing, so a `PENDING` request created after S2 never blocks a deploy.

**Owner precondition.** Measure Q-M and Q-N (task plan §2.2) and the partly company-funded obligations
before S2 merges. All must be 0.

**Clearing a refusal.** The deploy prints the primary error line only (`VERBOSITY=terse`, so no hint
text). Pay every `PENDING` request, on-chain or by manual confirm (`payout_request_status` has no reject
value). Give the sole ADMIN a USDT wallet other than the company wallet. A duplicate `PAYOUT_CONFIRMED`
row is the owner's per-row money call; there is no automatic fallback. Settle or close every partly
company-funded obligation while the old API still serves. Then re-run the deploy. A
`lock_not_available` (55P03) failure means an old-API transaction held `transactions` longer than 10s:
nothing changed, re-run the deploy.

**Rollback.** Image rollback is safe: the index and its comment are harmless to the pre-S2 image, so
leave them in place. The file is not in the hard-required rollback lists (plan §3.5 keeps S1 / S2
rollbackable until S3a). It is in the OPTIONAL list of `copy-compose`, so it is copied only when the
deployed commit has it. The deploy script always comes from `main`, so on a rollback to a pre-S2 commit it skips the step when the file is
absent on the VPS. A forward deploy without the file fails. The VPS keeps files from earlier deploys:
after a successful S2 deploy a leftover file only prints the marker NOTICE. Known gap: if the first S2
deploy refused (no marker) and the owner then rolls back to a pre-S2 image, the leftover file runs
again and refuses that rollback too. Clear the counts, or remove
`/opt/crm/apps/api/drizzle/manual/2026-12-16_payout_wallet_switch_guard.sql` on the VPS, then re-run.

---

## 6. Bootstrap — the first two ADMIN users

> **Done ONCE after the first deploy. Do NOT run db:seed in prod.**
> `db:seed` creates test data (the dev seed) — not needed in production.

After `docker compose up -d` and successful migrations:

```sql
-- Connect to postgres on the VPS:
docker compose -f /opt/crm/docker-compose.prod.yml \
               -f /opt/crm/docker-compose.ghcr.yml \
               --env-file /opt/crm/.env.production \
               exec postgres psql -U crm_user -d crm_db

-- Insert two ADMIN users.
-- Only email + display_name + role. All other columns take the schema defaults:
--   id=gen_random_uuid(), created_at/updated_at=now(), senior_share_percent=26,
--   legal_full_name=NULL, google_id=NULL (filled in at the first login via Google SSO).
-- Do NOT fill in legal_full_name here — the legal full name is set separately when working with contracts.
-- Do NOT set senior_share_percent=NULL — the column is NOT NULL (it would fail); omit it → default 26
--   (for ADMIN the 50/50 share is computed separately, this field does not apply to it).
-- Replace the emails with real Google accounts AT THE MOMENT of bootstrap (do NOT commit to the repo):
INSERT INTO users (email, display_name, role) VALUES
  ('<email-konstantin>', 'Konstantin', 'ADMIN'),   -- ← real Google email of owner 1
  ('<email-maksym>',     'Maksym',     'ADMIN')     -- ← real Google email of owner 2
ON CONFLICT (email) DO NOTHING;

\q
```

After the INSERT — log in via Google SSO at `https://app.cheekycheese.tech`.
Login is only via Google OAuth (there is no manual OAuth in production, the `dev-login` endpoint
is active only when `NODE_ENV=development`).

---

## 7. The first deploy (step by step)

1. Make sure all the secrets are added in GitHub (§3).
2. Make sure the VPS is provisioned (§1-2) and the SSH key is verified:
   ```bash
   ssh -i ~/.ssh/crm_deploy_key <VPS_USER>@<VPS_IP> echo "SSH OK"
   ```
3. Run the deploy manually:
   GitHub → Actions → **Deploy** → Run workflow → Branch: `main` → Run.
4. Watch the logs in Actions (build → write-env → copy-compose → deploy).
5. After success — check the stack on the VPS:
   ```bash
   ssh <VPS_USER>@<VPS_IP> \
     docker compose -f /opt/crm/docker-compose.prod.yml \
                    -f /opt/crm/docker-compose.ghcr.yml \
                    --env-file /opt/crm/.env.production \
                    ps
   ```
   All services should show `(healthy)`.
6. Run the bootstrap of the ADMIN users (§6).
7. Configure TLS if not done yet (§4).
8. Smoke test:
   - `https://cheekycheese.tech` — the landing is shown.
   - `https://app.cheekycheese.tech` — a redirect to Google Login (not 502).
   - `https://app.cheekycheese.tech/api/health` — `{"status":"ok"}`.
   - Log in via Google SSO — land in the CRM.
9. **Auto-deploy is enabled** (since 2026-07-12 — a two-channel model):
   - **A human push/merge** (the owner via the GitHub UI, a revert, a hotfix) —
     `push: branches: [main]` in `deploy.yml` starts Deploy directly.
   - **Auto-merge via `merge-approved`** — `auto-merge-on-label.yml` after
     the squash explicitly dispatches `deploy.yml` (`gh workflow run --ref main`), because
     GITHUB_TOKEN pushes do not create push events for workflows (GitHub's
     anti-recursion protection; `workflow_dispatch` is a documented exception,
     works without a PAT).
   - There is no double run: on an auto-merge the push trigger is silent (GITHUB_TOKEN),
     the dispatch step fires; on a manual merge the push fires, dispatch does not participate.
   - Two deploys never run at the same time: `concurrency: deploy-production` with
     `cancel-in-progress: false` makes the next run wait (of several waiting runs only the newest
     one lands), and `deploy-stack-on-vps.sh` takes `/opt/crm/.deploy.lock` on the server. The
     salary month shift (`salary-month-shift.yml`) takes the same lock, so it never runs beside a
     deploy. A run cancelled by hand can leave its script working on the server: the next deploy
     waits for it up to 10 minutes before it replaces any file there, then stops with
     `an earlier deploy script or a salary month shift is still running on this server`.
     The shift waits up to 5 minutes and stops with its own message. "Re-run failed jobs" waits
     too. When another deploy ran since the failed one, start a new run instead: a re-run skips the jobs that
     passed, so it would keep the files of the other deploy.
     An urgent rollback: start the rollback first, then cancel the running deploy by hand. In
     the other order the cancel starts the run that already waits and the rollback queues behind
     it. Hold merges until the rollback runs: a later merge replaces a waiting rollback.
   - A docs-only change (every file is markdown, under `.claude/` or under `docs/`) does not
     deploy: `deploy.yml` has a matching `paths-ignore`, and both merge paths (auto-merge and
     Owner Verdict) skip the dispatch (backlog 144). A renamed file counts under its old and new
     name. If the PR file list cannot be read, or it reaches the API's 3000-file cap, the
     dispatch deploys anyway.

   **To disable auto-deploy in an emergency:**
   1. Comment out the `push:` block in `.github/workflows/deploy.yml`.
   2. Remove the `deploy.yml` dispatch from the "Dispatch post-merge runs (merge already
      succeeded)" step in `.github/workflows/auto-merge-on-label.yml` (and the "Dispatch
      production deploy" step in `.github/workflows/owner-verdict-merge.yml`).
   3. Commit and push.

---

## 8. Automatic PG backups

> **Incident (discovered 2026-08-03):** on the live VPS there was NOT A SINGLE one of
> the three conditions below — neither `/etc/crm-backup.env`, nor the crontab line, nor even
> the `pg-backup.sh` file itself (it was never copied to the server). Prod with
> finances, contracts, and personal data had been running without a single
> backup since the very first deploy, and nothing detected it.
> `task-infra-prod-backup-safety-net` closes the file part automatically
> (§8, step 1 below) and adds a permanent signal if backups stop
> appearing (§8.1) — but installing the cron and the secrets below is **still
> manual**, and it must be seen through to the end.

Script: `scripts/devops/pg-backup.sh`.
Schedule: daily at 3:00 UTC.

**Step 1 (automated, nothing to do).** Every `Deploy` run
copies `scripts/devops/pg-backup.sh` to the VPS at
`/opt/crm/scripts/devops/pg-backup.sh` (the same `copy-compose` mechanism already
used for `check-security-headers.sh`/`check-nginx-perimeter.sh`)
and on every run re-sets the execution bit (`chmod +x`, the step
"Ensuring pg-backup.sh is executable" in the `deploy` job) — so the file on the
server is now guaranteed fresh and executable after any deploy.

**Step 2 (manual, done by the owner — secrets and SSH access are not taken out to CI).**

> **Order matters: the env file first, then the cron.** Earlier there was
> a cron line here WITHOUT loading `/etc/crm-backup.env` — and `pg-backup.sh` does not read the variables
> itself, it requires them from the environment (`required_vars` in its header).
> Such a line fails on the very first run with `Required env var
'POSTGRES_PASSWORD' is not set`. The ready working line is below, after
> creating the file.

Create a file with the env variables for cron (cron does not inherit ~/.bashrc):

> **The creds here are NOT the values from the GitHub Secrets `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`.**
> This is the **Backups token** — a SEPARATE R2 API Token, scope ONLY `crm-backups` (§1.5). The GitHub
> Secret with the same name is the **Documents token**, scope ONLY `crm-documents-prod`, and it
> does NOT have access to `crm-backups`. This is a deliberate split (§1.5) — the Backups token
> is set up in Cloudflare separately and lands **only** in this file, never in GitHub.

```bash
cat > /etc/crm-backup.env << 'EOF'
POSTGRES_PASSWORD=<value from the GitHub Secret POSTGRES_PASSWORD>
AWS_ACCESS_KEY_ID=<Access Key ID of the Backups token — see the box above, NOT a GitHub Secret>
AWS_SECRET_ACCESS_KEY=<Secret Access Key of the Backups token — see the box above, NOT a GitHub Secret>
S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
S3_BUCKET=crm-backups
S3_REGION=auto
BACKUP_RETENTION_DAYS=30
EOF
chmod 600 /etc/crm-backup.env
```

Install the cron line (it loads the env file itself):

```bash
0 3 * * * set -a; . /etc/crm-backup.env; set +a; /opt/crm/scripts/devops/pg-backup.sh >> /var/log/crm-backup.log 2>&1
```

> **`set -a` here is mandatory, not a decoration — do not "simplify" to `. file && script`.**
> Loading the file creates the variables in the CURRENT shell, while `pg-backup.sh`
> runs as a SEPARATE process and does not inherit variables not marked for export.
> Verified by experience 2026-08-04: `. env && child.sh` → the child process
> sees an empty value; `set -a; . env; set +a; child.sh` → sees it. The previous
> wording in this file (`source ... && ...`) was broken twice: besides the
> export, cron runs commands through `/bin/sh`, and that on Ubuntu is `dash`, where
> the `source` command does not exist at all — only the dot. The alternative, if
> you want to avoid `set -a`, is to put `export` before each line of the env file.

Dependency: the `aws` CLI v2 — install it per the instructions in the script's header.

**After installing the cron — be sure to run `pg-backup.sh` by hand once**
(`set -a; . /etc/crm-backup.env; set +a; /opt/crm/scripts/devops/pg-backup.sh`)
and confirm that the object appeared in the bucket (see §8.1) — do not rely only
on waiting for the next 03:00 UTC. It is exactly this step that used to be skipped and
never noticed.

**Restore:** the restore procedure is described in the comment at the end of `pg-backup.sh`.

### 8.1 How to confirm that backups are really happening (not just configured)

Previously this state (whether the cron is configured and whether it actually runs) was not
checked by anything — hence the incident above. Now there are two independent ways to
check:

- **An automatic signal (task-infra-prod-backup-safety-net, round 2,
  2026-08-03).** The `deploy` job of `deploy.yml` on every run (after any
  merge into `main` + the weekly rebuild on Sundays, see `schedule:` in
  `deploy.yml`) goes over SSH to the VPS (the same `appleboy/ssh-action` + `VPS_HOST`/
  `VPS_SSH_KEY` as the other SSH steps of the deploy — not a separate channel) and
  runs `scripts/devops/check-backup-freshness.sh` RIGHT ON THE SERVER. This is not a
  random choice: the creds that can read `crm-backups` specifically
  live ONLY in `/etc/crm-backup.env` on the VPS (§1.5) and never enter
  GitHub Actions — the check must run in the same place where these creds
  legitimately exist, otherwise GitHub secrets would again be needed to read the
  backup bucket, which would defeat the token split.

  The script on the server reads `/etc/crm-backup.env` and returns ONLY
  `STATUS=`/`AGE_HOURS=`/`OBJECTS=` — neither keys nor endpoint nor object
  names go out (see the script's header). `deploy.yml` distinguishes
  **three** outcomes, rather than lumping them into one:

  | STATUS                         | Means                                                                   | Reaction                          |
  | ------------------------------ | ----------------------------------------------------------------------- | --------------------------------- |
  | `not_configured`               | `/etc/crm-backup.env` is absent or incomplete                           | Alert: "backups not configured"   |
  | `stale`                        | An object exists but is older than 24h (or there are no objects at all) | Alert: "backups are stale"        |
  | `fresh`                        | The object is younger than 24h                                          | Closes an open alert (if any)     |
  | _(SSH failed / script failed)_ | The check could not be done — does NOT mean "no backups"                | Touches nothing, only `::warning` |

  The first three are definite states (handled by
  `scripts/devops/interpret-backup-freshness.sh`); the last deliberately
  does **not** touch the alert issue at all: if the check could not look at
  the bucket (SSH unreachable, the script failed unexpectedly), asserting "no
  backups" would be a lie, not a signal. The real alert (open/comment/close)
  goes through the **same** mechanism already used for a red `Deploy`
  (`scripts/devops/post-merge-alert.sh`, `scripts/devops/resolve-alert-
channel.sh`, `KIND=backup`) — the private telemetry repository, or
  this repository as a fallback if a PAT is unavailable. The issue is closed
  automatically when the next check finds `STATUS=fresh`. This
  check **does not fail the deploy itself** (see the comment in `deploy.yml` next to
  the "Check backup freshness on VPS (SSH)" step) — a backup's freshness is in no way
  connected to whether THIS deploy succeeded, so it is a separate
  operational signal, not a merge gate.

- **Manual check at any time (on the VPS itself, with the same creds):**
  ```bash
  set -a; . /etc/crm-backup.env; set +a
  aws s3 ls "s3://${S3_BUCKET}/backups/" --region "${S3_REGION}" \
    --endpoint-url "${S3_ENDPOINT}"
  ```
  The newest object by time (`crm-db-<timestamp>.sql.gz`) must not
  be older than a day. (From the owner's laptop this command will not work —
  the Backups token deliberately does not reach it, see §1.5.)

### 8.2 Post-deploy smoke and restore drill

**Post-deploy smoke** (`smoke` job in `deploy.yml`, script
`scripts/devops/check-post-deploy-smoke.py`). It runs after a successful
`deploy` job, from the GitHub runner, with no credentials. It checks the
landing and CRM shell pages (200, HTML), `/api/health` (`ok`, reporting the
deployed sha, polled for a few minutes), `/api/health/ready` (200 `ok`: the
API reaches its database), a protected route without a cookie (401 with the
JSON error envelope), and every same-origin asset the served `index.html`
references (200 with a matching content type; an HTML body behind a `.js` URL
or zero assets fails). A page whose redirects end on another scheme or host
fails. One wall-clock limit (7 minutes) covers the whole run, retries
included, so the job fails instead of timing out (a timed-out job ends
`cancelled`; `deploy-alert.yml` alerts and names it `Post-deploy smoke (timed out)`).

- **Red smoke** turns the Deploy run red, so `deploy-alert.yml` opens or
  comments on the `deploy-broken` issue with the failed leg
  `Post-deploy smoke`. There is **no automatic rollback**: the new image is
  already live.
- **What to do:** open the run. Each check prints `ok` or `FAIL <name>:
<reason>` (never a body). `commit_mismatch` means the old container still
  answers; `ready: http_503` means the API cannot reach its database;
  `html_body` / `zero_assets` mean the web image or the proxy serves the SPA
  fallback instead of assets; `cloudflare_challenge` means Cloudflare blocked
  the runner, not a product fault; `deadline` means the whole run hit its
  limit. Fix forward, or roll back (§9).
- **Re-run only the smoke:** "Re-run failed jobs" on the Deploy run re-runs
  the `smoke` job without redeploying. Do it only if that run is the newest
  Deploy run and no deploy is in progress; otherwise start a fresh
  `workflow_dispatch`. The re-run checks production against that run's image
  tag, so after a newer deploy it reports a mismatch that is not a fault.

**Restore drill** (`.github/workflows/restore-drill.yml`, script
`scripts/devops/check-backup-restore.sh`). Monthly (05:13 UTC on the 2nd) and
on `workflow_dispatch` from `main`. It runs on the VPS over SSH with the same
`/etc/crm-backup.env` credentials as §8.1. It restores the newest backup into
a throwaway Postgres container of the production image (no network, no
published port, 1 GB / 1 CPU, its own volume, removed by exact name on every
exit). It then checks that every table the deployed commit's Drizzle schema
declares exists, and that the core tables are not empty. It never touches the
production container, database, volume or compose project.

- **`STATUS=ok`**: the run is green and closes the `restore-drill-red` issue.
- **`STATUS=bad`**: the backup itself is broken. Reasons: `corrupt_archive`,
  `dump_incomplete` (the dump lacks pg_dump's completion line),
  `restore_failed` (with the SQLSTATE only), `tables_missing`, `core_empty`.
  Treat it as "we may have no usable backup": take a fresh backup by hand (§8)
  and re-run the drill.
- **`STATUS=not_run`**: the drill proved nothing. Reasons include
  `not_configured`, `docker_unavailable`, `image_missing`, `no_backup`,
  `low_disk`, `low_memory`, `busy` (another drill holds the lock), `aws_failed`,
  `timeout`, `restore_resource` (the host stopped the restore: SQLSTATE class
  53, 57 or 58), `prep_failed`, `copy_failed`. Fix the cause and re-run:
  `gh workflow run restore-drill.yml --ref main`.
- **`schema_newer_than_backup`** (`not_run`): a declared table is missing, but
  the backup is older than the deployed schema change. Re-run the drill after
  the next nightly backup; if it still reports the table missing, it is `bad`.
  The schema time is the merge, not the deploy: a `bad tables_missing` that
  names only a table added since the last deploy before the backup is that
  gap; it clears on the next nightly backup.
- **First drill after this lands:** start it by hand (command above). If it
  reports `core_empty` for a table that is legitimately empty in production,
  remove that table from `DEFAULT_CORE_TABLES` in the script; do not ignore
  the alert.
- **Leftovers after a host reboot** (the reboot kills the drill and its
  watchdog): the next drill removes its own leftovers older than the drill's
  limit plus 10 minutes. To remove them by hand, list
  `docker ps -a --filter name=^crm-restore-drill-` and
  `docker volume ls --filter name=^crm-restore-drill-`, then remove each by
  its exact name (`docker rm -f -v <name>`, `docker volume rm <name>`) and
  delete `/var/tmp/crm-restore-drill.*`. Never prune.
- Both `bad` and `not_run` turn the run red and open or comment on the
  `restore-drill-red` issue. The issue body has the verdict and counts only,
  never rows, keys or error text.

**Nightly finance invariant check** (`.github/workflows/finance-invariants-nightly.yml`,
script `scripts/devops/check-finance-invariants.sh`, queries
`scripts/devops/finance-invariants.sql`). Nightly (04:47 UTC) and on
`workflow_dispatch` from `main`. It runs the query file in one read-only
transaction on the production database, as the built-in role
`pg_read_all_data`, and rolls it back. Each query counts the rows that break
one invariant the code guarantees. The run log prints one line,
`finance invariants verdict: <verdict>`, and nothing else from the database.
When the alert falls back to the public channel, only the verdict word is
posted there.

- **`ok`**: no violation among the judged rows. The cut-off and exclusions
  written beside each query limit which rows are judged, so `ok` says nothing
  about rows outside them. The run is green and closes the
  `finance-invariants-red` issue.
- **`violations`**: at least one invariant has rows that break it. The issue
  (private alert channel) names the invariants and their row counts. The owner
  acts: find the rows by hand with read-only queries, trace the code path that
  wrote them, and fix it in a PR. Data that needs correcting is corrected by a
  reviewed one-off change, never by editing production data from this job or
  its workflow.
- **`not_run`**: the check proved nothing (SSH failed, a timeout, the wrong
  database or role, a table read under row level security, no rows in
  `transactions`, missing or incomplete output, or the query file failed its static check). An
  invariant over a table without rows judges nothing; an empty `payout_requests` table is a
  legitimate state before the first confirmed payout, so only `transactions` must hold rows; the
  `ok` detail then says that payout_requests is empty and its invariants judged nothing. An empty
  table beside a `PAYOUT_CONFIRMED` transaction is the violation `payout_requests_lost`: the
  requests were lost, and the source for their recovery is a backup (§8, "Restore"). A `not_run` verdict is red, like `violations`. The
  session that owns the red signal on `main` fixes the cause and re-runs:
  `gh workflow run finance-invariants-nightly.yml --ref main`. The owner acts
  only when the cause is a host or key change.
- The host key fingerprint is pinned in several workflows, scripts and tests.
  When the host key rotates, change it in every file that
  `git grep -l '<current fingerprint>'` lists. The guard test
  `test-check-finance-invariants.sh` fails while the check script and
  `restore-drill.yml` differ.
- An invariant is added or changed only together with its paired controls in
  `scripts/devops/ci-finance-invariants-controls.sh` (a clean seed gives `ok`,
  one seeded violation gives `violations` naming only it, and each exclusion
  has a seed that only that exclusion keeps out); CI runs them on the head
  schema.

---

## 9. Rollback

**The primary method — `workflow_dispatch` with `image_tag`.** With task-infra-rollback-
deploys-not-rebuilds (this change) it is an HONEST rollback: the workflow deploys
an image already published in GHCR under the specified tag and **does not rebuild the code,
does not overwrite anyone's tag**. Before this change it was the opposite — entering an old
SHA still rebuilt the current `main` HEAD and published the result UNDER
THE OLD TAG, that is, destroyed the very image you were trying to roll back to,
silently, at the moment of the outage.

The only path to prod for the owner is this workflow: the owner has no SSH to
the server (see the "Emergency SSH path" section below).

```bash
# List of available tags (git SHA) in GHCR:
# GitHub → Packages → cheekycheeseit-crm-api → versions
#
# Take the hash from this list itself (7-40 characters) — AND TAKE IT EXACTLY AS
# PACKAGES SHOWS IT (copy-paste, do not recompute by eye).
# The reason is not cosmetic: the short git hash is of variable length (usually 7
# characters, but git itself lengthens it to 8+ if the repository grows
# so large that 7 becomes ambiguous) — what flashed somewhere in the logs
# as an 8-character hash may be registered in the registry under a 7-character tag.
# The `main` tag is visible there too, but it is not a separate version to roll back to, it is a label
# on the MOST RECENT build (the deploy moves it on every push) — that is,
# most likely the very build you are rolling back from.

# Deploy a specific tag manually via workflow_dispatch. Keep Branch: main. The tag selects the
# version, and a run started from any other branch deploys nothing and fails with an error:
# GitHub → Actions → Deploy → Run workflow → Branch: main → image_tag: <git-sha>
```

What happens inside the `build` job on this run (in order of steps):

1. **Shape validation.** `main` or anything other than 7-40 hex characters is
   an explicit step error ("image_tag input is not a valid git SHA") BEFORE anything
   else — security review PR #613 round 2, SR-M-1. Substitute the hash from the Packages
   list above.
2. **Build & push for the API and nginx are SKIPPED entirely.** Nothing is
   built, the tag `<git-sha>` is not overwritten — the steps carry
   `if: inputs.image_tag == ''`, both false on this run.
3. **"Verify rollback image exists in GHCR"** checks the manifest of BOTH
   images (`-api` and `-nginx`) under the requested tag
   (`docker buildx imagetools inspect`, without downloading the layers). No image
   under this tag — an explicit `::error::` and the job fails HERE, before
   `write-env`/`copy-compose`/the deploy to the VPS. Nothing is sent to the
   server until both images are confirmed.
4. **"Verify rollback image fingerprint"** (security review PR #615 round 2
   SR-M-1, round 3 SR-M-4) reads the `GIT_COMMIT` baked INTO THE CONFIG OF BOTH
   images — API and nginx (not into the layers — the same cheap manifest-only request
   as step 3), and compares each with the requested tag. Matched — we go
   on. Not matched — the job fails HERE: the tag points not to the commit
   it calls itself (a typical trace of the old "rollback rebuilds" bug — see
   the preamble of this section). Images built BEFORE this PR have no such
   fingerprint at all — this is NOT a refusal, but a `::notice::` "cannot verify", and
   the deploy goes on with only the existence check (step 3). This is
   DIFFERENT from "could not read the manifest at all" (for example, a future
   multi-platform build) — that situation gives a separate, loud
   `::warning::`, rather than quietly merging with "no fingerprint" (round 3 SR-M-4:
   previously it merged — docker's return code in this case is 0, and the value
   is empty, that is, indistinguishable from an honest absence of the field without a separate
   check).
5. **"Verify rollback target commit has all hard-required files"**
   (security review PR #615 round 3, SR-H-3) checks out the full history and
   verifies — WITHOUT reaching the VPS, purely via `git cat-file` — that the REQUESTED
   ROLLBACK COMMIT really contains all the files that the `deploy` job script
   considers unconditionally mandatory (compose files + migrations marked
   `UNCONDITIONAL` there). Before this check the same thing was discovered only
   DEEP inside the `deploy` job, ALREADY AFTER `write-env` (an adjacent,
   not the next job — both carry only `needs: build`, run
   IN PARALLEL) had overwritten `.env.production` on the VPS. (`copy-compose`
   also checks its `REQUIRED` list before its one `scp` step, so it copies nothing
   when a file is absent, but that is too late for `write-env`.) Fails here — means `write-env` and
   `copy-compose` do not start at all (both `needs: build`), and nothing truly goes
   to the VPS. See the next subsection on how to find out IN ADVANCE
   how far back you can roll today with this step, without waiting for
   the failure.
6. If everything above passed — `write-env`/`copy-compose`/`deploy` go as on
   an ordinary deploy, but with ONE difference from the automatic path:
   `copy-compose` checks out the repository not at the current `main`, but at the
   **requested rollback commit** — see the next subsection, it is important.

### Compose files and DDL on a rollback are taken from the rollback commit, not from `main`

**Security review PR #615 round 2, SR-H-2.** Before this fix the `copy-compose`
job checked out the repository WITHOUT specifying a revision — on a rollback this
meant the compose files and SQL migrations were copied from TODAY'S
`main`, not from the commit being rolled back to. Result: old code
(the requested image) was deployed on top of migrations that this code
had never seen — silently, on the only path that exists
specifically for recovery after an outage.

Now `copy-compose` on a rollback explicitly switches to the commit that
CORRESPONDS to the requested image tag. The practical consequence:

- Migrations added AFTER the rollback commit do not reach the VPS at all —
  the corresponding DDL files are simply absent from the checkout, and the already-existing
  guard checks ("not merged yet") quietly skip them. Nothing new is
  applied on top of the old code.
- If the rollback commit is OLDER than the moment when one of the
  "unconditional" migration files appeared in `main` (in the deploy script they are marked
  `UNCONDITIONAL` — the file is hard-expected to be in place, `exit 1` if it is not),
  the rollback fails. **Security review PR #615 round 3, SR-H-3, fixes
  WHERE exactly:** previously this was discovered at the very end of `copy-compose`
  (after the compose files, eight older migrations, and the secrets in
  `.env.production` had already reached the VPS — see the previous subsection,
  step 5) — that is, the claim "before anything reaches the VPS" was an
  HONEST intention, but not a fact. Now this check is a separate step
  of the `build` job (the previous subsection, step 5), runs BEFORE
  `write-env`/`copy-compose` even start, and the claim became true.
  The failure itself remains HONEST, not a bug: the deploy script cannot
  deploy a rollback that far back, and says so directly, rather than
  deploying an inconsistent state.

  **How to find out TODAY'S limit BEFORE trying the rollback** (and not
  only from the fact of the failure) — one command, giving the commit older than which
  you can no longer roll back with this workflow:

  ```bash
  git log -1 --format='%h  %ad  %s' --date=short -- \
    docker-compose.prod.yml \
    docker-compose.ghcr.yml \
    apps/api/drizzle/manual/2026-06-29_company_account_requisites_markdown.sql \
    apps/api/drizzle/manual/2026-07-04_audit_hardening_constraints.sql \
    apps/api/drizzle/manual/2026-07-11_drop_usr_record.sql \
    apps/api/drizzle/manual/2026-07-13_payment_type_and_drop_pending_payout.sql \
    apps/api/drizzle/manual/2026-07-14_usdt_income_idempotency_index.sql \
    apps/api/drizzle/manual/2026-07-14_transaction_audit_log.sql \
    apps/api/drizzle/manual/2026-07-22_vacancies.sql \
    apps/api/drizzle/manual/2026-07-25_vacancy_i18n_seo.sql \
    apps/api/drizzle/manual/2026-08-19_senior_drop_income_idempotency_index.sql \
    apps/api/drizzle/manual/2026-08-21_pending_obligations_payout_request_id.sql \
    apps/api/drizzle/manual/2026-08-22_settled_amount_snapshot.sql \
    apps/api/drizzle/manual/2026-08-22_invoice_signature_void_and_snapshot.sql \
    apps/api/drizzle/manual/2026-09-01_approvals.sql \
    apps/api/drizzle/manual/2026-09-01_user_emails.sql \
    apps/api/drizzle/manual/2026-09-02_project_status.sql \
    apps/api/drizzle/manual/2026-09-02_user_email_invites.sql \
    apps/api/drizzle/manual/2026-09-03_pending_senior_share.sql \
    apps/api/drizzle/manual/2026-09-04_approval_status_cancelled.sql \
    apps/api/drizzle/manual/2026-09-07_notification_subjects.sql \
    apps/api/drizzle/manual/2026-09-12_notification_emails.sql \
    apps/api/drizzle/manual/2026-09-12_notification_preferences.sql \
    apps/api/drizzle/manual/2026-09-19_notification_email_skip_stale.sql \
    apps/api/drizzle/manual/2026-09-20_user_locale.sql \
    apps/api/drizzle/manual/2026-10-03_company_account_label_code.sql \
    apps/api/drizzle/manual/2026-10-04_multiple_salary_transactions_prepare.sql \
    apps/api/drizzle/manual/2026-10-04_multiple_salary_transactions_activate.sql \
    apps/api/drizzle/manual/2026-10-05_vacancy_sourcing_schema.sql \
    apps/api/drizzle/manual/2026-10-05_vacancy_sources_seed.sql \
    apps/api/drizzle/manual/2026-10-07_meeting_recorder_integration.sql \
    apps/api/drizzle/manual/2026-10-10_salary_creation_intent.sql \
    apps/api/drizzle/manual/2026-10-08_meeting_recorder_media.sql \
    apps/api/drizzle/manual/2026-10-17_job_opportunities_store.sql \
    apps/api/drizzle/manual/2026-10-17_job_opportunities_store_indexes.sql \
    apps/api/drizzle/manual/2026-10-18_job_queue_append_only_triggers.sql \
    apps/api/drizzle/manual/2026-10-18_job_queue_append_only_check.sql \
    apps/api/drizzle/manual/2026-10-18_db_roles.sql \
    apps/api/drizzle/manual/2026-10-18_db_grants.sql \
    apps/api/drizzle/manual/2026-10-18_db_privileges_check.sql \
    apps/api/drizzle/manual/2026-10-21_job_queue_reason_redacted.sql \
    apps/api/drizzle/manual/2026-10-22_job_queue_redaction_callable.sql \
    apps/api/drizzle/manual/2026-10-22_interviews_call_meet_code.sql \
    apps/api/drizzle/manual/2026-10-24_job_run_single_flight.sql \
    apps/api/drizzle/manual/2026-10-24_job_sources_manifest_delta.sql \
    apps/api/drizzle/manual/2026-10-24_job_source_hosts.sql \
    apps/api/drizzle/manual/2026-10-24_job_sources_host_keys.sql \
    apps/api/drizzle/manual/2026-10-25_job_record_store.sql \
    apps/api/drizzle/manual/2026-10-27_transactions_tx_date_not_null.sql \
    apps/api/drizzle/manual/2026-10-31_job_bridge_deliveries.sql \
    apps/api/drizzle/manual/2026-11-01_job_source_record_inventory_misses.sql \
    apps/api/drizzle/manual/2026-11-02_job_source_records_source_id.sql \
    apps/api/drizzle/manual/2026-10-31_job_run_metrics_slowdown.sql \
    apps/api/drizzle/manual/2026-10-31_job_source_health_events.sql \
    apps/api/drizzle/manual/2026-11-02_job_sources_inventory_uniqueness.sql \
    apps/api/drizzle/manual/2026-11-04_job_queue_submissions_per_senior.sql \
    apps/api/drizzle/manual/2026-11-04_job_opportunities_evaluation_verdict.sql \
    apps/api/drizzle/manual/2026-11-05_job_opportunities_role_family.sql \
    apps/api/drizzle/manual/2026-11-05_job_opportunities_manual_team.sql \
    apps/api/drizzle/manual/2026-11-06_job_model_health.sql \
    apps/api/drizzle/manual/2026-11-14_senior_availability.sql \
    apps/api/drizzle/manual/2026-11-02_job_dirty_work_pending_partial.sql \
    apps/api/drizzle/manual/2026-11-03_job_dirty_work_partition_partial.sql \
    apps/api/drizzle/manual/2026-11-11_senior_resumes_verification.sql \
    apps/api/drizzle/manual/2026-11-16_senior_resumes_recheck_needed.sql \
    apps/api/drizzle/manual/2026-11-24_senior_resumes_header.sql \
    apps/api/drizzle/manual/2026-11-17_technical_roles.sql \
    apps/api/drizzle/manual/2026-11-18_job_opportunities_role_pending_index.sql \
    apps/api/drizzle/manual/2026-11-19_role_status_out_of_scope.sql \
    apps/api/drizzle/manual/2026-11-21_job_opportunities_salary.sql \
    apps/api/drizzle/manual/2026-11-19_interview_stage_submitted.sql \
    apps/api/drizzle/manual/2026-11-19_interviews_job_opportunity.sql \
    apps/api/drizzle/manual/2026-11-21_tailored_resumes.sql \
    apps/api/drizzle/manual/2026-11-23_remove_muse_api.sql \
    apps/api/drizzle/manual/2026-11-24_job_opportunity_relevance.sql \
    apps/api/drizzle/manual/2026-11-25_job_queue_entries_published_at.sql \
    apps/api/drizzle/manual/2026-11-27_accountant_role_retire.sql \
    apps/api/drizzle/manual/2026-11-28_role_type_drop_accountant.sql \
    apps/api/drizzle/manual/2026-11-29_role_manager.sql \
    apps/api/drizzle/manual/2026-11-30_manager_scope_columns.sql \
    apps/api/drizzle/manual/2026-12-02_telemetry_main_thread_stall.sql \
    apps/api/drizzle/manual/2026-12-02_transactions_period_month.sql \
    apps/api/drizzle/manual/2026-12-03_transactions_period_month_not_null.sql \
    apps/api/drizzle/manual/2026-12-03_manager_share_snapshot.sql \
    apps/api/drizzle/manual/2026-12-06_expense_attribution.sql \
    apps/api/drizzle/manual/2026-12-28_drop_salary_override_columns.sql \
    apps/api/drizzle/manual/2026-11-28_nbu_daily_rates.sql \
    apps/api/drizzle/manual/2026-12-06_retained_iou_close_backup.sql \
    apps/api/drizzle/manual/2026-12-06_retained_iou_close.sql \
    apps/api/drizzle/manual/2026-12-07_transaction_type_manager_payout.sql \
    apps/api/drizzle/manual/2026-12-07_cash_manager_snapshot_backfill.sql \
    apps/api/drizzle/manual/2026-12-27_onchain_claim_backfill.sql \
    apps/api/drizzle/manual/2026-12-27_onchain_claim_backfill_tron.sql \
    apps/api/drizzle/manual/2026-12-09_users_admin_until.sql \
    apps/api/drizzle/manual/2026-12-09_transactions_party_indexes.sql \
    apps/api/drizzle/manual/2026-12-07_finance_create_idempotency.sql \
    apps/api/drizzle/manual/2026-12-15_job_collection_runs_quarantined.sql \
    apps/api/drizzle/manual/2026-12-15_membership_indexes.sql \
    apps/api/drizzle/manual/2026-12-15_interviews_senior_index_archived_by.sql \
    apps/api/drizzle/manual/2026-12-19_interviews_resubmitted_at.sql \
    apps/api/drizzle/manual/2026-12-21_company_details.sql \
    apps/api/drizzle/manual/2026-12-22_senior_resumes_pdf_render_claimed_at.sql \
    apps/api/drizzle/manual/2026-12-22_senior_resumes_verified_text_latin.sql \
    apps/api/drizzle/manual/2026-12-23_manager_payout_idempotency.sql \
    apps/api/drizzle/manual/2026-12-25_finance_read_indexes.sql \
    scripts/devops/check-security-headers.sh \
    scripts/devops/check-nginx-perimeter.sh \
    scripts/devops/pg-backup.sh \
    scripts/devops/check-backup-freshness.sh
  ```

  `git log -1 -- <list of paths>` takes the MOST RECENT commit that touched ANY
  of the listed files — that is, the commit that added the latest by time
  "unconditional" file. Any rollback tag OLDER than this commit will not
  pass the rollback (it fails at step 5 of the previous subsection, before the VPS); EXACTLY this
  commit and any newer one are safe. The list of paths is a conscious mirror
  (not output, not an import) of the files in the `build` job's step "Verify rollback
  target commit has all hard-required files" (deploy.yml) — if that list
  changes (a new unconditional file appears), this command must
  change in the same PR, otherwise it will again start lying about the limit, only now
  in the other direction. **This no longer rests on this paragraph alone** (PR
  #615, round 4): `scripts/devops/check-prod-ddl-wiring.py` compares the two
  lists of paths by set and fails the CI step "Prod DDL wiring guard", naming
  the specific file and where to add it, if someone edited one list and
  forgot the other.

  **Security review PR #615 round 4, SR-M-5.** The "mirror against mirror"
  comparison above does not see one class of error: if BOTH lists (this one and the preflight list
  in deploy.yml) skip the same file that `copy-compose`
  actually copies with an unconditional `scp`, there is no mismatch between them — and the output
  is green, even though the limit is computed incorrectly. Exactly so `scripts/devops/pg-backup.sh`
  and `scripts/devops/check-backup-freshness.sh` were absent from both lists,
  while remaining in the fixed `source:` of the first `scp` step (added to both
  lists in this same round). `check-prod-ddl-wiring.py` now also compares the
  preflight list against the actual set of paths that `copy-compose` always
  copies (its `REQUIRED` list, and any literal `source:` of an `scp` step without
  `if:`): a file in the preflight list but not in `REQUIRED`, or in `REQUIRED` but not in the
  preflight list, is red. So are a path listed twice, an `OPTIONAL` path that is not in the
  repository, and an append such as `REQUIRED+=(`. The syntactic fact "REQUIRED or OPTIONAL list, is there an `if:`" is all
  that is checked here; the gate does not infer the semantics of "conditional in essence".

- **The schema, meanwhile, is NOT rolled back — and in the general case cannot be.**
  If between the rollback commit and the moment of the outage a NON-ADDITIVE
  migration happened (a view redefinition, a column drop), these changes have ALREADY
  been applied to the live database by the time the decision to
  roll back was made — a time zone earlier than the rollback itself. Pinning the checkout
  stops the application of ANYTHING FURTHER in THIS run; it does not
  undo what the previous (bad) migration already did. This is an
  unavoidable asymmetry of a rollback — more honest to name it than to pretend
  it does not exist.

### Rolling back below multipart salary (older than #795) — the salary cron loses its ON CONFLICT arbiter

**Security review SR-866-L-1.** The multipart-salary ACTIVATE step
(`2026-10-04_multiple_salary_transactions_activate.sql`, run by the deploy script after the
container swap) executes `DROP INDEX IF EXISTS uq_transactions_salary_receiver_month`. An API
image older than #795 uses exactly that unique index as the `ON CONFLICT` arbiter of its
salary cron. Once ACTIVATE has run, the old image's cron cannot work against the live database,
and the schema is not rolled back with the image (see the asymmetry note above).

**(a) Symptom.** After the image is rolled back, the salary cron (or any salary insert that
uses `ON CONFLICT`) fails with Postgres error `42P10`: "there is no unique or exclusion
constraint matching the ON CONFLICT specification". Monthly salary rows stop being created.

**(b) Dedupe check — run it BEFORE recreating the index.** Multipart salary legitimately allows
several SALARY parts for one receiver and month, so the unique index cannot be built while such
rows exist. This read-only query mirrors the index predicate exactly (it does not skip
soft-deleted rows, because the index does not either). Any returned row blocks the recreate and
must be resolved by a human (decide which part survives or is merged) first. Do not delete
or edit transactions to make the index build.

```sql
SELECT receiver_id, salary_month, count(*) AS parts
  FROM transactions
 WHERE type = 'SALARY' AND salary_month IS NOT NULL
 GROUP BY receiver_id, salary_month
HAVING count(*) > 1;
```

**(c) Manual recreate.** Only when (b) returns no rows. The statement is the index definition from
`2026-07-04_audit_hardening_constraints.sql`, verbatim:

```sql
CREATE UNIQUE INDEX IF NOT EXISTS uq_transactions_salary_receiver_month
  ON transactions (receiver_id, salary_month)
  WHERE type = 'SALARY' AND salary_month IS NOT NULL;
```

**(d) The sharp edge — what the deploy script actually does.** The `deploy` job copies and
runs `scripts/devops/deploy-stack-on-vps.sh` from an UNPINNED checkout (the current `main`), even
on a rollback dispatch. That script applies the ACTIVATE file unconditionally: it is gated only on
the file existing and on the pre-activation health check of the new API container, never on
`image_tag` or on "this is a rollback". So any deploy-workflow run, whether a rollback dispatch,
a merge to `main` or the Sunday 03:00 UTC rebuild, DROPS the index you just recreated, and the
July DDL replay does not bring it back because `salary_month_initializations` now exists (that is
the transition gate in the July file).

What follows from that:

- The `image_tag` workflow cannot take you below multipart anyway: the rollback-target
  verification step in the `build` job lists both multipart files as hard-required, so a target
  commit older than #795 is refused before anything is sent to the VPS. Going below multipart is
  possible only through the "Emergency SSH path" below, which runs `pull` and `up -d` and applies
  no DDL.
- After such an SSH rollback and the recreate in (c), run NO deploy workflow until the multipart
  commit(s) are reverted in `main`. The revert removes the ACTIVATE step from the script and so
  stops the next deploy from dropping the index. The auto-deploy on merge and the Sunday rebuild
  also count as deploy runs: the revert PR must be the next thing that lands, and no other merge
  should happen before it.
- Order: SSH rollback of the image, then (b), then (c), then the revert in `main`. If (b) returns
  rows, do not run (c); the cron stays broken until those rows are resolved by a human.

### Job-sourcing migrations (backlog 337): when a deploy fails on them, and what a rollback does

Two files run on every deploy right after `2026-10-17_job_opportunities_store.sql` and before the
grants (§5.1, positions 55 and 56), each with `psql -v ON_ERROR_STOP=1 --single-transaction`, so a
failure in either rolls that file back completely and stops the deploy BEFORE the container swap: the
old API keeps serving. `scripts/devops/check-prod-ddl-wiring.py` fails CI if either apply line loses
`--single-transaction`, because each file's header carries the apply line it requires.

**`2026-10-24_job_sources_manifest_delta.sql` — "manifest entries with no job_sources row".** The
deploy log shows

```
ERROR:  manifest entries with no job_sources row (an unmanaged row with the same (type, config) already exists; claim or retire it by hand): <manifest id>[, <manifest id> ...]
```

It means someone created a `job_sources` row by hand with the same `(type, config)` as a manifest
entry, so the delta's insert for that entry was skipped (`ON CONFLICT DO NOTHING`) and its
verification refused to leave the gap silent. The transaction rolled back: nothing of the delta was
applied. **The collision is permanent: every deploy fails on this step until the row is dealt with**,
which is the deliberate trade (a loud stop over a silently missing source).

1. Take each manifest id from the message and find its `type` and `config` in the delta file
   (one JSON line per id, `"manifest_id":"<id>"`).
2. Find the colliding row (read-only; production commands are the owner's, through `ssh crm-vps`):

   ```sql
   SELECT id, type, config, enabled, manifest_id, readiness, created_at
     FROM job_sources
    WHERE manifest_id IS NULL AND type = '<type>' AND config = '<config json>'::jsonb;
   ```

3. Decide, per row (an owner decision about production data, never automatic): **claim** it (set
   `manifest_id` and the entry's `namespace`, `manifest_version`, `policy_version`,
   `config_version`, `readiness`, `readiness_reason` from the file, in one transaction) if it IS
   that source; or **retire** it (change its `config` or remove it) if it is not. Then re-run the
   deploy; the delta is idempotent and picks up from there.

**A rollback dispatch does NOT get around a permanent collision.** Established from the workflow,
not assumed: the `deploy` job's "Checkout (for the deploy script)" step checks out the workflow's
own ref with no `ref:` (it is deliberately not pinned to the rollback target), copies
`scripts/devops/deploy-stack-on-vps.sh` from there, and the SSH step runs it. The two apply blocks
in that script carry no `image_tag` / rollback condition, so a rollback dispatch runs them exactly
like a merge deploy does, against the copy of the delta that `copy-compose` took from the ROLLBACK
TARGET's checkout. A target older than the move into `manual/` is refused earlier, by the `build`
job's hard-required preflight. A target at or after the move ships the delta, the same rows still
collide, the same `RAISE` fires, and the rollback stops at that step: before the container swap,
so the image it was meant to roll back to never starts. The remedy is the same as above (claim or
retire the row, then re-dispatch). If the API must be rolled back before the row can be dealt
with, the only route is the "Emergency SSH path" below, which runs `pull` and `up -d` and applies
no DDL. The same holds for a refusal of the single-flight file's final check below.

**`2026-10-24_job_run_single_flight.sql` — apply-once, re-run on every deploy.** The file is
designed to be applied once; the deploy re-runs it because it re-runs every file. On a converged
database a re-run executes no DDL and takes no lock that conflicts with reads or writes, only a
momentary `ACCESS SHARE` on `job_collection_runs` for catalog introspection. What a re-run CAN hit:
that `ACCESS SHARE` queues behind a pending `ACCESS EXCLUSIVE` request from another session (a
`VACUUM FULL`, an `ALTER`, a `TRUNCATE` on that table). It then waits `lock_timeout` (10 s) and
fails the step with a lock-timeout error. Nothing was changed; wait for the other session to finish
and re-run the deploy.

If its final check refuses, the log shows
`job_collection_runs single flight is NOT in the intended state: <problems> — ...`. It means an
object of one of the file's names exists with another shape (a hand-made or stale index or CHECK),
and the file does not drop what it cannot attribute. The message itself carries the manual step;
for the CHECK it is

```sql
ALTER TABLE job_collection_runs DROP CONSTRAINT ck_job_collection_runs_account_key_format;
```

then re-run the deploy (or the file, with `psql -v ON_ERROR_STOP=1 --single-transaction`). For a
wrong-shape index, inspect it first (it may be someone's diagnostic object), then drop it by name.
A refusal naming sources or accounts that "already hold more than one STARTED run" means live
collection state: which run should end is a production-data decision, not a deploy fix.

**What a rollback to an older image does with them.** Both are additive: a NOT NULL column with a
format CHECK and two partial unique indexes on `job_collection_runs`, and `job_sources` rows that
are all `enabled = false` plus manifest metadata on existing rows. A rollback leaves them in place
(the schema is not rolled back, see above), and an older image does not read them. The single-flight
column is NOT NULL without a default: an image that INSERTs into `job_collection_runs` without
`account_key` would fail, but no production code writes that table before Task 2.5 T3, so no image
older than these files does. The rollback-depth floor moves to the commit that moved these files into
`manual/`: both are hard-required, so the `build` job refuses an older `image_tag` before anything
reaches the VPS (the `deploy` job runs `deploy-stack-on-vps.sh` from `main`, which hard-requires
both files, so a target without them would otherwise fail on the VPS). Older images remain reachable
through the "Emergency SSH path" below, which applies no DDL.

### Promoted job DDL (backlog 434): read-only audit before the first deploy, and an INVALID index

Backlog 434 moved ten job-sourcing files from `manual-staged/` into `manual/` (§5.1 rows 60c–60j and
62a–62b). Four of them had been applied in production by hand (submissions per senior, evaluation
verdict, role family, manual team), so their first deploy is a re-apply over objects that already
exist. Every file fails loudly before the container swap if production is not in the state it
expects. Run these read-only checks right before the first deploy that carries them (production
commands are the owner's, through `ssh crm-vps`; SELECT only):

1. ATS namespace audit for `2026-11-02_job_sources_inventory_uniqueness.sql`. **Must return 0 rows**;
   any row makes that file's index or CHECK fail and stops the deploy.

   ```sql
   SELECT type, namespace, count(*)
     FROM job_sources
    WHERE type IN ('GREENHOUSE_ATS','LEVER_ATS','ASHBY_ATS','WORKABLE_ATS','SMARTRECRUITERS_ATS','RECRUITEE_ATS','PERSONIO_ATS')
    GROUP BY 1, 2
   HAVING count(*) > 1 OR length(namespace) = 0;
   ```

2. The hand-applied columns exist. **Expect 7 rows.** If `senior_id` is missing,
   `SELECT count(*) FROM job_queue_assignments` must be 0, or the per-senior file refuses.

   ```sql
   SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND (table_name, column_name) IN (
      ('job_queue_assignments','senior_id'), ('job_queue_assignments','resume_id'),
      ('job_opportunities','evaluated_revision'), ('job_opportunities','evaluation_verdict'),
      ('job_opportunities','evaluated_inputs_version'), ('job_opportunities','role_family'),
      ('job_opportunities','manual_team_id'));
   ```

3. The hand-applied constraints match the files. Expect `uq_job_queue_assignments_opportunity_senior`,
   `fk_job_queue_assignments_senior` and `fk_job_queue_assignments_resume`, and **no**
   `uq_job_queue_assignments_opportunity`.

   ```sql
   SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
    WHERE conrelid = 'public.job_queue_assignments'::regclass AND contype IN ('u','f');
   ```

4. No INVALID dirty-work index. **Expect 0 rows, or every row with `indisvalid = t`.**

   ```sql
   SELECT c.relname, i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE c.relname IN ('idx_job_dirty_work_pending_generic','idx_job_dirty_work_pending_match','idx_job_dirty_work_pending_availability');
   ```

5. No transaction open longer than the `CREATE INDEX CONCURRENTLY` lock timeout. The two dirty-work
   files run their sweep under `lock_timeout = '10s'` and each `CREATE INDEX CONCURRENTLY` under
   `lock_timeout = '5min'` (a cap on each single wait, not on the build), so the query below is a
   heuristic: it flags the transactions already open longer than one wait. **Expect 0 rows** right before the deploy. If such a
   transaction is still open 5 min after the build starts waiting on it, the build fails with
   `canceling statement due to lock timeout`, leaves the index INVALID and fails the deploy before the
   container swap (the old API keeps serving); end that transaction and re-run the deploy, whose sweep
   drops the INVALID index and rebuilds it (next paragraph). The waits add up within one deploy
   step: each of the three builds waits at several points and once per older transaction, so the only
   cap on a build's total wait is `statement_timeout = '30min'`, and a chain of transactions each
   just under 5 min can pass the step's cut. The ssh-action step pins `command_timeout: 30m` instead of the action's 10-minute default;
   that covers the realistic case (about one long transaction per build). If the step is cut anyway,
   the build may run on in the background; once no build is in flight, the next deploy's sweep drops
   and rebuilds the INVALID index (until then section 3 fails the deploy).

   ```sql
   SELECT pid, state, now() - xact_start AS age FROM pg_stat_activity
    WHERE datname = current_database() AND xact_start < now() - interval '5 minutes';
   ```

**An INVALID dirty-work index on a later deploy.** The two `CONCURRENTLY` files
(`2026-11-02_job_dirty_work_pending_partial.sql`, `2026-11-03_job_dirty_work_partition_partial.sql`)
run in autocommit. A cancelled or failed build leaves an index with `indisvalid = false`; the next
apply of the file drops it (when no build is in flight on `job_dirty_work`) and rebuilds it, and its
closing check fails the deploy with `job_dirty_work index check failed: <name> is INVALID|MISSING`
when it could not. The remedy is to re-run the deploy once no other index build is in flight. By
hand: `DROP INDEX CONCURRENTLY IF EXISTS <name>;`, then re-apply the file with
`psql -v ON_ERROR_STOP=1 < <file>` (never `--single-transaction`).

### Writing a manual index file for a table users write to (backlog 535)

A plain `CREATE INDEX` needs a SHARE lock. While it waits behind one open writer, every new writer
queues behind it, so a long `lock_timeout` stops all writes to the table for that long. Postgres also
takes the lock before it looks at the index name, so `IF NOT EXISTS` alone waits again on every deploy.
Copy the block from `2026-12-07_finance_create_idempotency.sql`:

1. Return first when every index of the file exists. The replay then takes no lock. The check compares
   names only: an index with the right name and another definition counts as present. Add a `WARNING`
   for an index that exists but is not valid (a failed `CONCURRENTLY` build leaves one). The deploy goes
   on; rebuild that index by hand. `2026-12-25_finance_read_indexes.sql` compares the definitions of
   the finance indexes on every deploy: add a new finance index to its list.
2. `SET LOCAL lock_timeout = '2s'`, then `LOCK TABLE … IN SHARE MODE` in a loop of ten attempts, each
   in its own `BEGIN … EXCEPTION` block, with a pause of 1s. A timed-out attempt leaves the queue, and
   the writers behind it go on. List all tables of the file in one `LOCK TABLE`.
3. Build the indexes after the loop. If all ten attempts fail, the file fails and the deploy stops.

`2026-12-15_membership_indexes.sql` still asks for its lock on every deploy while duplicate active pairs
exist, because it cannot create its unique index until they are resolved.

A file that also changes the table (`ALTER TABLE`) runs its statements inside the attempt instead, each
one only when its column or index is missing. Copy `2026-07-14_usdt_income_idempotency_index.sql`. Its
timeout is set inside the block, because a file applied without `--single-transaction` has no
transaction for `SET LOCAL` to bind to. Add every new file to the cases of
`manual-index-lock-wait.integration.spec.ts`.

### Dropping `tailored_resumes`: delete the `tailored-resumes/` S3 prefix in the same step

A rollback below `2026-11-21_tailored_resumes.sql` does not need the table dropped: the table is
additive and the older code never reads it. Drop it only when the feature is being removed for good.
**If you drop `tailored_resumes`, delete the `tailored-resumes/` prefix of the documents bucket
(`crm-documents-prod`) in the same step.** Those objects are the tailored resume PDFs, and they hold
candidate personal data (name, contacts, work history). The table is the only thing that points at
them: once it is gone, the daily orphan sweep has nothing to compare against, and nothing else
ever deletes them.

1. Take the database backup first (`scripts/devops/pg-backup.sh`); `DROP TABLE` is irreversible.
2. Drop the table: `DROP TABLE IF EXISTS tailored_resumes;`
3. Open a **fresh shell** for steps 3–5. Do not source `/etc/crm-backup.env` in it: that file sets
   `S3_BUCKET=crm-backups` and the Backups token, so the commands below would list and delete
   nothing in the wrong bucket and still look successful. Export the **Documents token** (§1.5,
   scope ONLY `crm-documents-prod`; the values of the GitHub Secrets `AWS_ACCESS_KEY_ID` /
   `AWS_SECRET_ACCESS_KEY`) and `S3_ENDPOINT`. The bucket below is a literal on purpose.
4. Dry run, then delete. The dry run lists the PDFs it would delete. If it lists nothing, check the
   token and the endpoint before you go on: the prefix is empty only if no tailored PDF was ever
   rendered.
   `aws s3 rm "s3://crm-documents-prod/tailored-resumes/" --recursive --dryrun --region auto --endpoint-url "${S3_ENDPOINT:?}"`
   `aws s3 rm "s3://crm-documents-prod/tailored-resumes/" --recursive --region auto --endpoint-url "${S3_ENDPOINT:?}"`
5. Confirm it is empty: `aws s3 ls "s3://crm-documents-prod/tailored-resumes/" --region auto --endpoint-url "${S3_ENDPOINT:?}"`
   prints nothing.

Never delete any other prefix of that bucket: it holds every other document family too.

### After a rollback — the mandatory next step: a revert in `main`

**Security review PR #615 round 2, SR-H-1.** This workflow does NOT touch
`main` — it only deploys an already-built image. So the rollback is
**temporary by construction**: the next merge into `main` (auto-deploy) or
the nearest Sunday 03:00 UTC (the weekly rebuild) will deploy
`main` HEAD again and silently undo the rollback — possibly at night, when no one
is watching.

**The mandatory next step after a rollback, not a footnote:** revert the
commit(s) in `main` themselves (`git revert <bad-sha>`, open a PR, merge it), so that
the next automatic deploy ALREADY IS the state you need.
Until this is done — prod rests on the honest word of the schedule, not on
your decision.

This same warning is duplicated in two places of the run itself (by
construction, not by oversight): a `::notice::` in the log of the `build` job (visible
right at launch, before waiting for the rest of the pipeline) and a separate block in the
`$GITHUB_STEP_SUMMARY` of the `deploy` job (visible on the run page without
scrolling through the many-hundred-line SSH log, and stays visible after
the log itself has scrolled out of view).

### Verification after a rollback — how to confirm it really rolled back

`GET /api/health` returns the build fingerprint (`commit`,
`apps/api/src/health/health.controller.ts`) — compare it with the requested rollback
tag the same way, by prefix match, as step 4 above (the short and
full hash are not necessarily the same length, one is always a prefix of the other).

**An honest caveat:** for images built BEFORE the build-arg
`GIT_COMMIT` appeared in `apps/api/Dockerfile` (security review PR #613),
the `commit` in the response will be `"unknown"` — that is, for part of today's
population of existing images this check answers "cannot tell",
not "yes"/"no". In this case the only way to confirm is the job summary
of the run itself (the step above) plus the fact that steps 3-4 of the build job reached
the end at all without failing.

### Emergency SSH path (not for the owner — no SSH key to the VPS)

The same result by hand, for the holder of `VPS_SSH_KEY` (usually only the deploy
pipeline itself). Use only if the workflow itself is unavailable (for example,
GitHub Actions is down):

**Security review PR #615 round 2, LOW-1:** `docker-compose.ghcr.yml` resolves
the image as `...:${IMAGE_TAG:-main}` — WITHOUT an explicit `IMAGE_TAG` in the environment and WITHOUT
`--env-file .env.production` (the only place from which `docker compose`
would pick it up itself — the file is not called `.env`, there is no autoload) the command
will silently go to the tag `main`, that is, to THE VERY broken build you are
trying to get away from. Both commands below carry `IMAGE_TAG=<old-sha>` BEFORE
`docker compose` deliberately — do not shorten them to a bare `docker compose up -d`.

```bash
ssh <VPS_USER>@<VPS_IP>
cd /opt/crm
IMAGE_TAG=<old-sha> docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  pull api nginx
IMAGE_TAG=<old-sha> docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  up -d
```

---

## 10. Maintenance

```bash
# Logs:
docker compose -f /opt/crm/docker-compose.prod.yml \
               -f /opt/crm/docker-compose.ghcr.yml \
               --env-file /opt/crm/.env.production \
               logs -f api

docker compose ... logs -f nginx

# Restart only the API (for example, after changing .env):
docker compose ... restart api

# Full stop:
docker compose ... down

# DESTRUCTIVE (destroys all data):
docker compose ... down -v
```

---

## 11. Architecture notes

### Cloudflare + real client IP

When Cloudflare proxies the traffic (Proxied = yes), `$remote_addr` in nginx is the
Cloudflare IP, not the real client's. Nginx is configured (in `nginx/conf.d/crm.conf`
and `landing.conf`) with a `set_real_ip_from <CF-CIDR>` + `real_ip_header CF-Connecting-IP` block,
which restores the real client IP into `$remote_addr` before it reaches
`X-Forwarded-For` to the API.

This is critical: the IP is recorded as legal evidence at contract
and ToS signing, and is also used by the NestJS rate limiter.

> **Without the host firewall (§1.6) this mechanism is bypassed:** a direct hit to the origin IP bypassing Cloudflare
> allows forging `CF-Connecting-IP`, since nginx trusts the CF ranges. The origin lockdown on
> Cloudflare (§1.6) is a mandatory precondition for the trustworthiness of the IP evidence. `set_real_ip_from`
> trusts ONLY the CF CIDRs (not `0.0.0.0/0`) — check this when updating the CF ranges.

The CF CIDR list must be updated when Cloudflare changes it (rarely, but it happens):

- IPv4: https://www.cloudflare.com/ips-v4
- IPv6: https://www.cloudflare.com/ips-v6

**X-Forwarded-For: nginx OVERWRITES, does not append (verified for `/api/public/*`).**
A deployment note from security-review PR #390 (the public vacancy-apply endpoint, `POST
/api/public/vacancies/:slug/apply`, relies on `req.ip` for rate-limit): all `location /api/`
blocks in `nginx/conf.d/crm.conf` **and** `nginx/conf.d/landing.conf` (the HTTP and HTTPS server blocks, both
files) use `proxy_set_header X-Forwarded-For $remote_addr;` — this **overwrites** the
header with the value of `$remote_addr` (already restored from `CF-Connecting-IP` via
`set_real_ip_from`), rather than appending to the incoming client XFF (as
`$proxy_add_x_forwarded_for` would). This is already configured correctly — the client cannot forge the XFF
that the API will see. The public `/api/public/*` vacancy endpoint is proxied through the same
`location /api/` block (there is no separate location for `/api/public/*`), so it inherits the same
protection. No changes in `nginx.conf`/`conf.d/*` were required for this — only recording the fact.

### VITE_API_URL

The value `/api` is baked into the CRM SPA bundle at the stage of building the nginx image (BuildArg).
On a change — rebuild the image (CI does this automatically on every deploy).

### Drizzle migrations vs seed

- `db:push` (`drizzle-kit push`) — idempotent schema synchronization. Run on every deploy.
- `db:seed` (`tsx src/database/seed.ts`) — creates test data. **NEVER in production.**
  Only the two ADMIN users by hand (§6).

### SEO: prerender + de-index the CRM + Lighthouse gate (task-infra-seo-gates)

**Owner: only `cheekycheese.tech` (the landing) should be indexable. `app.cheekycheese.tech`
(the CRM) is a work tool, de-indexed deliberately.**

**1. De-index the CRM.** `nginx/conf.d/crm.conf` (both server blocks, :80 and :443) returns
`X-Robots-Tag: noindex, nofollow, noarchive` on **every** response of the app domain — not only HTML, but also
the static assets (js/css/fonts/images/sw.js/index.html), because nginx **does not inherit** `add_header` in
a location that itself defines its own `add_header` (the classic nginx gotcha — see the comment in
`crm.conf` itself). The header is duplicated explicitly in each such location. `location = /robots.txt`
on the app domain returns inline `User-agent: *\nDisallow: /` — there is no file in `apps/web/dist` and none is needed.
`apps/web/index.html` did NOT get a `noindex` meta tag (outside the DevOps zone) — the nginx header covers both
the HTML and the assets, this is enough.

**2. The landing stays indexable.** `nginx/conf.d/landing.conf` did NOT get an X-Robots-Tag and did NOT
get a separate `location` for `/robots.txt`/`/sitemap.xml` — both files are served directly from
`apps/landing/dist` (Vite copies `apps/landing/public/*` into the dist root), as soon as
task-landing-seo-prerender puts them in `apps/landing/public/`. **Owner-TODO after this
task is merged and deployed:** check `curl https://cheekycheese.tech/sitemap.xml`, that the sitemap
does NOT contain a URL to `app.cheekycheese.tech` (this is the responsibility of the Coder task, but it is the owner who is
the last check before sending it to the Google Search Console, see item 4 below).

**3. Prerender in the prod build.** `nginx/Dockerfile` (the `landing-builder` stage) was switched from
`node:20-alpine` to `mcr.microsoft.com/playwright:v1.66.1-noble` (Chromium requires glibc — Alpine
does not fit; the version is pinned to the `@playwright/test` from `pnpm-lock.yaml`, upgrade them together). After
the ordinary `vite build` comes a **forward-compatible guard**: if `apps/landing/package.json` has a
`build:prerender` script (added by a separate parallel task
task-landing-seo-prerender/`feature/landing-seo-prerender`) — it is run (Playwright crawls the landing
routes and writes static HTML for crawlers); if the script is not there yet — the step is a no-op with a
`::warning::` in the build log, the ordinary CSR dist is used. This means: **the infra PR and the PR with the
prerender script can be merged in any order**, neither breaks the other's deploy.
`PRERENDER_API_ORIGIN=https://cheekycheese.tech` is passed as a build-arg in `deploy.yml` — during
the image build the old container is still alive and serving prod traffic (the switchover is later, at the
`docker compose up -d` step in the deploy job), so a call to the real prod API for data for
the prerender (for example, published vacancies) is safe.

**4. The Lighthouse CI gate.** `.github/workflows/lighthouse.yml` — a separate workflow (NOT a job in
`ci.yml`, because it is triggered only on `apps/landing/**` diffs via `paths:`, unlike the always-running
required-checks of `ci.yml`). It builds the landing with the same forward-compatible guard as
`nginx/Dockerfile` (if the `build:prerender` script is not there yet — an ordinary `vite build`), then
`npx @lhci/cli@0.15.1 autorun` against `scripts/devops/lighthouserc.json` (staticDistDir —
lhci's built-in static server, without extra dependencies) on **mobile AND desktop** presets (matrix)
with assertions `performance/accessibility/best-practices/seo ≥ 0.90`, 3 runs, median.
**NOT the LHCI default** — `@lhci/utils/src/assertions.js` defaults `aggregationMethod` to `optimistic`
(for `minScore` assertions this is literally `Math.max` over the three runs — it takes the BEST result, not the
median; verified empirically: 3 local runs gave performance 85/92/86, `optimistic`
silently passed the threshold 0.9 by the best value 0.92). `scripts/devops/lighthouserc.json` explicitly
sets `"aggregationMethod": "median"` at the `ci.assert` level — do not remove it, thinking it redundant
next to `numberOfRuns`. A red assertion colors the PR check (`Lighthouse (mobile)` / `Lighthouse
(desktop)`) — **this is NOT a required
status check** (branch protection without required checks — see `devops.md` "Branch Protection"), so
the red flag is visible, but does not block the merge hard; the orchestrator/reviewer must require green before
`merge-approved` on any PR touching `apps/landing/**`.

**5. Google Search Console — the ONLY step that is not automated (owner-TODO):**

1. https://search.google.com/search-console → "Add property" → `cheekycheese.tech` (a Domain
   property, not URL-prefix — it covers `www.` and no-`www` at once).
2. Verify ownership via a Cloudflare DNS TXT record (Search Console will show the value)
   OR an HTML file (does not fit — a SPA without static hosting of arbitrary files via Cloudflare
   Pages; DNS TXT is the simplest option with the Cloudflare DNS from §1.2 already configured).
3. After verification → Sitemaps → submit `https://cheekycheese.tech/sitemap.xml` (the file will appear
   after task-landing-seo-prerender is merged and deployed — before that a 404, this is normal).
4. **Do NOT add `app.cheekycheese.tech` as a separate property** — the CRM is deliberately de-indexed,
   there is no point in verifying it in GSC and it creates a risk of an accidental "Request indexing" of internal pages.

---

## 12. What is still NOT tested automatically

- Drizzle migrations inside the prod API container (§5) — `drizzle-kit` is not in the prod image.
- `pg-backup.sh` — requires the aws CLI and a working R2/S3 bucket.
- `scripts/devops/check-backup-freshness.sh` + `scripts/devops/interpret-backup-freshness.sh` —
  all states (not_configured / stale / fresh / aws-error) and the absence of a secret leak into the
  output were verified locally via `CRM_BACKUP_ENV_FILE`/`FAKE_MODE=1`/a stub `aws`
  (see `task-infra-prod-backup-safety-net`), but NOT over real SSH to the VPS and NOT against
  the real `crm-backups` bucket — the R2 bucket and the Backups token (§1.5) have not yet been created
  by the owner.
- TLS / Cloudflare Full (strict) handshake with the origin cert on nginx.
- A real smoke test via `https://app.cheekycheese.tech/api/health`.
- `set_real_ip_from` CF CIDR — the correctness of the real-IP restore under Cloudflare proxied.
- The host firewall (§1.6) — that the origin is really unreachable directly bypassing Cloudflare
  (check: a request to the origin IP bypassing CF should time out/be rejected).
- `pg-backup.sh` retention prune — that old backups are really deleted (epoch comparison).
- `ngx_http_realip_module` is present in the nginx image (in `nginx:alpine` it is there by default;
  confirm that the custom nginx Dockerfile does not strip it out).
- `deploy.yml` `permissions:` least-privilege — that the jobs work successfully with the trimmed token
  (build: packages:write, deploy: packages:read, the rest: contents:read).
- **task-infra-seo-gates** (nginx configtest + curl smoke passed locally via docker, see the PR —
  but NOT on real prod): `curl -I https://app.cheekycheese.tech/` really contains
  `X-Robots-Tag: noindex`; `https://app.cheekycheese.tech/robots.txt` really returns `Disallow: /`
  through Cloudflare (not only directly on the origin); `mcr.microsoft.com/playwright:v1.66.1-noble` as
  the base image of `landing-builder` does not increase the deploy build time above an acceptable level (the first
  real prod deploy after merge — measure it).

## 13. Is prod actually receiving merges? (deploy freshness)

Incident 2026-10-13..17: `Deploy` failed 16 times in a row (the API image did
not build the new `@crm/inference` workspace package) and prod stayed on the
old image for four days. Two independent signals now exist:

- `deploy-alert.yml` (reaction): opens/updates an issue in the private
  telemetry repo. **Blind spot:** it is a `workflow_run` trigger and did not
  fire for any of the 10 deploys that `auto-merge-on-label.yml` dispatched as
  `github-actions[bot]`.
- `deploy-freshness.yml` (poll, every 3 h): runs
  `scripts/devops/check-deploy-freshness.sh`, which fails the scheduled run
  when the newest conclusive (success/failure) `deploy.yml` run on `main` is a
  failure whose streak started more than 2 hours ago. Independent of trigger
  type. Exit 1 = deploy is red; exit 2 = the check could not see (fails closed).

Manual check at any time:

```bash
REPO=yaremenko-maksym/CheekyCheeseIT_CRM scripts/devops/check-deploy-freshness.sh
```

When adding a `workspace:*` dependency to `apps/api`, the same package needs
`COPY` of its `package.json` and sources plus a `pnpm --filter <pkg> build` in
`apps/api/Dockerfile` (builder stage), before `@crm/api build`.

## 14. DOU bridge (`job_bridge_deliveries`) — flag flip and rollback

Governs the environment flag `JOB_QUEUE_BRIDGE_ENABLED` (default **off**) and the durable
delivery table `job_bridge_deliveries`. Source: ADR `docs/architecture/2026-10-31-dou-bridge-run-ownership.md`
(sections 2, 4, 7 Q4). The flip itself is an owner action (A3, Q4).

### 14.1 Preconditions for the flip

1. The S6f deploy is live, so the table exists in prod. Verify read-only:
   `SELECT to_regclass('job_bridge_deliveries');` must return a non-null name.
2. CI barrier is green with the flag on (the compat-barrier suite runs both variants).
3. `JOB_QUEUE_BRIDGE_ENABLED` is currently off, or absent.

### 14.2 Flip on

1. Set `JOB_QUEUE_BRIDGE_ENABLED=true` in the prod environment (the GitHub Secrets / env
   contract, section 3). Do not commit the value.
2. Redeploy or restart the api. The flag is read once at construction, so a running process
   keeps its old value until it is restarted.
3. Trigger ONE manual DOU collection from the ADMIN UI, then watch it (14.3).
4. Keep it on. Turning it off again is the rollback path in 14.4.

### 14.3 What to watch after the flip

- The LEGACY run ends run-row-only: no `job_sources` cap or backoff is applied to DOU.
- Delivery rows move `PENDING` -> `DONE`. Count rows by `status` and `consumer` (read-only
  SELECT) after the manual run.
- `createSuggestions` is fed the posting, never an empty array.
- `lastCollectedAt` advances only after the T3/T4 drains complete without a thrown error.
- Signals to inspect: a row stuck `PENDING` after a completed run, or any `INVALID` row.
  An `INVALID` row is terminal for its version and is not retried until the item changes.

### 14.4 Flag-off drain rule — a hard precondition for turning the flag off

**Before** setting `JOB_QUEUE_BRIDGE_ENABLED=false`, run one manual DOU collection with the
flag STILL ON. Its T3/T4 drains must empty every `PENDING` row. Only then turn the flag off
and redeploy. Do not skip this step.

If the flag is turned off with rows still `PENDING`, those suggestions WAIT until the flag is
on again. They are delayed, not lost, because the rows are durable. Re-enabling the flag
drains them.

### 14.5 Follow-ups (named, not implemented)

- **(a) Optional retention of old `DONE` delivery rows.** Any retention cron for
  `job_bridge_deliveries` MUST keep every `PENDING` row. It must also not delete a posting that
  a `PENDING` row points at, which interacts with `POSTING_RETENTION_DAYS`. Retention is not
  needed for correctness.
- **(b) Drain-blocking non-terminal error (S6d availability item).** A persistent non-terminal
  error on one delivery row (not SQLSTATE 22/23) currently re-throws and blocks the whole drain
  for that source until the next run. This is an alerting and availability item to track. It
  delays suggestions for the source; it does not lose them.
