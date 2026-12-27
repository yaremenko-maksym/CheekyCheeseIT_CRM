# API permission-denied watch — runbook

Measure 2 of the least-privilege ADR (`docs/architecture/2026-10-17-db-least-privilege-roles.md`,
"What step 4 does not reach"). Workflow: `.github/workflows/api-permission-denied-watch.yml`.

## What it is

- When Postgres refuses the API a query (SQLSTATE 42501), the API's one chokepoint
  (`privilege-denied-reporter`) writes a log line and appends one record to its **privilege
  journal**: `{"ts":"...","line":"db_privilege_denied sqlstate=42501 table=<T> ctx=<C>"}`. `table`
  holds only `[A-Za-z0-9_$.?-]`, `ctx` is `pool` or `client`. Production only; a failed write never
  affects the request.
- The API also appends a **mark**, `{"ts":"...","line":"writer alive"}`, when it starts and every 15
  minutes. An empty journal cannot say whether nothing was refused or nothing was written; a fresh
  mark can, because it goes through the same append as a refusal.
- The same refusal is written once per 15 minutes, so `count=` in a red run is the number of quarter
  hours it was seen in, not the number of queries. A record the disk did not take is cut off again,
  kept in memory and written whole with the next one, at the latest after 15 minutes; a restart of the
  API loses it.
- The file is `/opt/crm/privilege-journal/journal.jsonl` on the server, mounted into the api
  container as `/var/lib/crm-privilege-journal/journal.jsonl`. A deploy does not empty it.
- **The watch** (`scan-api-permission-denied.sh`) opens one `ssh` session with a key of its own.
  That key can do one thing: print the journal. `check-api-permission-denied.sh` judges the output.
- **The deploy** (`deploy-stack-on-vps.sh`) reads the same file and fails on a refusal written since
  the new api container started. It says "passed" only when it saw a mark of the running container;
  otherwise it warns that it **did not look**. A line that is not a record of the API gives a warning of
  its own, not a failed deploy.
- Watch exit codes: `0` clean, `1` a refusal in the last 36 hours, `2` blind (the journal
  was not read to its end, or its last mark is older than 45 minutes). Both `1` and `2` turn the run red.
- GitHub starts the schedule a few times a day, not every 30 minutes. That is why the window is 36
  hours.

## When the watch is red

- `HIT table=<T> ctx=<C> count=<N>`: the API's role lacks a grant on `<T>`, or a query touches a
  table the role must not have. `unknown` means Postgres named no table; find it in the API log by
  the time printed. Fix the privilege manifest or the query, deploy, then empty the journal (below).
  Without that the run stays red until the last record is 36 hours old.
- `wrote no mark into its journal`: the API is down, it cannot write the file, or an image from
  before this change runs. Look at the API first. If it runs, its log says `privilege journal not
writable: <code>`: `ENOSPC` is a full disk, `EACCES` a wrong owner (step 1 below), `ENOENT` a missing
  directory. After the repair the API writes again by itself within 15 minutes; do not restart it
  before that, the refusals it still holds in memory would be lost.
- `journal line(s) are not the record the API writes`, or the deploy's `line(s) in the privilege
journal are not records the API writes`: a record that was cut off and that the API could not clean
  up (a disk error, a killed process). It stays red until the line is gone. On the server, look at the
  damaged lines, note any refusal in them, then empty the journal (below):

  ```bash
  grep -nvE '^\{"ts":"[^"]+Z","line":"(writer alive|db_privilege_denied sqlstate=42501 [^"]+)"\}$' /opt/crm/privilege-journal/journal.jsonl
  # -> the damaged lines with their numbers; nothing when there are none
  ```

- `not pinned with command=`: the key can run commands on the server. Correct its line in
  `authorized_keys` (below) at once.
- Any other blind run: the `ssh` error above the message says why.

To empty the journal, on the server:

```bash
cd /opt/crm
docker compose -f docker-compose.prod.yml -f docker-compose.ghcr.yml --env-file .env.production \
  exec -T api sh -c ': > /var/lib/crm-privilege-journal/journal.jsonl'
