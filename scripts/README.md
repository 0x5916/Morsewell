# Operational scripts

Release installations use the [versioned bundle CLI](../docs/bundles.md) in the selected release directory. It reuses the deployment scripts below and requires no Git or Make.

The root [Makefile](../Makefile) delegates to these Bash scripts; the scripts are
the source of truth, so `make` is optional. Run them on the Linux deployment host
with Docker Compose v2, Bash 4+, Git, GNU coreutils/findutils, `flock`, `gzip`,
`openssl`, and `curl` or `wget`. Python is not required.

[DEPLOYMENT.md](../DEPLOYMENT.md) owns installation, configuration, adoption and
recovery. [example.env](../example.env) owns configuration defaults.
[db/README.md](../db/README.md) owns PostgreSQL operation.

The manual image publisher has a separate [publishing and recovery runbook](../docs/image-publishing.md).

Every deployment command supports `--help`. Deploy, update, rollback, backup, restore and
migrate accept `--dry-run`; commands with prompts accept `--yes`. `recover.sh` is
read-only except for `--abort`.

## Commands

| Script / make target | Options | Behavior |
| --- | --- | --- |
| `check-env.sh` / `make check` | `--quiet`, `--env-file PATH` | Validate `.env`; no mutations. |
| `deploy.sh` / `make deploy` | `--timeout`, `--dry-run`, `--yes` | Build, start db, provision roles, migrate, start services, verify, record release. |
| `update.sh` / `make update` | `--ref`, `--timeout`, `--dry-run`, `--yes` | Checkout, build, pinned backup, migrate, replace services, verify, record release. |
| `rollback.sh` / `make rollback` | `--to`, `--timeout`, `--dry-run`, `--yes` | Application-only rollback when the live schema matches; never changes the database. |
| `backup.sh` / `make backup` | `--keep`, `--pinned`, `--print-path`, `--dry-run` | `pg_dump` archive plus manifest, retention and optional pinned copy. |
| `restore.sh` / `make restore` | `[FILE]`, `--file`, `--check`, `--unverified`, `--dry-run`, `--yes` | Restore into a separate database, verify, confirm, cut over, retain the previous database. `--unverified` authorizes a historical or cross-environment archive. |
| `recover.sh` / `make recover` | `--abort` | Inspect an interrupted operation and print manual steps. |
| `status.sh` / `make status` | none | Read-only health, schema, release and backup verdict. |
| `migrate.sh` | `status`, `up`, `adopt`, `roles`, `verify`; `--yes`, `--dry-run` | Explicit schema management through the labelled backend image. |

`make` passes `DRY_RUN=1`, `YES=1`, `KEEP=N`, `FILE=path`, `REF=revision`,
`TO=revision` and `TIMEOUT=seconds`.

## Internal layout

| Path | Owns |
| --- | --- |
| `lib/common.sh` | Paths, logging, flags, prerequisites, Compose, waits, git and migration helpers. |
| `lib/deployment.sh` | Enrollment manifest and running-target validation. |
| `lib/records.sh` | Operation lock and operation/release records. |
| `lib/backups.sh` | Backup listing, manifest fields and retention. |
| `tests/test-scripts.py` | Fast, Docker-free helper and validation checks. |
| `tests/integration.py` | Disposable real-Docker deployment scenarios. |
| `test-stack/` | Optional manual full-stack acceptance environment. |

## Configuration and safety

`MORSEWELL_EXPECT_ENV`, `ENV_FILE` and `BACKUP_DIR` must match the enrollment;
managed operations use exactly `docker-compose.yaml`, and `BACKUP_RETENTION` sets
the default retention. A root `docker-compose.override.yaml` is not supported.

Mutating operations take one `flock` on `<data_path>.lock`; nested backup and
migration commands inherit the parent's descriptor. A second operation fails with
"another operation is already running". A pending operation record makes deploy,
update, rollback, restore and standalone migrations refuse to start until
`scripts/recover.sh` is used; backup and status remain available.

The scripts check the enrolled checkout, environment, `.env`, backup directory,
`POSTGRES_DATA_PATH` and, when the database container exists, its
`/var/lib/postgresql` mount and `PGDATA`. They also refuse a remote Docker endpoint. A mismatch stops the command with the
actual value. Replacing the database image, `PGDATA`, startup command or storage
mount in Compose is outside the managed workflow. Docker and PostgreSQL report
build, port, startup and disk errors directly; the scripts do not preflight those
resources or retry failed operations.

Source update and rollback require a clean tracked tree. Restore requires a valid backup manifest, checksum and matching environment/project/database; `--unverified` is required for a historical or cross-environment archive. It asks you to type the staging database name unless `--yes`, never drops the live database, and keeps the previous database. Failed operations leave the operation record and exit nonzero; `migrate.sh up`
stops application writers before schema changes and leaves them stopped after a
failure or standalone success, until a compatible release is started. They do not restore data or rename
databases back automatically.
`backup.sh --print-path` writes only the archive path to stdout.

## Scheduled runs

```cron
15 3 * * * MORSEWELL_EXPECT_ENV=production /opt/morsewell/scripts/backup.sh >> /var/log/morsewell-backup.log 2>&1
*/5 * * * * MORSEWELL_EXPECT_ENV=production /opt/morsewell/scripts/status.sh >> /var/log/morsewell-status.log 2>&1
```

## Checks

Run `bash -n` over the scripts, `python3 scripts/tests/test-scripts.py`, and the
disposable `python3 scripts/tests/integration.py --verbose` on a dedicated Linux
Docker host. The two bundle scenarios require Docker's containerd image store to
address locally built fixtures by digest without a registry. Use
`--only '^bundle_'` to select them. Never point the integration suite at a live deployment.
