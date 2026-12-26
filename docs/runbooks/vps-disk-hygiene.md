# Prod VPS disk hygiene

**For:** the owner / DevOps, when the VPS (`ssh crm-vps`) runs out of space.
**Source:** 2026-10-04 incident — 696 Docker images took up ~60 GB, the disk reached 93%; a manual cleanup freed ~50.9 GB.
2026-12-25 incident — a week of deploys left 291 images and a full disk; Postgres could not write and was down for
about two hours. Removing the unused images older than 48 hours by hand left 31 GB free.

## Cause

Every deploy pulls fresh `api` and `nginx` images tagged by git SHA. Nobody removed the old ones, and
`docker image prune -f` only removes dangling (untagged) images — SHA-tagged images are not dangling.

## What is now automatic

- **Deploy** (`scripts/devops/deploy-stack-on-vps.sh`, before the images are pulled):
  `docker image prune -af --filter "until=48h"` — removes unused images older than 2 days. Active images
  and volumes are not touched. The `until` filter counts by image **creation** time.
- **Free space check:** with less than 5 GB free after that, the deploy also removes the unused images
  older than 1 hour. If that is not enough, or the free space cannot be read, it stops: nothing is
  pulled and the running stack is not changed. Look at the prune output in the deploy log first. If the
  prune worked, old images are not the cause: find it with **Diagnostics**, free space, re-run the deploy.
- After a `docker compose down` no container uses `postgres:16-alpine`, so the next deploy removes that
  image and downloads it from Docker Hub again.
- **Container logs:** `docker-compose.prod.yml` (postgres, api, nginx) and
  `services/signal-plus/docker-compose.yml` — `json-file`, `max-size: 10m`, `max-file: 5`
  (up to 50 MB per service). Applied when a container is recreated on deploy, without restarting the daemon.
  `postgres` got the limit on 2026-10-04, the rest earlier.

## Symptom

Disk > 85% (`df -h /`), a deploy stops on the free space check, or Postgres logs `No space left on device`.

## Diagnostics

```bash
df -h /
docker system df            # images / containers / volumes / build cache
docker images | wc -l       # hundreds of images = auto-cleanup is not working
du -xhd1 /var 2>/dev/null | sort -h | tail
du -xhd1 /var/lib/docker 2>/dev/null | sort -h | tail
```

## Manual cleanup

```bash
docker image prune -af --filter until=48h   # unused images older than 2 days
docker image prune -af --filter until=1h    # if that is not enough: all but the last hour
docker builder prune -af --filter until=48h # build cache, if it is large (usually empty on the VPS)
journalctl --vacuum-size=200M               # if the system journal has grown
```

Check the result: `df -h /` and `docker system df`.

## The other cause: signal-cli leftovers

signal-cli unpacks its native libraries into `SIGNAL_TMPDIR` (`/data/tmp` in the `signal_data` volume)
on every run and never removes them: a `libsignal<digits>` directory and `sqlite-*-libsqlitejdbc.so`
files with their `.lck`. No image prune touches a volume. Before each signal-cli call the service now
removes the ones older than one hour, directly inside that directory. So after a deploy or a restart the
first cleanup runs at the next signal-cli call, not at container start. A failure is a `leftover cleanup`
warning in its log and the roll call goes on.

```bash
docker compose -p signal-plus exec signal-plus du -sh /data/tmp   # grows from day to day = the cleanup does not work
```

## What NOT to touch

- **Volumes.** `postgres_data` is Postgres data, `signal_data` is the signal-cli binding.
  `redis_data` may remain on the host after Redis was removed (PR #1300); it holds nothing in use and the owner removes it by hand.
  Do not run `docker volume prune`, `docker system prune --volumes`,
  `docker compose down -v`.
- **Images of running containers** (crm-nginx, crm-api, crm-postgres, signal-plus) —
  Docker will not remove them anyway, but do not force `docker rmi -f`.
- **`/etc/docker/daemon.json`.** Any change requires restarting the daemon = downtime
  for the whole stack. Log limits are set in compose, not in the daemon — intentionally.
- `docker system prune -a` without `--filter` — would wipe everything unused, including rollback images.

## Rollback to an image older than 2 days

The image may have been removed by cleanup (after 1 hour already, if the disk was nearly full). That is not a blocker: a rollback is a `workflow_dispatch`
deploy with `image_tag`, and the image is downloaded again from GHCR (see `docs/runbooks/deployment.md` §9).
