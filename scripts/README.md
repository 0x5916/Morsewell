# Operational scripts

The root [Makefile](../Makefile) delegates to these Bash scripts; the scripts are the source of truth, so `make` is never required. Run them on the Linux deployment host with Docker Compose v2, Bash 4+, Git, GNU coreutils and findutils, `flock`, `gzip`, `openssl`, and `curl` or `wget`. Python is not required. [DEPLOYMENT.md](../DEPLOYMENT.md) owns installation, configuration, adoption, exposure and recovery; [example.env](../example.env) owns configuration defaults; [db/README.md](../db/README.md) owns PostgreSQL tuning.

Every script supports `--help`. Mutating commands accept `--dry-run` (print the commands instead of running them) and, where they prompt, `--yes` (assume yes); `recover.sh` accepts `--abort` or `--forward`, and the read-only `check-env.sh`, `tune.sh` and `status.sh` take neither flag.

## Internal layout

| Path | Owns |
| --- | --- |
| `lib/common.sh` | Generic shell layer: paths, logging, flags, prerequisites, Compose access, published-port and free-space checks, `.env` parsing, service waits, git helpers. Sources the three domain modules below. |
| `lib/deployment.sh` | Enrollment manifest, effective-Compose rendering and fail-closed target validation. |
| `lib/records.sh` | The single deployment lock (with inherited-fd integrity checks) and durable operation/release records. |
| `lib/backups.sh` | Backup staging, manifest fields, listing and retention helpers. |
| `deploy.sh`, `update.sh`, `rollback.sh`, `backup.sh`, `restore.sh`, `recover.sh`, `status.sh`, `migrate.sh`, `check-env.sh`, `tune.sh` | Operator commands; each owns one lifecycle stage and sources `lib/common.sh`. |
| `tests/integration.py`, `tests/integration_support.py` | Disposable Docker/PostgreSQL scenario runner and its reusable harness. |
| `tests/test-scripts.py` | Docker-free checks for syntax, `--help` contracts and validation helpers. |
| `test-stack/` | Optional manual full-stack acceptance environment: the root Compose stack plus a small override (not a deployment). |

## Command reference

| Script / make target        | Options                                                                                          | Behavior                                                                                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `check-env.sh` / `make check` | `--quiet`, `--env-file PATH`                                                                   | Validate `.env` and report every problem in one pass; no mutations. Exit 1 on problems, 0 with warnings.                            |
| `tune.sh` / `make tune`     | `--env-file PATH`                                                                                | Read-only PostgreSQL tuning and shared-memory preview; no Docker or database access.                                                 |
| `deploy.sh` / `make deploy` | `--timeout SECONDS`, `--dry-run`, `--yes`                                                        | First installation: validate, build, start db, provision roles, migrate, start services, verify, record release.                      |
| `update.sh` / `make update` | `--ref REF`, `--timeout SECONDS`, `--dry-run`, `--yes`                                          | Clean-tree target resolution, build, pinned backup, migrate, replace services, verify, advance branch and record release.           |
| `rollback.sh` / `make rollback` | `--to REVISION`, `--timeout SECONDS`, `--dry-run`, `--yes`                                   | Application-only rollback when the live schema matches the target; never changes the database; leaves the checkout detached.         |
| `backup.sh` / `make backup` | `--keep N`, `--pinned`, `--print-path`, `--encrypt-to RECIPIENT`, `--dry-run`                    | Verified `pg_dump` archive plus provenance manifest; rotating retention, optional `age` copy. No prompts and no `--yes`.                    |
| `restore.sh` / `make restore` | `[FILE]`, `--file PATH`, `--legacy`, `--check`, `--dry-run`, `--yes`                             | Restore into a separate database, verify, confirm, cut over, keep the previous database; `--check` only rehearses and removes the staging database. |
| `recover.sh` / `make recover` | `--abort`, `--forward`                                                                                     | Reconcile an interrupted operation; `--abort` marks a safe record aborted, `--forward` completes an update whose migrations advanced.                                    |
| `status.sh` / `make status` | `--skip-disk`                                                                                    | Read-only health, schema, release, backup and (optionally) disk verdict. Exit 0 only when everything passes.                         |
| `migrate.sh`                | `status`, `up`, `adopt`, `roles`, `verify`; `--yes`, `--dry-run`                                 | Explicit schema management through the labelled backend image. `adopt` requires `--yes`; `status`/`verify` are read-only; `up`/`adopt --dry-run` plan only. |

`make` passes variables through: `DRY_RUN=1`, `YES=1`, `KEEP=N`, `FILE=path`, `REF=revision`, `TO=revision`, `TIMEOUT=seconds`. `make status` has no `--skip-disk`; call `scripts/status.sh --skip-disk` for the compact form. `make recover` has no `--abort`/`--forward`; call `scripts/recover.sh --abort` or `--forward`. Service waits default to 240 seconds; backup retention defaults to 14 archives.

## Common invocations

```bash
MORSEWELL_EXPECT_ENV=production make check
MORSEWELL_EXPECT_ENV=production scripts/restore.sh --check   # rehearse a restore without a cutover
MORSEWELL_EXPECT_ENV=production make deploy
MORSEWELL_EXPECT_ENV=production make update REF=main DRY_RUN=1
MORSEWELL_EXPECT_ENV=production scripts/backup.sh --keep 30 --encrypt-to <age-recipient>
MORSEWELL_EXPECT_ENV=production scripts/restore.sh --file backups/morsewell_<stamp>.sql.gz
MORSEWELL_EXPECT_ENV=production scripts/migrate.sh status
MORSEWELL_EXPECT_ENV=production make recover
```