```

The watch is blind until the next mark, at most 15 minutes later.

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
  - the running API wrote no mark (it could not create the file, or the disk was full at its start): a
    warning that the gate did not look. The watch goes red on it. A file that exists and that the API
    may not write fails the deploy;
  - the refusal comes after the deploy has read the file: the watch sees it;
  - the refusal was met by the old container while the deploy ran: the watch sees it.
- **Neither sees** anything while the API logs in as the owner role: Postgres then refuses it nothing.
  Every pool the API opens is reported (the
  main one and the run worker's heartbeat pool); the extraction worker opens no database at all. A
  callback-style pool call would not be reported; the API has none, and the deploy's log scan warns
  on its text.
- An image older than this change writes no mark. After a rollback to one the deploy says that it did
  not look, and the watch is blind and red after 45 minutes.

## Honest state

- **Paging is a failed-run notification**, which goes to whoever last edited the cron line and is not
  verified to reach a phone.
- GitHub disables scheduled workflows after 60 days without repository activity. Nothing alerts on
  the watch itself going missing.
- The record does not name the database role.
- Nothing shortens the journal except the step above. The marks add about 2 MB a year, one refused
  table at most about 5 MB.

## Setting it up on the server

Do steps 1 to 6 **before** the first deploy that mounts the directory, step 7 after it. If the
directory is missing, Docker creates it as root, the API cannot write, the deploy warns that it did
not look, and the watch is red. Each block is to be pasted as it stands; the lines after `# ->` are
what it must print.

1. **On the server.** The directory belongs to root and the file to the container's `node` user (uid
   1000), so the API can write the file and cannot put a link in its place. The second command
   empties an existing journal: skip this step when you only replace the key.

   ```bash
   sudo install -d -o root -g root -m 755 /opt/crm/privilege-journal
   sudo install -o 1000 -g 1000 -m 644 /dev/null /opt/crm/privilege-journal/journal.jsonl
   stat -c '%A %u %g %s %n' /opt/crm/privilege-journal /opt/crm/privilege-journal/journal.jsonl
   # -> drwxr-xr-x 0 0 4096 /opt/crm/privilege-journal
   # -> -rw-r--r-- 1000 1000 0 /opt/crm/privilege-journal/journal.jsonl
   ```

2. **On a trusted machine**, in a clean checkout of this repository, in one shell for steps 2, 4,
   5 and 6. Before the merge `main` holds an older driver, which wants another key and also ends with
   `exit 2`: check out the branch.

   ```bash
   git fetch origin fix/s9c-watch-journal-key && git checkout --detach FETCH_HEAD   # after the merge: origin main
   grep -c PERMISSION_WATCH_SSH_KEY scripts/devops/scan-api-permission-denied.sh
   # -> a number above 0 (0 is the older driver: stop)
   ```

   A new key pair in a directory only you can read. Never commit it, and never paste the private half
   anywhere but step 5. The date in the name tells an old key from a new one.

   ```bash
   K="$(mktemp -d)"; NAME="crm-permission-watch-$(date +%F)"
   ssh-keygen -q -t ed25519 -N '' -C "$NAME" -f "$K/watch"
   ssh-keygen -q -t ed25519 -N '' -C not-installed -f "$K/not-installed"
   cat "$K/watch.pub"
   # -> ssh-ed25519 AAAA... crm-permission-watch-<today>
   ```

