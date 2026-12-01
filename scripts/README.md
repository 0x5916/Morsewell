# Operational scripts

The root [Makefile](../Makefile) delegates deployment tasks to these Bash scripts. Run them on the Linux deployment host with Bash 4 or newer, Docker Compose v2 or newer, Python 3.9 or newer, Git, gzip, GNU utilities, and curl or wget. The pgAdmin renderer uses Python already included in its image. OpenSSL supports initial JWT generation. The scripts resolve repository paths from their own location and always operate on the root stack.

[DEPLOYMENT.md](../DEPLOYMENT.md) owns installation, public access, credentials, and recovery. [example.env](../example.env) owns Compose configuration defaults; [db/README.md](../db/README.md) owns database tuning. The separate [local test stack](test-stack/README.md) is a loopback-only, disposable environment for full-stack manual acceptance; it is not a deployment script and never uses the production Compose project.

## Script reference

Every operational Bash script accepts `--help`. Options below supplement that help. Use `--dry-run` to inspect mutations before a deployment operation; read-only scripts reject it.

| Script and Make target        | Options                                                                                                                         | Behavior                                                                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `check-env.sh` / `make check` | `--quiet`, `--env-file PATH`                                                                                                    | Validates required values, formats, and optional tuning values; reports all errors; no mutations                                    |
| `tune.sh` / `make tune`       | `--env-file PATH`                                                                                                               | Previews database tuning and shared-memory capacity; no Docker or database changes                                                  |
| `deploy.sh` / `make deploy`   | `--timeout SECONDS`, `--dry-run`, `--yes`                                                                                       | Requires enrollment, refuses existing databases and containers, validates config/ports, builds/starts, verifies health                                                       |
| `update.sh` / `make update`   | `--ref REF`, `--timeout SECONDS`, `--keep N`, `--dry-run`, `--yes`                            | Journals the update, retains recovery resources, builds before replacing services, and verifies the observed release |
| `backup.sh` / `make backup`   | `--keep N`, `--dir PATH`, `--no-globals`, `--print-path`, `--dry-run`                                                           | Writes verified gzip plain-SQL dump and optional globals dump; rotates retained dumps; never prompts                                |
| `restore.sh` / `make restore` | Positional file or `--file PATH`, `--globals PATH`, `--no-globals`, `--append`, `--no-backup`, `--keep N`, `--dry-run`, `--yes` | Defaults to newest dump and replaces live database; accepts `.sql` and `.sql.gz`                                                    |
| `status.sh` / `make status`   | `--skip-disk`                                                                                                                   | Reads environment, containers, endpoints, database readiness, release record, images, backups, and disk                             |

Timeout defaults to 240 seconds per service; retention defaults to 14 dumps. `--keep 0` disables pruning. Restore, status, and retention recognize both `morsewell_*.sql.gz` and historical `opencw_*.sql.gz` dumps. Positive retention removes data dumps together with their companion globals; pinned recovery dumps can temporarily exceed the limit. Numeric options accept leading zeros as decimal and reject overflow. `backup.sh` rejects `--yes`; `check-env.sh` and `status.sh` reject both `--yes` and `--dry-run`. Managed updates require a pre-update backup. The former automatic image rollback cannot run after replacement has been attempted because database compatibility is unknown.

```bash
make check
make tune
scripts/tune.sh --env-file /opt/morsewell/.env
MORSEWELL_EXPECT_ENV=test make update DRY_RUN=1
MORSEWELL_EXPECT_ENV=test scripts/update.sh --ref RELEASE
MORSEWELL_EXPECT_ENV=test scripts/recover.sh
MORSEWELL_EXPECT_ENV=test scripts/backup.sh --keep 30
MORSEWELL_EXPECT_ENV=test scripts/restore.sh --file backups/morsewell_TIMESTAMP.sql.gz
MORSEWELL_EXPECT_ENV=test scripts/status.sh --skip-disk
```

The shared [pgAdmin renderer](render-pgadmin.py) runs inside `pgadmin-config` in both stacks. It uses the image's Python runtime to publish JSON and a private per-login passfile.

## Safety and exit behavior

The environment parser reads values without sourcing shell code. Dry-run prints mutating commands; read-only validation and prerequisites can still fail. `tune.sh` needs only tuning inputs; credentials and Docker are not required. It rejects `--dry-run`/`--yes` because it never mutates state. Deploy/update refuse success if database/backend/frontend/pgAdmin container checks or backend, frontend or pgAdmin HTTP probes fail.

