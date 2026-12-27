# API permission-denied watch — runbook

Measure 2 of the least-privilege ADR (`docs/architecture/2026-10-17-db-least-privilege-roles.md`,
"What step 4 does not reach"). Workflow: `.github/workflows/api-permission-denied-watch.yml`.

## What it is

- When Postgres refuses the API a query (SQLSTATE 42501), the API's one chokepoint
  (`privilege-denied-reporter`) writes a log line and appends one record to its **privilege
  journal**: `{"ts":"...","line":"db_privilege_denied sqlstate=42501 table=<T> ctx=<C>"}`. `table`
  holds only `[A-Za-z0-9_$.?-]`, `ctx` is `pool` or `client`. Production only, at most 1000 records
  per process start; a failed write never affects the request.
- The file is `/opt/crm/privilege-journal/journal.jsonl` on the server, mounted into the api
  container as `/var/lib/crm-privilege-journal/journal.jsonl`. A deploy does not empty it.
- **The watch** (`scan-api-permission-denied.sh`) opens one `ssh` session with a key of its own.
  That key can do one thing: print the journal. `check-api-permission-denied.sh` judges the output.
- **The deploy** (`deploy-stack-on-vps.sh`) reads the same file and fails on a record written since
  the new api container started.
- Watch exit codes: `0` clean, `1` a refusal in the last 36 hours, `2` blind (the journal
  was not read to its end). Both `1` and `2` turn the run red.
- GitHub starts the schedule a few times a day, not every 30 minutes. That is why the window is 36
  hours.

## When the watch is red

- `HIT table=<T> ctx=<C> count=<N>`: the API's role lacks a grant on `<T>`, or a query touches a
  table the role must not have. `unknown` means Postgres named no table; find it in the API log by
  the time printed. Fix the privilege manifest or the query, deploy, then empty the journal:
  `docker compose exec -T api truncate -s 0 /var/lib/crm-privilege-journal/journal.jsonl`
  (in `/opt/crm`, with the compose files the deploy uses). Without that the run stays red until the
  last record is 36 hours old.
- `not pinned with command=`: the key can run commands on the server. Correct its line in
  `authorized_keys` (below) at once.
- Any other blind run: the `ssh` error above the message says why. No journal file means the API
  cannot create it: check the directory's owner (below).

## What the deploy's log scan matches

The deploy also counts 42501 lines in the new container's logs. It only warns. The watch does not
read logs at all.

- **The contract (primary):** the line the API's one chokepoint emits (PR #1042,
  `privilege-denied-reporter`): `db_privilege_denied sqlstate=42501 table=<T> ctx=<C>`, with
  `table=unknown` meaning the 42501 named no table. The scan matches it **anchored on the logger
  context** it is emitted under, `[DatabasePrivilege] db_privilege_denied` ... `sqlstate=42501`,
  and reads the table from the `table=` field, never from Postgres text. The anchor means request data echoed into some other handler's message cannot
  forge the primary pattern without also injecting that bracketed context. **Two things the API
  must keep stable, both part of the contract:** the context name `DatabasePrivilege`, and the
  line staying on Nest's **text** `Logger.error` (a pino record at warn level carrying a genuine
  42501 would be dropped by the level rule below).
- **Belt and braces (secondary):** the text `permission denied` and `must be owner|superuser`, for a
  privilege error that did not pass the chokepoint (a callback-style pool call) or while the
  chokepoint is not deployed.