3. **On the server, as the deploy user.** One new line in `~/.ssh/authorized_keys`. Put the line that
   step 2 printed in the place of `ssh-ed25519 AAAA... crm-permission-watch-<today>` and change nothing before it:

   ```bash
   LINE='restrict,command="cat /opt/crm/privilege-journal/journal.jsonl && echo JOURNAL_READ" ssh-ed25519 AAAA... crm-permission-watch-<today>'
   ```

   ```bash
   cd ~/.ssh
   cp -p authorized_keys "authorized_keys.before-$(date +%F)"
   ssh-keygen -lf authorized_keys | wc -l
   # -> the number of keys now
   [ -z "$(tail -c 1 authorized_keys)" ] || echo >> authorized_keys
   printf '%s\n' "$LINE" >> authorized_keys
   chmod 600 authorized_keys
   ssh-keygen -lf authorized_keys | wc -l
   # -> one more than before
   ssh-keygen -lf authorized_keys | tail -n 1
   # -> 256 SHA256:... crm-permission-watch-<today> (ED25519)
   ```

   The fourth command adds the newline an edited file may lack; without it the new line would join the
   last key's comment and not be installed. Keep this session open and check in a second one that you
   can still log in. If not: `cp -p authorized_keys.before-<today> authorized_keys`.

   `restrict` switches off port, agent and X11 forwarding and the terminal. `command=` makes the
   server ignore whatever the client asks for. The deploy user is in the `docker` group, which is
   root on that host, so the restriction has to sit on the key.

4. **On the trusted machine, same shell.** Four checks with the key files still there. Fill in the
   first line; the host must be written as it stands in `VPS_KNOWN_HOSTS`.

   ```bash
   export VPS_HOST=<host> VPS_USER=<deploy user>
   ```

   ```bash
   export VPS_KNOWN_HOSTS="$(gh variable get VPS_KNOWN_HOSTS -R yaremenko-maksym/CheekyCheeseIT_CRM)"
   printf '%s\n' "$VPS_KNOWN_HOSTS" > "$K/known_hosts"

   # a) the right key reads the journal
   PERMISSION_WATCH_SSH_KEY="$(cat "$K/watch")" scripts/devops/scan-api-permission-denied.sh; echo "exit $?"
   # b) a key the server does not know
   PERMISSION_WATCH_SSH_KEY="$(cat "$K/not-installed")" scripts/devops/scan-api-permission-denied.sh; echo "exit $?"
   # c) the right key asks for another command
   ssh -n -i "$K/watch" -o IdentitiesOnly=yes -o UserKnownHostsFile="$K/known_hosts" "$VPS_USER@$VPS_HOST" id
   # d) the right key asks for a forwarded port
   ssh -i "$K/watch" -o IdentitiesOnly=yes -o UserKnownHostsFile="$K/known_hosts" -W 127.0.0.1:22 "$VPS_USER@$VPS_HOST" < /dev/null
   ```

   | Check                      | Must print                                                                                                                       | Anything else means                                                           |
   | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
   | a, before the first deploy | `the API wrote no mark into its journal ... (the last one: none)`, `exit 2`                                                      | the line of step 3 or the file of step 1 is wrong                             |
   | a, on a running system     | `OK: the privilege journal was read to its end`, `exit 0` (or `HIT ...`, `exit 1`: the key works and there is a refusal to read) | the line of step 3 is wrong, or the API writes no marks: the message says why |
   | b                          | `Permission denied (publickey`, `exit 2`                                                                                         | the watch would accept any key: stop                                          |
   | c                          | `JOURNAL_READ` as the last line and no user id                                                                                   | `command=` is missing: the key can run commands                               |
   | d                          | `administratively prohibited`                                                                                                    | an `SSH-2.0-...` banner: `restrict` is missing                                |

5. **Same shell.** The private half becomes the repository secret:

   ```bash
   gh secret set PERMISSION_WATCH_SSH_KEY -R yaremenko-maksym/CheekyCheeseIT_CRM < "$K/watch"
   gh secret list -R yaremenko-maksym/CheekyCheeseIT_CRM | grep PERMISSION_WATCH
   # -> PERMISSION_WATCH_SSH_KEY  <the time now, in UTC, as 2026-06-24T06:11:08Z>
   ```

6. **Same shell.** Delete the local files, then merge and deploy:

   ```bash
   rm "$K/watch" "$K/watch.pub" "$K/not-installed" "$K/not-installed.pub" "$K/known_hosts"
   rmdir "$K" && echo deleted
   # -> deleted
   ```

