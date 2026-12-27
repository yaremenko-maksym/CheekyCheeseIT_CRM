# Origin-IP gate rollout (nginx) — runbook (fix/nginx-origin-gate-v2, PR #439,

# security review MED-6)

> **Scope:** origin-level filtering by source IP on all 4 real server blocks (`crm.conf` :80/:443, `landing.conf` :80/:443) — `nginx/snippets/origin-gate.conf`. The first attempt (`origin-access.conf`, PR #437) filtered on `$remote_addr` — a variable that `ngx_http_realip_module` already replaces with the value of the `CF-Connecting-IP` header BEFORE the gate can read it — blocking real visitors and letting an attacker through who connected directly from an address inside the published Cloudflare range without a header. PR #439 — fixed implementation (`$realip_remote_addr`, server-level `if`) + soft-launch observation mode (`ORIGIN_GATE_MODE`). This file describes how to read the observation window and how to switch modes — a direct analog of `scripts/devops/csp-report-only-rollout-runbook.md`, not duplicated here.

---

## 1. What it does NOT do (read first)

`nginx/snippets/origin-gate.conf`'s own header comment carries the same caveat — repeated here intentionally (security review, MED-5): this is **noise reduction, not access control**. The gate filters by source IP range (Cloudflare + small local/intra-host allow-list) — it does NOT check that the request really came through OUR Cloudflare zone. Cloudflare WARP, Cloudflare Workers, traffic of ANY other Cloudflare tenant — all pass the gate on equal terms with a real visitor (ranges are public). Real access control — Cloudflare Authenticated Origin Pulls (mTLS edge↔origin) + host firewall, both outside this repo's code, not yet configured at the time of this PR (owner, operational task). Known, documented limitation (MED-7) — a peer from the CF range can additionally forge `CF-Connecting-IP`, affecting the "legal" IP (contracts/ToS) and rate-limit key — one more argument for mTLS, not this filter.

## 2. What's in prod now

| Parameter                         | Value                                                                                         |
| --------------------------------- | --------------------------------------------------------------------------------------------- |
| `ORIGIN_GATE_MODE`                | `observe` (default, `.github/workflows/deploy.yml`'s top-level `env:`)                        |
| Blocks anything right now         | NO — only logs the decision per request (`nginx.conf`'s `log_format main`)                    |
| Where to see per-request decision | `origin_gate=0/1 mode=observe peer=$realip_remote_addr` — tail of every access-log line       |
| docker-compose subnet pin         | `docker-compose.prod.yml`'s `frontend`/`backend` (`172.30.1.0/24`/`172.30.0.0/24`) — see §3.1 |
| Runtime-discovery fallback        | `nginx/docker-entrypoint.d/25-origin-gate-runtime-trust.sh` — see §3.1                        |

Mechanics — `nginx/conf.d/origin-gate-mode.conf`: same pattern as `CRM_CSP_MODE` (build-arg → `map` → single variable `$origin_gate_enforce`).
`nginx/snippets/origin-gate.conf`'s server-level `if ($origin_gate_decision = "01")` blocks ONLY when `$origin_gate_allowed=0` (gate refused) AND `$origin_gate_enforce=1` (enforce mode) — in `observe` the second digit is always `0`, so `01` is unreachable, no blocking.

## 3. How to read the observation window

Look for `origin_gate=0` in the access log (Docker `json-file` driver, `docker compose logs nginx` on the VPS, or via the existing observability path) — these are REQUESTS THE GATE WILL DECLINE as soon as the mode becomes `enforce`. `peer=$realip_remote_addr` (added by security review, MED-2) — THE ADDRESS THE GATE MADE ITS DECISION ON (don't confuse with the start of the line — this is already post-realip `$remote_addr`, the visitor's own address). It's exactly `peer=` that answers the fork the observation window exists for:

- **`peer=` looks like a public IP similar to Cloudflare but matches NO range in `nginx/cloudflare-ips.txt`** → most likely Cloudflare added a new range not in the file → §3.2 (freshness check), add to the file, rebuild.
- **`peer=` — arbitrary public IP, nothing like Cloudflare (scanner, direct connection to origin bypassing Cloudflare)** → expected gate behavior, no action needed (this is exactly what the gate should reduce noise from).
- **`peer=` — address from `172.30.0.0/23` (pin) OR address logged by the entrypoint script as "trusting default-route gateway" (`docker compose logs nginx` at container start) — but `origin_gate=0`** → contradiction (these addresses SHOULD be trusted) — generator/config diverged from expectation, investigate BEFORE the flip, don't ignore.

### 3.1 Subnet pin check (MED-1 — why NOT mandatory, but useful)

`docker-compose.prod.yml`'s `ipam.config.subnet` pin — documented INTENTION of topology, but `deploy.yml`'s `docker compose up -d` never recreates an existing network — on a deploy where `frontend`/`backend` already exist with a DIFFERENT (auto-allocated) subnet, the pin may silently not apply. `nginx/docker-entrypoint.d/25-origin-gate-runtime-trust.sh` closes this INDEPENDENTLY of the pin — on every container start it reads its own default-route gateway (`/proc/net/route`, the very address host-published-port traffic actually comes from) and trusts IT, whether the pin applied or not. `docker compose logs nginx | grep origin-gate-runtime-trust` shows which address is actually trusted on this specific deploy — **this is self-sufficient protection, doesn't require a manual check before every flip**, but when investigating "why `origin_gate=0` on a trusted-by-idea peer" — it's the first step.

Optionally (doesn't block the flip): `docker network inspect crm_frontend crm_backend | grep Subnet` on the VPS — confirm the STATIC pin applied (documents real topology, useful for network drift audit over time).

### 3.2 Freshness check of `nginx/cloudflare-ips.txt` (MED-4 — MANDATORY)

```bash
scripts/devops/check-cloudflare-ips-freshness.sh
```

Diffs `nginx/cloudflare-ips.txt` against LIVE `cloudflare.com/ips-v4` / `ips-v6`. Fail-closed: network error / mismatch in EITHER direction = non-zero exit — this is NOT a "run sometimes" recommendation, but a **MANDATORY precondition of §5 step 1** (not on a calendar, not "as needed" — see §1's own header comment of the script for the full breakdown of why staleness hits ALREADY TODAY, in `observe`, via `set_real_ip_from`, regardless of `ORIGIN_GATE_MODE`).

**task-cloudflare-ips-watch (2026-08-18):** from the same day the owner enabled the Hetzner firewall (§1 step depends on this file DIRECTLY — the firewall filters by these same ranges), the very freshness of the list stopped being something you need to REMEMBER to run manually — `.github/workflows/cloudflare-ips-watch.yml` runs this same script twice a day and itself opens PR + issue on mismatch (see `scripts/devops/cloudflare-ips-watch.sh`). Precondition §5 step 1 doesn't disappear from this — before the `ORIGIN_GATE_MODE` flip itself, still run the command above manually to see a clean result with YOUR OWN eyes, not rely on "the last scheduled run was green N hours ago".

### 3.3 Gate variable regression check (MED-3)

`scripts/devops/check-nginx-perimeter.sh`'s `check_gate_keyed_on_realip` — STATIC assertion via `nginx -T` that the gate's geo-block keys EXACTLY on `$realip_remote_addr` (not an HTTP check — see the script's own header comment for why a pure curl test CANNOT catch this regression class in the context where this script is actually called). Runs automatically on every deploy (`deploy.yml`'s FATAL smoke step, `NGINX_EXEC_CMD` already forwarded) — on a local dry-run without `docker exec` access, explicitly SKIP (not silent PASS).

### 3.4 Real client addresses reach nginx (review finding B — MANDATORY before the flip)

The gate decides on `peer=` (`$realip_remote_addr`), the address the TCP connection came from. That works only while Docker publishes ports by kernel NAT, which keeps the source address. If a published port goes through Docker's **userland proxy** instead (`"userland-proxy": true` with no matching iptables rule, and notably **IPv6** without ip6tables NAT rules), every external connection arrives from the bridge gateway, the very address `25-origin-gate-runtime-trust.sh` trusts. The gate then cannot tell anyone apart: `origin_gate=1` on every line, a **silent dummy**, in `observe` and in `enforce` alike. Nothing fails, so this needs its own check.

How to check, on the VPS, over the same observation window as §3:

```bash
docker compose logs nginx | grep origin-gate-runtime-trust   # the trusted gateway address, GW
docker compose logs --since 24h nginx | grep -o 'peer=[^ ]*' | sort | uniq -c | sort -rn | head -20
```

- **Pass:** `peer=` shows many distinct public addresses (Cloudflare ranges plus the odd scanner); GW appears rarely or not at all.
- **Fail:** `peer=` is GW (or one private `172.x` address) on almost every line. Do not flip. Find which family or port is proxied (`ss -ltnp` on the host: a `docker-proxy` listener on the public 80/443 for that family) and fix the publication first, e.g. kernel NAT rules for IPv6 or the daemon setting. A running `docker-proxy` process alone is not the signal: it also runs next to working NAT; the `peer=` spread is.

Without `docker compose logs` access, the same field is in the nginx access log inside the container.

## 4. When to switch to enforce

Guide — **by signal, not by calendar**, same principle as CSP report-only:

- §3 (`origin_gate=0` grep) does NOT show UNEXPECTED entries (beyond confirmed "just scanner/noise") over the last ~7 days of real traffic.
- §3.2 freshness-check green **at the moment of the flip decision** (not "was green sometime").
- §3.3 regression check green on the last deploy (check the log of the last `deploy.yml` run).
- §3.4: `peer=` carries real client addresses, not the bridge gateway, for IPv4 and IPv6 (else the gate is a silent dummy and the flip changes nothing).
- Owner confirmed (usual project practice — see `.claude/agents/memory/*/lessons.md` "Mandatory User Testing").

## 5. How to switch to enforce (procedure)

**One variable, one place:** `.github/workflows/deploy.yml`'s top-level `env:` block — `ORIGIN_GATE_MODE: observe` → `ORIGIN_GATE_MODE: enforce`.

**Enforced in CI (backlog FilterC, 2026-12-15):** the freshness precondition in step 1 is no longer procedural only. The `quality_core` step "Origin gate flip needs fresh Cloudflare ranges" (`scripts/devops/check-origin-gate-flip.py`) detects a PR that moves `ORIGIN_GATE_MODE` to `enforce` and fails it unless `check-cloudflare-ips-freshness.sh` is clean in that run. It counts as a flip: the top-level `env:` value, the `nginx/Dockerfile` ARG default, a job- or step-level `env: ORIGIN_GATE_MODE: enforce` (it overrides the top-level value), a literal `ORIGIN_GATE_MODE=enforce` in a `build-args:` block, and a literal `--build-arg ORIGIN_GATE_MODE=enforce` in a `run:` step. Keep the top-level value the only place the mode is set. Still run the check by hand at the moment of the flip (section 3.2).

1. **Preconditions (ALL, not "at least one"):**
   - `scripts/devops/check-cloudflare-ips-freshness.sh` green — see §3.2.
     If RED: update `nginx/cloudflare-ips.txt` (both `ips-v4`/`ips-v6`), rebuild, REPEAT this step from scratch.
   - §3 (observation window) does not show unexplained `origin_gate=0` over the last ~7 days.
   - Last `deploy.yml`'s "Smoke test — nginx perimeter" run green (indirectly confirms §3.3).
2. `.github/workflows/deploy.yml` — change `ORIGIN_GATE_MODE: observe` to `ORIGIN_GATE_MODE: enforce` in the top-level `env:` block.
3. Local dry-run BEFORE the push (same pattern as CSP runbook §4 step 2):
   ```bash
   docker build -f nginx/Dockerfile -t crm-nginx-test \
     --build-arg VITE_API_URL=/api --build-arg ORIGIN_GATE_MODE=enforce .
   docker run -d --name crm-nginx-test -p 8080:80 \
     -v /path/to/dummy/certs:/etc/nginx/certs:ro crm-nginx-test
   NGINX_EXEC_CMD="docker exec crm-nginx-test" \
     scripts/devops/check-nginx-perimeter.sh http://localhost:8080
   ```
   All cases, including "gate-variable regression guard" (§3.3), PASS.
4. Regular PR (not a bootstrap exception) → review → `merge-approved` from the owner → CI squash-merge → auto-deploy picks it up on the next cycle — `deploy.yml`'s build job passes `ORIGIN_GATE_MODE=enforce` as build-arg to the nginx image, deploy job's smoke step (§3.3, FATAL) verifies the switch itself on the very next deploy.

## 6. Rollback (if something broke after the flip)

The same `env: ORIGIN_GATE_MODE:` — reverse operation (`enforce` → `observe`, `git revert` of the commit from §5 step 2 or manually) → PR → merge → redeploy — the gate only logs again, blocks nothing, until the break cause is found. Does NOT roll back `peer=`/`origin_gate=`/`mode=` fields in the log — they're written in BOTH modes (§2), observation continues without interruption.

## 7. Known limitations

- **MED-5 / §1 (this is NOT access control).** See this file's header — not repeated here in full on purpose, but this is the MOST IMPORTANT limitation, read it before relying on this gate for anything else.
- **MED-7 (pre-existing, not fixed by this PR).** A peer from ANY Cloudflare range can forge `CF-Connecting-IP` — nginx trusts it (`set_real_ip_from` trusts the range, not a specific IP inside it). Affects the "legal" IP (contracts/ToS, `crm.conf`'s own comment "must be un-spoofable") and the `limit_req_zone $binary_remote_addr` key (counted AFTER realip substitution — header rotation by a peer inside the CF range bypasses the nginx-level rate-limit). The only real control — Cloudflare Authenticated Origin Pulls (mTLS), not a range filter — owner's operational task, outside code.
- **Freshness — now both on schedule and on demand.** This section used to claim `check-cloudflare-ips-freshness.sh` was intentionally NOT set up as a scheduled job (DevOps golden rule — no extra recurring jobs). With task-cloudflare-ips-watch (2026-08-18) that's no longer true: the Hetzner firewall (§1) made list staleness able to drop real visitors, not just noise in logs, and that outweighed golden rule #4 — `.github/workflows/cloudflare-ips-watch.yml` runs the same check twice a day (see `scripts/devops/cloudflare-ips-watch.sh`). As a MANDATORY procedure step (§5 step 1, §3.2 above) the command still runs MANUALLY right before the flip — scheduled run covers "don't forget on average", not "checked right now, with your own eyes".

## 8. Related files

- `nginx/snippets/origin-gate.conf` — the enforcement logic itself + MED-5 caveat "noise reduction, not access control".
- `nginx/conf.d/origin-gate-mode.conf` — observe/enforce `map` mechanism, `__ORIGIN_GATE_MODE__` placeholder.
- `nginx/cloudflare-ips.txt` — canonical source of CF ranges (feeds BOTH `set_real_ip_from` and the gate allow-list) + MED-4 freshness requirement.
- `scripts/devops/generate-cloudflare-nginx-snippets.sh` — generates `set_real_ip_from` + gate geo-block from `cloudflare-ips.txt` at build time.
- `nginx/docker-entrypoint.d/25-origin-gate-runtime-trust.sh` — runtime discovery (MED-1), belt-and-suspenders over the static pin.
- `docker-compose.prod.yml` — `frontend`/`backend` networks, `ipam.config.subnet` pin (MED-1 §3.1).
- `scripts/devops/check-nginx-perimeter.sh` — includes body-limit + default_server + real-visitor + gate-variable (MED-3) checks.
- `scripts/devops/check-cloudflare-ips-freshness.sh` — MED-4 freshness gate.
- `.github/workflows/cloudflare-ips-watch.yml` + `scripts/devops/cloudflare-ips-watch.sh` — task-cloudflare-ips-watch (2026-08-18), runs the check above twice a day and itself opens PR (update `cloudflare-ips.txt`) + issue (steps for Hetzner firewall) on mismatch.
- `.github/workflows/deploy.yml` — top-level `env: ORIGIN_GATE_MODE:` (single source of truth) + nginx build-arg + `NGINX_EXEC_CMD` + FATAL post-deploy smoke-test.
- `scripts/devops/csp-report-only-rollout-runbook.md` — a similar runbook for CSP report-only, same single-variable + observation-window pattern.
