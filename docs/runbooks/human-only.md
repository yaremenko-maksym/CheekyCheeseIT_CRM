# The "human only" registry and the conversion rule

**For:** any agent that hits a step it cannot perform. For the owner — as a list of
what is still required from them.
**Source:** `docs/architecture/2026-08-22-afk-pipeline-migration.md` item 18 (the inverted
`wizard` from `mattpocock/skills`).

---

## The conversion rule

The source's original trick is to generate an interactive bash wizard that walks a human through
the steps. It does not fit us literally: the owner is remote and often on a phone, and a terminal wizard
is useless there.

So the trick is inverted. You hit a "human only" step — **first try to kill it**:

1. **Automate it in the repository.** Idempotent and self-verifying, with a loud failure on a
   mismatch of expectations. The reference is prod DDL: agents have no SSH, so the SQL goes as a
   `deploy.yml` step, is applied idempotently, and after being applied the step is **removed** (de-wired), so it does
   not hang around dead. Steps forgotten in the removed state we later cleaned up with a separate PR — removal is
   part of the trick, not an optional continuation.
2. **If it cannot be automated** — reduce the human part to **one action line**,
   readable from a phone: what to open, what to click, what to send back. Not a screenful of instructions, but
   one line. Everything that can be prepared in advance (values, links, ready text to paste), the
   agent prepares itself.
3. **Record it here** — with a date, a reason, and what exactly is already automated.

**Observability:** the registry must **shrink**. An item that has stood for two months without a single
attempt at automation is debt, not the nature of things.

---

## The registry

### 1. Applying DDL in prod

**Why a human:** agents have no direct SSH to the VPS.
**Automated:** yes, fully. The SQL is placed in `apps/api/drizzle/manual/<date>_<what>.sql` and
wired in as a step in `.github/workflows/deploy.yml`; it is applied idempotently on deploy.
**Human remainder:** one decision — "we ship". After that — the merge, everything else by itself.
**Mandatory tail:** after it is applied, the step is removed from `deploy.yml` in a separate PR.

### 2. Cloudflare IP ranges in the Hetzner firewall

**Why a human:** agents have no access to the Hetzner Cloud API; the firewall rule is edited in the panel.
**Automated:** observation — `.github/workflows/cloudflare-ips-watch.yml` watches for a
change in the published list.
**Human remainder:** apply the changed list in the firewall rule.
**The cost of delay has grown:** after the perimeter was turned on (2026-08-17), a stale list **takes down
the site**, not just makes noise. This is A3 per `rules/common/autonomy-levels.md` — ask immediately.
**Where to move:** a Hetzner API token in the secrets + an apply step — then no human step
remains at all.

### 3. CI secrets and tokens

**Why a human:** entering credentials is forbidden for agents by policy, and this will never
be automated.
**Automated:** preparation — the agent names the exact secret name, its purpose, and where it is
obtained; verification — CI fails loudly if the secret is absent.
**Human remainder:** paste the value in the repository settings.
**Request format:** one line — "Settings → Secrets → New: `<NAME>`, the value is taken from `<where>`".

### 4. Switching the CSP from report-only to enforcing

**Why a human:** a live pass over the routes that nobody has opened is needed — telemetry for them
is empty, and "0 violations" means "nobody visited", not "the directives work".
**Automated:** collection of violations and the digest.
**Human remainder:** walk over the uncovered routes on report-only prod so that the data
appears.
**Where to move:** a synthetic Playwright pass over the list of routes instead of a human — then the item
closes entirely.

### 5. Merging a PR

**Why a human:** an intentional gate, not an automation gap. Not subject to conversion under any
conditions.
**Human remainder:** the word "we merge" in the chat. After that the label `merge-approved` and CI.

### 6. Generation in Claude Design (design-gate Tier 1)

**Why a human:** there is no headless API, the session is interactive.
**Automated:** a bridge via an artifact in the repository (`docs/design/<slug>.md` + `design.png`),
so the coder works without access to the design session.
**Human remainder:** the generation itself, when the orchestrator cannot drive it.
**Degradation:** a text spec from `ui-ux-designer` Mode A, marked in the PR body as
`design-gate: degraded` with a reason.

### 7. SPF and DMARC DNS records on the root domain

**Why a human:** the records live in DNS (Cloudflare), not in code; agents have no Cloudflare API
token. The spec says so directly (§12): "Both records live in DNS, not in code — the executor can prepare them,
only the owner can apply them".