`status.sh` and `make status` report health and environment checks, the observed release, journal stage and operational readiness. Supply `MORSEWELL_EXPECT_ENV` for the enrolled environment. Exit 0 requires passing health and environment checks, a verified observed release and a terminal journal. A pending journal exits 1 even if the previous or target release matches the running services. If it remains pending after an operation exits, follow [interrupted operations](../DEPLOYMENT.md#interrupted-operations). Missing or unverifiable release state exits 1, including on a healthy legacy stack after code-only adoption and on an uninitialized deployment. Use the container and endpoint sections for health diagnostics on those stacks. Status treats a missing or unhealthy pgAdmin container as a failure. pgAdmin HTTP, Cloudflared and backup recency remain warnings.

`recover.sh` validates enrollment and takes the operation locks. An absent current journal is a successful no-op. An unreadable, invalid or unsafe journal is refused.

Update refuses a dirty tracked working tree and resolves one compatible commit. Changes to tracked operational inputs under `scripts/`, `db/`, `Makefile`, the root Git attributes or the conventional Compose override require separate code-only adoption. Test and guide paths are excluded. Branch updates require a fast-forward and advance the ref after health verification. An explicit tag or commit leaves HEAD detached after success. A dry run checks the currently enrolled stack and reports the locally resolved target without switching or recording a release. See [interrupted operations](../DEPLOYMENT.md#interrupted-operations) for the journal, observed release, and recovery restrictions.

Restore normally requires typing the target database name; `--yes` or `ASSUME_YES=1` bypasses prompts. It stages and decompresses both inputs before confirmation, confirms the running container's database name, and takes a pinned recovery backup before database recreation. Pruning runs after successful verification. On failure the pin protects recovery from scheduled retention; remove the reported `.restore-pin` marker only after recovery. The data load into the recreated database uses `ON_ERROR_STOP` and one transaction, but the old database has already been dropped. `--append` writes into the live schema without one transaction and can leave partial changes on failure. Globals run before database recreation with `ON_ERROR_STOP`; only duplicate `CREATE ROLE` errors are ignored. Other globals errors stop the restore before the database is dropped. Restart the backend after restoring. Use a separate scratch database to rehearse recovery.

Deploy, update, backup and restore use the same [identity and lock helper](lib/deployment.py). A single deployment operator and shared Linux host mount namespace must use the same physical `/run/morsewell-locks` directory. Provision it as operator-owned mode `0700` under the trusted `/run` parent. Each resource directory is a kernel lock anchor keyed by daemon/project, database storage or backup directory. Nested backups inherit the locks, and recovery takes the same locks. Contention reports the operation and PID when available. Keep the directory, resource directories and owner files in place while any operation can run. Owner-file replacement cannot split a held directory lock. A privileged actor can still replace the directory anchor or mount namespace. Direct Docker and legacy commands remain outside this admission control.

Run `MORSEWELL_EXPECT_ENV=test scripts/check-deployment.sh` for read-only enrollment validation. It performs the same identity checks against an existing stack and inspects the lock directory without acquiring or creating locks. It requires Linux and Python 3.9+. See the [adoption runbook](../DEPLOYMENT.md#code-only-adoption-from-the-pve-104-test-checkout) for mismatch handling and backup coverage.

Backups use credentials inside the database container, stage privately, validate nonempty SQL and gzip, and atomically publish complete files. Failed staging files are cleaned after catchable exits. `--print-path` puts only the new dump path on stdout and logs on stderr. Dumps made in pgAdmin custom format are outside this script format and require `pg_restore`.

## Files and environment overrides

| Path or variable                     | Meaning                                                                                      |
| ------------------------------------ | -------------------------------------------------------------------------------------------- |
| `backups/morsewell_TIMESTAMP.sql.gz` | Data dump; collision suffixes preserve runs in the same second                               |
| `backups/globals/`                   | Companion globals dumps                                                                      |
| `.deploy-state`                      | Private JSON observed-release record with revision, enrollment fingerprint, effective Compose fingerprint, service image IDs and Compose hashes, operation ID and verification time                                    |
| `BACKUP_DIR`                         | Backup lookup/output directory; default root `backups/`                                      |
| `BACKUP_RETENTION`                   | Retention default for backup and pre-update/pre-restore dumps                                |
| `STATE_FILE`                         | Release-record path. Managed commands require the checkout's `.deploy-state`.                                                                 |
| `ENV_FILE`                           | Override parsing/validation/bootstrap and Compose environment file; default root `.env`      |
| `MORSEWELL_COMPOSE_FILES`            | Colon-separated Compose base + override files; relative paths resolve from the checkout root |
| `docker-compose.override.yaml`       | Conventional deployment override loaded automatically beside the base file                   |
| `API_PORT`, `FRONTEND_PORT`          | Explicit host probe overrides; otherwise derived from effective Compose published ports      |
| `PGADMIN_PORT`                       | pgAdmin probe fallback; the effective Compose published port wins when present               |
| `DRY_RUN=1`, `ASSUME_YES=1`          | Environment equivalents for scripts that support the corresponding operation                 |

These overrides are process environment variables. Managed commands require paths to match enrollment and an explicit `MORSEWELL_EXPECT_ENV` of `test`, `production` or `private`. Compose receives the enrolled `--env-file` with a minimal process environment. Unset inherited Docker, Compose and host probe overrides before running a managed command. Parsing handles quoted values, whitespace, inline comments, and CRLF without executing shell code. Tuning inputs must be literal and reject `$` interpolation, keeping their preview independent of Docker. For other inputs, dollar-containing unquoted/double-quoted values are resolved by Compose's read-only `config --environment` command; single-quoted values stay literal. `check-env.sh --env-file PATH` is a validation-only override.

The scripts pass every Compose file explicitly, so `docker-compose.override.yaml` is included when present even though Compose cannot auto-discover it through `-f`. `MORSEWELL_COMPOSE_FILES` replaces that default list; include the base file and pass the same value to deploy, update, status and recovery. Before build/up, deploy/update run `docker compose config --quiet` against that list and reject published host ports already held by other containers, while ignoring the current project's own containers. Health probes use the same files and resolve host ports from their published mappings; keep `API_PORT`/`FRONTEND_PORT`/`PGADMIN_PORT` only as explicit fallbacks.

In PGTune mode, the wrapper supplies calculated `POSTGRES_SHM_SIZE` before Compose creates the database; an explicit value wins. Use `make tune` to preview and `make deploy`/`make update` to apply. Direct `docker compose` commands do not calculate shared memory and use their static `2gb` fallback unless the size is explicit; see [database tuning](../db/README.md#overrides-and-shared-memory).

## Scheduled runs

Configure the deployment host's cron PATH so Bash, Docker, gzip, and HTTP probe tools are available. For a checkout at `/opt/morsewell`, example entries are:

```cron
15 3 * * * MORSEWELL_EXPECT_ENV=production /opt/morsewell/scripts/backup.sh >> /var/log/morsewell-backup.log 2>&1
*/5 * * * * MORSEWELL_EXPECT_ENV=production /opt/morsewell/scripts/status.sh --skip-disk >> /var/log/morsewell-status.log 2>&1
```

A status job supplies an exit code and log for your monitoring. Keep backup storage off the host, rotate cron logs separately, and [rehearse restoration](../DEPLOYMENT.md#backups-and-recovery).

## Troubleshooting

Read `docker compose logs --tail=100 SERVICE` after failed deployment verification. A repeated container restart is detected early; backend failures commonly need the required email/token/database configuration checked. A missing tuner entrypoint needs the complete checkout and correct bind mount. Unexpected database budgets are covered by the [tuning guide](../db/README.md).

For a missing upstream, configure branch tracking or pass `--ref`. A detached checkout still requires an explicit compatible `--ref`. pgAdmin's initialized account ignores later edits to `PGADMIN_DEFAULT_*`; reset it through pgAdmin as described in [administration](../DEPLOYMENT.md#pgadmin-administration). Diagnose its web login separately from a failed database connection.

## Regression checks

The opt-in [UI acceptance stack](../DEPLOYMENT.md#isolated-ui-acceptance-stack)
has a separate Compose project, source snapshot, disposable database and private
runtime files. Its `check-api.py` exercises the actual V1 contracts through SSH
forwarding. It never substitutes for native-browser or screen-reader acceptance.
`acceptance-stack/preview.py` serves a local static build through that private API
for Android USB preview setup.

Run `python3 scripts/tests/test-operations.py` from the root; CI runs the same suite in the **Deployment script tests** job. Fixtures copy scripts into temporary directories and stub Docker, Git network operations, and host utilities; they never use the live database or project `.env`. The runner prefers Bash 4 or newer. A macOS Bash 3 compatibility run removes only the version guard in copied scripts and reports the unavailable native Bash 4 gate. Run shell syntax checks separately and rehearse recovery on an isolated Linux stack before production use.

The [deployment identity integration test](tests/test-deployment-identity.py) requires an empty dedicated Linux VM, a local default Docker context, Compose, and a root-owned `/run/morsewell-disposable-test` containing the verified guest daemon ID. On GitHub-hosted CI the dedicated job creates this marker. For a local rehearsal, check the guest hostname, mounts, Docker context, and empty container and volume listings before creating the marker **inside the guest** with `docker info --format '{{.ID}}' | sudo tee /run/morsewell-disposable-test`. Provision the root-owned `0700` lock directory described above, then run `sudo -H python3 scripts/tests/test-deployment-identity.py` in the guest checkout. It seeds synthetic PostgreSQL progress, runs the updater against disposable Git history, tests cross-checkout contention and process-group kill, then removes its fixture stack. Run `python3 scripts/tests/test-deployment-locks.py` for focused lock unit tests. A custom `DOCKER_CONFIG` is permitted and used consistently for context verification and Docker calls.

Run `node --test scripts/validate-messages.test.mjs` from `frontend/` for nine catalogue-validation regression cases.

After building the patched pgAdmin image, run its native/Python Brotli and HTTP-decoding compatibility checks in an isolated container. These use no application volumes, credentials, or network:

```bash
docker run --rm -i --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --memory 128m --pids-limit 32 \
  --entrypoint /venv/bin/python3 morsewell-pgadmin:9.19.0-brotli1.2.1 \
  -B - < scripts/tests/test-brotli-runtime.py
```

The checks verify the upstream block-switch fix, patched versions, valid single/streamed/HTTP decoding, and malformed/truncated input rejection. They are compatibility and patch-presence checks; they do not attempt code execution against a running service. See the [approved remediation contract](../docs/http2shell-remediation.md).