## Environment overrides

| Variable                                    | Meaning                                                                                                                              |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `MORSEWELL_EXPECT_ENV`                      | Required by every managed command (`test`, `production` or `private`); must equal the enrollment's `environment`.                   |
| `ENV_FILE`                                  | Configuration path; must resolve to the enrolled `env_file`.                                                                         |
| `BACKUP_DIR`                                | Backup lookup/output directory; must match the enrolled `backup_dir`.                                                                |
| `MORSEWELL_COMPOSE_FILES`                   | Colon-separated Compose files replacing the default base plus `docker-compose.override.yaml`; must include the base file.             |
| `BACKUP_RETENTION`                          | Default rotating retention for `backup.sh`, overridden by `--keep N`; pinned pre-update/pre-cutover backups are never pruned.       |
| `DRY_RUN=1`, `ASSUME_YES=1`                 | Environment equivalents of `--dry-run`/`--yes` for scripts that support them.                                                       |
| `MIN_FREE_MB`, `MIN_FREE_INODES`            | Free-space and inode gates for deploy/update/restore (defaults 1024 MiB and 1000 inodes).                                           |

These are process environment variables; never pass deployment secrets on the command line. The scripts use whichever Docker daemon the host's `docker` command targets, so run them from the same host and mount namespace as scheduled jobs.

## Safety and exit behavior

Mutating operations take one `flock` on `<POSTGRES_DATA_PATH>.lock`, next to the enrolled data directory rather than inside a checkout, so even a second checkout enrolled for the same deployment is refused while an operation runs. A second deploy, update, rollback, backup, restore, recovery or `migrate up|adopt|roles` fails with "another operation is already running"; the nested backup and migration inside update/restore inherit only a lock genuinely held on the enrolled path, and `migrate status|verify` and `status.sh` are lock-free reads.

A recorded operation in a non-terminal phase makes deploy, update, rollback, restore and standalone `migrate up|adopt` refuse to start until `scripts/recover.sh` runs; `backup.sh` and `status.sh` are allowed. `--dry-run` validates the target and prints mutations, but can still fail on prerequisites, and no state, backup or release record is written. `status.sh` needs the enrollment file and `MORSEWELL_EXPECT_ENV`; an unenrolled checkout exits 1. Operations render the effective Compose configuration and refuse a redirected or nested database bind, a changed database image/`PGDATA`/entrypoint/command/startup arguments, mismatched project/database/roles, process-level Compose overrides, remote Docker endpoints and a backend image without the explicit migration CLI.

Deploy, update, rollback, restore and recovery report failures on stderr and exit nonzero, leaving the operation record for diagnosis. Update and rollback refuse a dirty tracked tree; update also refuses a target revision that changes operational tooling (`scripts/`, `db/roles.sql`, `db/tune.sh`, `db/pgtune.sh`, `db/README.md`, `Makefile`, `docker-compose.yaml`, `example.env`). Restore validates database identity and deployment provenance, asks you to type the staging database name unless `--yes`, and refuses a pre-provenance archive unless `--legacy` plus an explicit `LEGACY` confirmation; it never drops or overwrites the live database. `backup.sh --print-path` writes only the archive path to stdout and logs to stderr. `migrate.sh up|adopt --dry-run` report the planned action without applying migrations.

## Scheduled runs

Configure the deployment host's cron `PATH` with Bash, Docker, gzip and curl/wget, and set `MORSEWELL_EXPECT_ENV` in every job. For a checkout at `/opt/morsewell`:

```cron
15 3 * * * MORSEWELL_EXPECT_ENV=production /opt/morsewell/scripts/backup.sh >> /var/log/morsewell-backup.log 2>&1
*/5 * * * * MORSEWELL_EXPECT_ENV=production /opt/morsewell/scripts/status.sh --skip-disk >> /var/log/morsewell-status.log 2>&1
```

Status provides the exit code and log for your monitoring; a backup log records each published archive and retention result. Keep backup storage off the host and rotate cron logs separately.

## Troubleshooting

- A failed deploy/update leaves the stack and database untouched before service replacement; after replacement, run `scripts/recover.sh` before anything else.
- `status.sh` exits 1 on unhealthy containers, unmatched schema or release, or a pending operation; read its sections in order (Deployment, Environment, Containers, Endpoints, Schema, Release, Backups).
- A port-conflict or invalid Compose error happens before any service is replaced; compare the effective configuration with `docker compose config`.
- An update refusing a revision that changes operational tooling is expected: perform that change as a reviewed manual checkout, then update again.
- A restore refused before cutover reports the reason (missing manifest unless `--legacy`, checksum mismatch, incompatible schema, no space); the live database remains untouched.

## Checks

CI runs `bash -n` over `scripts/*.sh` and `scripts/lib/*.sh`, then `python3 scripts/tests/test-scripts.py` (pure helper and validation checks) in the **Deployment script unit checks** job, and the disposable Docker/Linux suite `python3 scripts/tests/integration.py --verbose` (scenarios in `integration.py`, reusable harness in `integration_support.py`) in the **Disposable deployment integration** job. Run the latter on a dedicated Linux Docker host, never against a live deployment. Backup archives are PostgreSQL 18 plain-SQL dumps; restore them with the same pinned image (its `psql` understands the dump trailer), not an older client. [db/README.md](../db/README.md) owns PostgreSQL tuning; the pgAdmin image has [its own runtime check](tests/test-brotli-runtime.py).