**What was measured (2026-09-01, spec §12).** DKIM on the root is present. SPF is present on the sending
subdomain, but the sender address (`CONTACT_FROM_EMAIL` = `site@cheekycheese.tech`) lives on the **root**, where SPF
is **absent**. DMARC is absent entirely. The signature partially compensates for the mismatch, but
the alignment is fragile — and item 7a starts sending, with this sender, emails that a human
MUST see (a confirmation request, a signature request).

**Automated:** preparation — both records are ready to paste verbatim, below.

**Human remainder:** two lines in Cloudflare → DNS for the zone `cheekycheese.tech`.

```
Type: TXT   Name: @               Value: v=spf1 include:amazonses.com ~all
Type: TXT   Name: _dmarc          Value: v=DMARC1; p=none; rua=mailto:<address>; fo=1; adkim=r; aspf=r
```

**Step 0, mandatory before pasting — check the `include` against the Resend page.** Open in Resend
`Domains → cheekycheese.tech → DNS records` and take the `include:` mechanism FROM THERE, not from the line above.
This is not over-caution: `include:amazonses.com` expands into the SHARED outbound Amazon SES pool,
used by all its customers, meaning SPF for our domain will pass not only our sender
(SR-M-4). The value above is what Resend was publishing as of 2026-09-01; the provider changes the pool, and an SPF
pointing to the wrong place is worse than an absent one — it authoritatively allows strangers and forbids ours.
If it does not match — paste what is on the page, and fix the line in this file.