7. After the deploy. Its log says `gate passed: the running API writes its privilege journal`. Then
   start the watch by hand and read its text:

   ```bash
   R=yaremenko-maksym/CheekyCheeseIT_CRM
   gh workflow run api-permission-denied-watch.yml -R "$R"; sleep 15
   gh run list --workflow api-permission-denied-watch.yml --event workflow_dispatch -R "$R" --limit 1
   # -> a run started just now; its number is the id below
   ```

   ```bash
   ID='<id>'
   ```

   ```bash
   gh run watch "$ID" -R "$R" --exit-status; echo "exit $?"
   # -> exit 0
   gh run view "$ID" -R "$R" --log | grep -o 'OK: the privilege journal.*'
   # -> OK: the privilege journal was read to its end and the API writes to it: no 42501 in the last 36 hours, ...
   ```

**To replace the key:** steps 2 to 4 with the new key, then delete the old line, then steps 5 to 7.
In that order, because the old private half exists only in the secret by then, so the watch itself
proves that the old key is refused. A key change needs no merge and no deploy: of step 6 do only the
deletion, and step 7 can follow at once.

On the server, as the deploy user. Fill in the date of the old key:

```bash
OLD='crm-permission-watch-<old date>'
```

```bash
( cd ~/.ssh && [ "$(grep -c " ${OLD:?}\$" authorized_keys)" = 1 ] &&
  sed -i.before-delete "/ $OLD\$/d" authorized_keys && echo deleted ) || echo 'NOT deleted: not exactly one such key'
# -> deleted
```

If both keys are of the same day, it deletes nothing. The new key is the one whose `SHA256:` value the
last line of step 3 printed; find the other with `ssh-keygen -lf ~/.ssh/authorized_keys` and delete
its line by hand.

On the trusted machine, with the old key still in the secret:

```bash
R=yaremenko-maksym/CheekyCheeseIT_CRM
gh workflow run api-permission-denied-watch.yml -R "$R"; sleep 15
gh run list --workflow api-permission-denied-watch.yml --event workflow_dispatch -R "$R" --limit 1
# -> a run started just now; its number is the id below
```

```bash
ID='<id>'
```

```bash
gh run watch "$ID" -R "$R" --exit-status > /dev/null; echo "exit $?"
# -> exit 1
gh run view "$ID" -R "$R" --log | grep -o 'Permission denied (publickey' | head -n 1
# -> Permission denied (publickey
```

Only that text proves that the key is refused. Any other red text proves nothing about the key: a
missing journal file, a refused connection and a changed host key are red as well.

**To undo it all, after the merge:**

1. On the server, as the deploy user: delete the key's line with the two blocks above.
2. On the trusted machine: run the watch as above. Its log must hold `Permission denied (publickey`;
   any other red text proves nothing about the key. Then

   ```bash
   gh secret delete PERMISSION_WATCH_SSH_KEY -R yaremenko-maksym/CheekyCheeseIT_CRM
   gh workflow disable api-permission-denied-watch.yml -R yaremenko-maksym/CheekyCheeseIT_CRM   # or it is red from now on
   ```

3. After a revert is merged, the older watch is on `main` again. Switch it on:

   ```bash
   gh workflow enable api-permission-denied-watch.yml -R yaremenko-maksym/CheekyCheeseIT_CRM
   ```

**To undo it before the merge:** the server part and `gh secret delete` only. Do **not** disable the
workflow: the watch on `main` is the older one, it uses another key and still works. If the key files
of step 2 are still there, check (a) of step 4 must now print `Permission denied (publickey`; its
`exit 2` alone proves nothing, before the first deploy a working key ends with it too.

The directory stays while an image that mounts it runs; after a revert is deployed, on the server:

```bash
sudo rm /opt/crm/privilege-journal/journal.jsonl && sudo rmdir /opt/crm/privilege-journal && echo gone
# -> gone
```

## Tests

`bash scripts/devops/tests/test-check-api-permission-denied.sh` runs the real driver over a stand-in
`ssh` and, where an `sshd` exists, over a real connection to a throwaway server whose
`authorized_keys` holds the line above.