- They can fire for the same failure (a handler's diagnostic line quotes the Postgres message), so
  the deploy counts them separately.
- **Not matched on purpose:** a bare `sqlstate=42501` or `code: 42501`. It matched #1042's diagnostic
  fragment `db_sqlstate=42501` (one failure counted twice), and a client can put it in a query string.
- **Changing a token in that line is changing the alert.** Change the checker's pattern with it; nothing
  in the repository ties the two together except this contract and the test fixtures.
- **Client-influenced logs:** Fastify's request logger writes `req.url` (query string included),
  `hostname` (from the Host header) and the requested path of a 404 into pino JSON records. Those
  records are dropped (below level 50) or stripped of `req`/`res`/`reqId` (level 50 and above)
  before matching, so an anonymous request cannot forge a hit
  through a pino record. How the filter fails matters more than how it works:
  - The level is read **from the text** (`{"level":NN`), never from a successful parse. Docker's
    json-file driver splits any line over 16384 bytes and `--timestamps` stamps **each chunk inline**,
    so a long record arrives with a second timestamp inside it; where the stamp lands decides whether
    `json.loads` works, and the client chooses (pino doubles each `"` it escapes). The old filter kept
    what it could not parse, request data included.
  - A record that will not parse has its embedded stamps stripped and is parsed again. One that
    still will not, but looks like pino, is **dropped, never kept**, and counted in a warning. A genuine error inside one would
    be missed, which is why the discard is visible rather than silent.
  - A **canary** goes through the same python invocation, and the filter must do every job it exists
    for: a level-50 record **with a `req` and a `reqId`** must come back exactly, with both removed
    (a filter that only drops level 30 leaves them in and fails); a level-30 record must not come
    back; a truncated level-50 record must not come back **and must be counted** as unparsed. A
    `python3` that exits 0 with empty output, copies its input, or does only part of the job fails
    the deploy instead of turning a genuine hit into "clean".
  - **One hostile line cannot blind the scan.** Each line is processed on its own: the level is read
    from at most three digits, "looks like pino" is decided separately from the level, and any
    exception on a line (a 5000-digit level, a 200000-deep array) drops and counts that line
    instead of aborting the filter. A stranger who can put such a line into a log could otherwise
    switch the scan off.
  - The deploy scan calls `docker compose logs` **without** `--timestamps`, so Docker's inline chunk
    stamp is not produced there today; the same hardened filter and the same chunked-record test run
    against it anyway, so adding the flag later cannot reopen the hole.
  - A text log line that echoes user input can still be forged. That is why no log line fails a
    deploy or turns the watch red: the journal does.

## What the gate can and cannot trust

- **The deploy and the watch fail on the journal and never on a log line.** The deploy's log scan is
  report-only: its hits are printed as warnings ("... NOT gating"). A gate a stranger can trip is
  worse than no gate: it blocks releases on demand and teaches people to disable it. What stays
  fatal is our own tooling failing to **look** (an unreadable log, no `python3`, a filter that fails
  its canary, a journal the API cannot read or write).
- **Why not the log:** Nest's text log lines carry decoded request data. Measured on a real stack
  (Nest 11, Fastify 5, drizzle-orm 0.45.2, node-postgres, Postgres 16): a public route whose slug
  reaches a query makes Drizzle put `params:` into its error message, Nest logs that message as a
  text line, and `%0a` in the same parameter lets a stranger start a physical log line. The contract
  line's anchor needs only a space and a bracket, which `%20` and `%5B` supply.
- **Why a file and not a secret in the log line** (decision of the PR #1041 review): the deploy
  prints the API's logs into a **public** Actions log on a failed health check, and one published
  line would make a secret replayable. A request cannot write files, and there is nothing to leak.
- **A green deploy does not prove there was no 42501.** The deploy gate stays green when:
  - the journal does not exist (the API could not create it): a warning. The watch goes red on it;
  - the refusal comes after the deploy has read the file: the watch sees it;
  - the refusal was met by the old container while the deploy ran: the watch sees it.
- **Neither sees** records after the first 1000 of one process start, or anything while the API logs
  in as the owner role: Postgres then refuses it nothing. Every pool the API opens is reported (the
  main one and the run worker's heartbeat pool); the extraction worker opens no database at all. A
  callback-style pool call would not be reported; the API has none, and the deploy's log scan warns
  on its text.
- A rollback to an image older than this change writes to a file inside its container. The deploy
  and the watch then see only what the journal held before.

## Honest state

- **Paging is a failed-run notification**, which goes to whoever last edited the cron line and is not
  verified to reach a phone.
- GitHub disables scheduled workflows after 60 days without repository activity. Nothing alerts on
  the watch itself going missing.
- The record does not name the database role.
- Nothing shortens the journal except the step above. One process start adds at most about 150 KB.

## Setting it up on the server

Do steps 1 to 4 **before** the first deploy that mounts the directory. If it is missing, Docker
creates it as root, the API cannot write, and the watch goes red.

1. The directory, writable by the container's `node` user (uid 1000), readable by the deploy user:

   ```bash
   sudo install -d -o 1000 -g 1000 -m 755 /opt/crm/privilege-journal
   ```

2. A new key pair, on a trusted machine, in a directory only you can read. Never commit it, and
   never paste the private half anywhere but step 4:

   ```bash
   ssh-keygen -t ed25519 -N '' -C crm-permission-watch -f ./crm-permission-watch
   ```

3. One line in the deploy user's `~/.ssh/authorized_keys`, with the content of
   `crm-permission-watch.pub` after the options. The options are one word up to the closing quote:

   ```text
   restrict,command="cat /opt/crm/privilege-journal/journal.jsonl && echo JOURNAL_READ" ssh-ed25519 AAAA... crm-permission-watch
   ```

   `restrict` switches off port, agent and X11 forwarding and the terminal. `command=` makes the
   server ignore whatever the client asks for. The deploy user is in the `docker` group, which is
   root on that host, so the restriction has to sit on the key.

4. The private half as the repository secret, then delete both local files:

   ```bash
   gh secret set PERMISSION_WATCH_SSH_KEY < ./crm-permission-watch
   rm ./crm-permission-watch ./crm-permission-watch.pub
   ```

   The variable `VPS_KNOWN_HOSTS` (the server's public host key lines) must exist as well; the watch
   refuses to run without it.

5. After the deploy, prove both directions, because a watch that cannot fail looks the same as a
   clean one:
   - **right key, must be green:** start the workflow by hand (`gh workflow run
api-permission-denied-watch.yml`). It prints "the privilege journal was read to its end".
   - **wrong key, must be red:** before step 4 deletes the files, run the driver locally with a
     key that is not in `authorized_keys`; it ends with exit code 2.
   - **the key can do nothing else:** `ssh -i ./crm-permission-watch <user>@<host> id` prints the
     journal and `JOURNAL_READ`, not a user id.

To replace the key, repeat 2 to 5 and delete the old line.

## Tests

`bash scripts/devops/tests/test-check-api-permission-denied.sh` runs the real driver over a stand-in
`ssh` and, where an `sshd` exists, over a real connection to a throwaway server whose
`authorized_keys` holds the line above.