**An option for the owner (their decision, not the executor's).** Instead of extending the root, the
sender (`CONTACT_FROM_EMAIL`) can be moved to the sending subdomain — for example `noreply@send.cheekycheese.tech`
— and a narrow SPF kept there, leaving the root without SPF at all. Then a stranger SES customer could not pass
the check in the name of the root domain from which we write. The cost: editing a constant in `deploy.yml`,
a new DKIM record for the subdomain in Resend, and that emails will go from a different address (for some recipients
this will reset the sender's accumulated reputation). The decision is irreversible within the reputation — that is why
it is here, not in code.

**Why exactly this:**

- `include:` — the mechanism that Resend publishes for its outbound pool (see step 0).
- `~all` (softfail), not `-all`: a hard refusal on the root would reject mail from any other sender
  of this domain that we currently do not know about. Tighten it — after the DMARC reports show
  who else sends in our name.
- `p=none` — observation. The `quarantine`/`reject` policy is set **after** the reports
  confirm that legitimate mail passes; set immediately, it would silently drop what we have not yet
  aligned. **The deadline and condition for tightening are item 7.1 below**, and it has a date: without it "still
  observing" becomes forever (like the report-only CSP in #467).
- `adkim=r; aspf=r` — non-strict alignment: the sending subdomain and the root are treated as one family.
  It is exactly the "sender on the root, SPF on the subdomain" mismatch that makes strict mode dangerous here.
- `fo=1` — a report on EVERY failure of either of the two checks, not only on the failure of both.

**The owner's decision (A2 per `rules/common/autonomy-levels.md`):** the `rua=` address. The recommendation is
to set up a separate mailbox (for example `dmarc@cheekycheese.tech`) and not send the reports to the work email:
they arrive daily, as machine XML, and in a shared mailbox people stop opening them after a week. Until
the address is named, the record cannot be pasted — `rua` without an address is invalid, and DMARC without `rua`
reports nothing and exists for no reason.

**Verification after pasting (the agent can do it itself, needs no access):**

```bash
dig +short TXT cheekycheese.tech    | grep spf1
dig +short TXT _dmarc.cheekycheese.tech
```

**Where to move:** a Cloudflare API token in the secrets + a record-check step in CI — then only
the first paste remains, and the mismatch starts being caught by itself (the same trick as
`cloudflare-ips-watch.yml` in item 2).

---

### 7.1. Tighten DMARC to `p=quarantine` — with a deadline, not "someday"

**Why a separate item.** `p=none` rejects nothing: on this policy neither SPF nor DMARC
stops a spoof from our domain, only the DKIM signature protects. Observation is a temporary state
by definition, but it is exactly here that the temporary turns into the permanent: the report-only CSP
lived like that for months and was never switched off (#467). That is why the step has a date, not a condition "when there is time".

**Date.** `the date of pasting the record from item 7` + 30 days. Fill in the actual one at pasting:
`pasted ______ → tighten no later than ______`. Thirty days is not a round number: aggregated
reports arrive once a day, and a month is enough to see in them both rare senders (a mailing
once a week) and monthly ones (an invoice from a contractor).

**The condition checked before the change** (one, and it is measurable): in the reports for the last
14 days there is NOT a single source that (a) sends from our domain, (b) fails both SPF and DKIM,
and (c) is at the same time ours. If there is such a one — first align it, then tighten: `quarantine` moves its
mail to spam silently.

**What to change:** in the record `_dmarc.cheekycheese.tech` replace `p=none` with `p=quarantine`; `rua`,
`fo`, `adkim`, `aspf` — unchanged. The next step (`p=reject`) — by the same trick and no sooner than
30 days after `quarantine`, as a separate record in this file.

---

### 7.2. A test email to the owner after deploying item 7a

**Why a human:** a real email goes out only with the prod key `RESEND_API_KEY`, and it exists only on
prod (on dev the sender intentionally makes no attempts at all — rows accumulate as `QUEUED` with one
`warn` at boot). Only someone who has the personal mailbox can verify that the email actually reaches it.

**When:** right after the first deploy with the email queue (`notification_emails` + the sender), BEFORE
putting anything else on it.

**How (five minutes, breaks nothing):**

1. Make sure your account in the CRM has a personal address: profile → addresses, type "personal".
   None — add one (confirmation is NOT required: emails go to it even without confirmation).
2. Trigger any event that sends an email TO YOU personally. The cheapest and most reversible — ask
   the second admin to propose a default-share change to you (type `SHARE_CONFIRM_REQUIRED`, the email
   "Default-share change request"). Withdraw the proposal — **only after the email
   has arrived**: the sender wakes up once every 15 seconds, and a proposal withdrawn before its tick
   does not go out as an email at all (`SKIPPED`, `skip_reason = STALE` — see the table below). The email received
   — the proposal can be withdrawn, it no longer affects the verification.
3. After 15–30 seconds, check the personal mailbox, including "Spam" and "Promotions". The subject — the same as in
   the reference (`notification-email-copy.spec.ts`), the email has ONE button, and it leads to `/pending`.
4. Check the trace in the database: the row of this notification in `notification_emails` must be `SENT`
   with a non-empty `sent_at` and `sent_to_email` = the personal address.

```sql
-- read-only; personal data is not printed, except your own address
SELECT status, skip_reason, attempts, sent_at IS NOT NULL AS stamped, last_error
  FROM notification_emails
 ORDER BY created_at DESC
 LIMIT 5;
```

**How to read the result:**

| What is seen             | What it means                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SENT`, email in mailbox | the channel works end to end — done                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `SENT`, no email         | deliverability, not code: look at item 7 (SPF/DMARC) and "Spam"                                                                                                                                                                                                                                                                                                                                                                                                             |
| `QUEUED`, `attempts = 0` | the `RESEND_API_KEY` key did not reach the container — check `.env.production`                                                                                                                                                                                                                                                                                                                                                                                              |
| `FAILED`                 | the email will no longer go out, there will be no retries. `Resend API HTTP <code>` — a provider refusal, investigate by code (the address is not in `last_error`, intentionally); a single word like `TypeError` — the network or the provider is unreachable, repeat the check later; repeated with the same word — not the network, bring the text to a developer; a phrase starting with `decideDelivery:` — a failure in our code, bring the text to a developer as is |
| `SKIPPED`, `skip_reason` | there should not have been an email: `NO_ADDRESS` — step 1 was skipped, `CHANNEL_OFF` — the type is turned off in settings, `USER_ARCHIVED` — the account is archived, `STALE` — there is nothing left to respond to: the approval was withdrawn, recreated, or decided, the contract was signed                                                                                                                                                                            |

**Where to move:** nowhere. This is a "once after enabling the channel" check, and automating it would
mean sending real emails from CI.

### 8. Vacancy sourcing: activation flags and restart in production (added 2026-11-14)

**Why a human:** the `JOB_*_ENABLED` flags are not written by `deploy.yml`; they live only in
`/opt/crm/.env.production`, and agents have no SSH by default. Activation is an owner decision (A3, plan Task 8.2).
**Automated:** nothing yet. The flags, their meaning and their rollback are in `docs/runbooks/vacancy-sourcing.md` §9
and §14; the per-source switch is an ADMIN button, not an env key.
**Human remainder:** per wave, one line — set the named flag in `.env.production`, recreate the `api` container (`docs/runbooks/vacancy-sourcing.md` §9; a plain
`docker restart` does not reload the env file), reply with
`/api/health` `commit`.
**Where to move:** write the flags from repository variables in the `deploy.yml` env step, so a flag change is a
reviewed PR and the server file stops being the source of truth.

### 9. Vacancy sourcing: source credentials and quota meters (added 2026-11-14)

**Why a human:** API keys (`JOOBLE_API_KEY`, `RAPIDAPI_KEY`, `THEIRSTACK_API_KEY`, `REED_API_KEY`; the worker's
`GEMINI_API_KEY`, `GROQ_API_KEY`) are obtained under the owner's accounts and their terms; agents never enter
credentials (item 3). The quota value behind each `job_account_meters` row is the owner's reading of the provider's
terms.
**Automated:** verification — the provider canary (`.github/workflows/provider-canary.yml` daily,
`provider-canary-weekly.yml` weekly for JSearch and TheirStack) calls every keyed source (except Careerjet), and also Etherscan, Jev, Cloudflare
Workers AI and OpenRouter through the production client; reds and who acts: `docs/runbooks/provider-canary.md`.
The worker's `GEMINI_API_KEY` and `GROQ_API_KEY` have no check. A quota source without a meter row is refused `METER_MISSING`, so a missing step fails closed.
**Human remainder:** obtain the key, put it in the server env file, state the quota (unit, limit, reset); the meter row
itself goes in as a `deploy.yml` DDL step (item 1). Rotation: replace the key, recreate the `api` container, re-run the provider canary through `workflow_dispatch` (for Careerjet, which the canary does not call, read the source's health in the CRM's source list).
**Where to move:** nowhere for the credential itself; the meter row is already automatable.

### 10. Vacancy sourcing: read-only production checks (added 2026-11-14)

**Why a human:** plan Task 8.3 reads production aggregates and the API log; that needs production access.
**Automated:** the queries and the log greps are ready in `docs/runbooks/vacancy-sourcing.md` §13; the build
fingerprint is public (`GET /api/health`, field `commit`).
**Human remainder:** none for read-only queries. The owner gave standing permission: an agent that has production
access runs them itself and does not ask per session. It uses a `default_transaction_read_only=on` session, sends only
`SELECT`, reads aggregates only and keeps production figures out of the repo, PRs and public logs. Every write, DDL
or restart in production still needs the owner.
**Where to move:** a read-only database role plus a `workflow_dispatch` job that runs §13.2 and posts the counts. The
job does not exist yet.

### 11. Vacancy sourcing: calendar reviews (added 2026-11-14)

**Why a human:** a source's terms are read by a person; no code reminder exists.
**Automated:** `DEADLINE_NEAR` health event 30 days before `RECRUITEE_TOKEN_DEADLINE` (2027-02-10), if the Recruitee
source is enabled by then.
**Human remainder:** 2027-01-15 catalog review (every enabled source and every owner-accepted risk in
`providers/owner-decisions.ts`); 2027-02-10 Recruitee token deadline decision.
**Where to move:** a scheduled task that opens an issue on each date.

### 12. Restricted read-only SSH account for a manager (added 2026-11-28)

**Why a human:** agents have no SSH to the VPS, and creating a host user, an sshd rule and a root timer is a
privileged change to the prod host.
**Automated:** nothing; every command and the full allowlist script are in `docs/runbooks/vps-manager-ssh.md`.
**Human remainder:** run the runbook's sections 1-5 once per manager, the verification checklist (section 7), and
the revoke procedure (section 8) when access ends. Decide first whether `api` / `nginx` logs may be shown.
**Where to move:** nowhere soon; granting host access is an owner decision.

### 13. Open CODEOWNERS zones and the Owner Verdict gate (added 2026-11-28)

**Why a human:** branch protection and repository settings need admin rights no agent holds, and the gate exists
precisely because agents share the owner's GitHub account: the `Owner Verdict:` review must be typed by the owner.
**Automated:** `.github/CODEOWNERS` opens `apps/web`, `apps/landing`, `apps/e2e` and `docs` with re-protected
exceptions; the `Owner Verdict` job (`.github/workflows/flow-gate.yml`) fails a non-owner PR that touches a critical
zone or trips the fail-closed scanner until a fresh owner verdict; `.github/workflows/owner-verdict-merge.yml`
squash-merges it once every required check is green. What is protected and why: `.github/CODEOWNERS.md`.
**Human remainder:**

1. Add `Owner Verdict` to the required status checks of `main`, bound to the GitHub Actions app (app_id 15368, like
   the existing contexts). Until then a red `Owner Verdict` does not block a merge by anyone with write access.
2. Enable "Require review from Code Owners" only after deciding the lockout question in `.github/CODEOWNERS.md`
   ("Before enabling Require review from Code Owners"): with `* @yaremenko-maksym` and `enforce_admins: true`, every
   PR authored from the owner's account (all agent PRs) needs a code-owner approval its author cannot give.
3. Post the verdict as a PR review (Comment or Approve), never an issue comment. First line `Owner Verdict: APPROVE`
   (or `BLOCK`), and a line `Commit: <full 40-hex head sha>`. A push after the verdict needs a new one. Never edit a
   verdict review: an edited owner review resets the verdict (red) until a new, unedited review is posted. To retract
   an APPROVE, post a BLOCK review; dismissing a BLOCK does not lift it.
   Owner test (once): from a write-role account that is not the owner, try to edit an owner review body on a test PR.
   If GitHub allows it, the reset rule above is what stops it; record the result in `.github/CODEOWNERS.md`.
4. Optional: enable "Allow auto-merge" in the repository settings; the merge workflow does not need it.

**Where to move:** nowhere: the verdict is the owner's by design. The marker can be posted from the owner's account
by an agent until the Architect adds the `pre:bash:owner-verdict-marker` hook (owner requirement item 4, reported in
PR 11, not built).

### 14. Sweeping stranded agent scratch checkouts (added 2026-12-15)

**Why a human:** an agent cannot tell whether another agent's checkout is abandoned, so
`pre:bash:cross-agent-blast` refuses that removal. The session main thread can remove its own session's subagent
checkouts. Checkouts left by sessions that have ended stay until someone outside every session removes them.
**Automated:** `scripts/devops/sweep-orphan-worktrees.sh` lists this repository's worktrees under `/tmp/claude-*/`
whose directory is missing or older than N days (default 3). It skips locked ones and refuses to run when any
agent marker is set (`CLAUDECODE`, `CLAUDE_CODE_SESSION_ID` and the rest of `AGENT_MARKERS` in the script), so run it
from a plain terminal, not from a Claude, Codex, Gemini or OpenCode session. `pre:bash:cross-agent-blast` also
refuses it from an agent's Bash tool (`OWNER-SWEEP`).
**Human remainder:** from the main checkout, run the script without arguments (a dry run) and read the list. Then
run it again with `--yes`. It removes the listed checkouts one literal path at a time and runs `git worktree prune`
once. Use `--days N` to change the threshold.
**Where to move:** a scheduled owner task, once the dry-run lists have been clean for a few weeks.

### 15. Runner repository variables `CI_RUNNER` / `CI_RUNNER_TRUSTED` (added 2026-12-24)

**Why a human:** a repository setting that changes where every job runs; agents do not change repository
settings.
**Automated:** every workflow job picks its runner through these two variables and falls back to the hosted
runner while they are unset (`scripts/devops/check-runner-variable.py` enforces the form).
**Human remainder:** set the two variables only after the preconditions in the paragraph "Before either
variable is set" of §M1 in `.claude/tasks/task-audit-hardening.md` are met. Until then, both stay unset.
Two allow-listed jobs keep a literal `runs-on:` and do not move when a variable is set: `deploy.yml`
`smoke` and `restore-drill.yml` `drill`.
**Where to move:** nowhere; this is a one-time switch.

---

## What is NOT written here

- Steps that the agent **can** do but was too lazy to. The registry is not a place for delegating upward.
- The owner's decisions — they go to the decision brief (`rules/common/autonomy-levels.md`), not here.
  Here only **actions** that require access the agent does not have.

## Related

- `.claude/rules/common/autonomy-levels.md` — the owner's decisions (not actions).
- `docs/runbooks/deployment.md` — how the deploy works.
- `docs/runbooks/origin-mtls-and-firewall.md` — the perimeter and the firewall.
