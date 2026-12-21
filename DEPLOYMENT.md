# Morsewell deployment

For a release installation or a transition from an enrolled checkout, use the [bundle runbook](docs/bundles.md). It uses the same enrollment, database and backup layout. The rest of this guide describes the source workflow.

Deploy the root [Compose stack](docker-compose.yaml) on one trusted Linux host. This guide covers installation, explicit schema management, updates, backups, recovery and adoption of an existing installation. [scripts/README.md](scripts/README.md) owns command options and safety behaviour; [example.env](example.env) owns configuration defaults; [db/README.md](db/README.md) owns PostgreSQL operation.

## Architecture and trust boundary

One Git checkout is the deployment root. Compose runs `db` (PostgreSQL 18, data bind-mounted at `POSTGRES_DATA_PATH`, default `./data/postgres`), `backend` (distroless Go API connecting as `APP_DB_USER`), `frontend` (static nginx build), `pgadmin-config` (one-shot credential renderer) plus `pgadmin`, and `cloudflared`. Shipped bindings are loopback-only: database `127.0.0.1:${DB_PORT:-5432}`, API `127.0.0.1:8080`, frontend `127.0.0.1:3000`, pgAdmin `127.0.0.1:${PGADMIN_PORT:-5050}`. Public traffic arrives through Cloudflare Tunnel or a host reverse proxy on the Compose network.

The trust boundary is one trusted operator who controls the host, Docker and database administration. Operational checks prove which installation a command changes and stop two operations overlapping; they are safety interlocks, not access control, and anyone with root or Docker access can bypass them. Mutating commands share one `flock` next to the enrolled data path (`<POSTGRES_DATA_PATH>.lock`), so even a second checkout enrolled for the same data directory cannot run concurrently; the lock belongs to the deployment, not to a working copy. The tooling has no multi-tenant authorization; application authentication and owner administration are separate, see [backend/API.md](backend/API.md).

## Durable files

| Path                         | Purpose                                                                                                                               |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `.env`                       | Configuration and secrets; mode `0600`, never committed.                                                                              |
| `.morsewell-deployment.json` | Enrollment; mode `0600`, git-ignored. Binds operations to one environment, project, checkout, config file, backup directory and data path. |
| `.morsewell-operation`       | Record of an in-flight deploy, update, rollback or restore; mode `0600`. Read by `scripts/recover.sh`. |
| `.morsewell-release`         | Last verified release: revision, environment, schema version, operation and timestamp; mode `0600`, fsynced.                           |
| `backups/`                   | Complete rotating archives plus JSON manifests, git-ignored, mode `0700`; `backups/pinned/` is never pruned automatically.            |

### Deployment enrollment

Every deploy, update, rollback, backup, restore, recovery, migration and status command validates this file and requires `MORSEWELL_EXPECT_ENV` to equal its `environment`.

```json
{"version": 1, "environment": "production", "project": "morsewell", "repository": "/opt/morsewell",
 "env_file": "/opt/morsewell/.env", "backup_dir": "/opt/morsewell/backups", "data_path": "/data/postgres"}
```

- `environment` is `test`, `production` or `private`; `project` is the Compose project name (letters, digits, `-`, `_`). `repository`, `env_file`, `backup_dir` and `data_path` are physical absolute paths of the checkout, `.env`, `backups/` and the host path mounted at `/var/lib/postgresql`; the parent of `data_path` must already exist. `POSTGRES_DATA_PATH` must resolve to `data_path`. When the database container exists, the scripts inspect its `/var/lib/postgresql` mount and `PGDATA`; an inconsistent running target stops the operation. Managed operations use exactly `docker-compose.yaml`; a root `docker-compose.override.yaml` or `MORSEWELL_COMPOSE_FILES` is not supported. Replacing the database image, `PGDATA`, startup command or storage mount in Compose is outside the managed workflow. Create the file with mode `0600` (`cat > .morsewell-deployment.json`, then `chmod 600`); a missing, mode-mismatched or symlinked file is refused.
## Requirements

- A Linux deployment host; Debian 12/13 LXC or an equivalent Debian-family host is expected. Docker Engine with Compose v2, Bash 4+, Git, GNU coreutils and findutils, `flock`, `gzip`, `openssl`, and `curl` or `wget` are required. Managed operations refuse a remote `DOCKER_HOST` or Docker context endpoint; use the local daemon. `make` is a convenience wrapper; Python is not required. The scripts use the Docker daemon selected by the host's `docker` command; run them from the same host and mount namespace as scheduled jobs.
- Docker must start at boot; services use `restart: unless-stopped`. Docker and PostgreSQL report disk, port and startup failures directly; the scripts do not preflight those resources.

## Fresh installation

### 1. Prepare the Linux host

Create a Debian 12/13 LXC in Proxmox with **Nesting** and **keyctl** and **Start at boot** enabled (or use an existing Debian-family host), install Docker Engine and the Compose plugin from Docker's Debian repository, then:

```bash
systemctl enable --now docker
docker compose version
install -d -m 0755 /data/postgres
```

Attach a separate disk or mount point before this step if you use one: the bind-mount parent stays traversable (`0755`), the image creates `/data/postgres/18/docker` mode `0700`, and Proxmox excludes bind-mount contents from its backups unless the mount point opts in.

### 2. Clone and configure

The checkout is the deployment root; Compose bind-mounts `scripts/render-pgadmin.py`, so keep the whole repository.

```bash
git clone https://github.com/0x5916/Morsewell.git /opt/morsewell
cd /opt/morsewell
install -m 600 example.env .env
openssl rand -base64 32   # JWT_SECRET
openssl rand -base64 32   # POSTGRES_PASSWORD, APP_DB_PASSWORD, DB_MIGRATION_PASSWORD
nano .env
```

Fill at least:

| Setting                                                               | Meaning                                                                                                                                 |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`                   | Bootstrap administrator for database creation, role provisioning and pgAdmin only; the API never uses it. Password at least 16 characters. |
| `APP_DB_USER`, `APP_DB_PASSWORD`                                      | Least-privilege runtime role (DML only), distinct from `POSTGRES_USER`; independent password of at least 16 characters.                |
| `DB_MIGRATION_USER`, `DB_MIGRATION_PASSWORD`                          | Schema-owning migration role, distinct from `APP_DB_USER`; used only by explicit migration commands.                                   |
| `POSTGRES_DATA_PATH`, `POSTGRES_MEMORY_LIMIT`                         | Absolute PostgreSQL data path (default `./data/postgres`) and optional standard Compose memory limit; see [PostgreSQL operation](#postgresql-operation). |
| `JWT_SECRET`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`                   | Base64 JWT secret (at least 32 decoded bytes) and the required Resend sender settings.                                                 |
| `PUBLIC_API_BASE`, `CORS_ORIGINS`, `PGADMIN_DEFAULT_*` | Browser-facing API URL and origins (recreate the container after public setting changes) and the separate pgAdmin login.              |

Optionally set `PUBLIC_DISCORD_INVITE_URL` to a public invite such as `https://discord.gg/CODE` or `https://discord.com/invite/CODE`. Leave it empty to hide the forum link and the Discord page in What’s New. Run `make check` to validate the format. Recreate the frontend container after changes. The URL is public and both links use the same runtime value.

A `production` enrollment requires `PUBLIC_API_BASE` and every `CORS_ORIGINS` entry to use `https://`; scripts refuse otherwise. Optional settings (Google sign-in, owner email, proxy attribution, empty `CLOUDFLARED_TUNNEL_TOKEN`) are documented in [backend/README.md](backend/README.md) and [example.env](example.env); keep `AUTH_TRUSTED_PROXY_CIDRS` empty unless the owner approves exact proxy CIDRs. Never source `.env` as shell code. Create the enrollment (see [Deployment enrollment](#deployment-enrollment)), then validate with `MORSEWELL_EXPECT_ENV=production make check`.

#### Tunnel admission and HTTPS

The [root stack](docker-compose.yaml) gives only the API and connector a shared internal `api_ingress` network. The connector reaches the frontend and pgAdmin on `web`. Keep the existing tunnel destinations. Choose a free private /28 per stack with `TUNNEL_IPV4_PREFIX` (first three octets, default `172.30.247`). The connector owns `.2` outside the dynamic pool. Do not attach other services to this link.

Leave `AUTH_TRUSTED_PROXY_CIDRS` empty until forwarding is verified. On an isolated staging tunnel check that the API sees the connector's exact TCP peer, and that [Cloudflare appends the connecting IP](https://developers.cloudflare.com/fundamentals/reference/http-headers/#x-forwarded-for) to an existing X-Forwarded-For chain or supplies it alone. Test two known sources, IPv4 and IPv6, with and without an arbitrary prefix. Check Workers, transforms and Pseudo IPv4 for rewriting. Record only pass/fail results. If the final hop cannot be verified, retain direct-peer attribution.

After verification set `AUTH_TRUSTED_PROXY_CIDRS=172.30.247.2/32` (adjust with the prefix). [Preflight](scripts/check-env.sh) rejects wider or mismatched trust with a configured tunnel. Recreate the connector in staging and confirm that the two sources still have independent [auth budgets](backend/API.md#authentication-resource-admission), direct requests ignore forwarding, and refresh and sync still work at the limit. To disable trust clear the setting and recreate the API, keeping the JWT secret unchanged.

The TLS edge owns HSTS. After verifying certificates and HTTP redirects for each HTTPS host separately, stage `Strict-Transport-Security: max-age=300` on HTTPS responses only. Check the app, API, redirects and error pages before increasing the lifetime. Omit preload and subdomain coverage. The HTTP origins do not emit HSTS.

### 3. Deploy and verify

`make deploy` refuses a non-empty Compose project or database data path, builds the images, starts the database, runs `scripts/migrate.sh roles` and `scripts/migrate.sh up`, starts and verifies the application, and writes the release record. If `JWT_SECRET` is empty it offers to generate one. A failed first deployment leaves the operation record and any started `db` container for inspection. Re-running `make deploy` refuses an existing project/data path; remove the `db` container and the data path deliberately before starting over, or follow `scripts/recover.sh` instructions.

```bash
MORSEWELL_EXPECT_ENV=production make deploy
MORSEWELL_EXPECT_ENV=production make status
MORSEWELL_EXPECT_ENV=production make backup
```

Proceed when `status` prints `ready`, exits 0 and a complete rotating backup exists. Local endpoints: frontend `http://127.0.0.1:3000`, API health `http://127.0.0.1:8080/v1/health`, pgAdmin `http://127.0.0.1:5050`.

## Schema migrations

The schema is embedded in the backend binary as immutable, contiguously numbered SQL files under `backend/internal/databases/migrations/`. Application startup never changes the schema: the API verifies it and refuses to serve on mismatch.

- `scripts/migrate.sh status` prints `database_version`, `required_version` and `pending`, and exits nonzero when the database is not ready. `scripts/migrate.sh up` applies pending migrations; each migration and its history row commit in one transaction, so an interrupted or failed migration leaves no partial schema and can be re-run. `up` then verifies the final version, history, invariants and runtime privileges; it fails rather than reporting success when the database did not reach the required state.
- `schema_migrations` is the protected history table: the migration role writes it, the runtime role may only read it. Rows record version, name, checksum, applying role, timestamp and duration.
- Each run takes a session advisory lock so two migration commands cannot overlap, uses bounded `lock_timeout` and `statement_timeout` (CLI defaults 10s and 120s), and grants least privilege to the runtime role after applying.
- Runtime verification checks the required version, history checksums against the embedded files, baseline schema invariants and least-privilege runtime role. Index and constraint checks compare safety-critical definitions (uniqueness, key columns, predicates, foreign-key target/delete action and check expressions), not only names; `scripts/migrate.sh verify` runs the check with runtime credentials and `scripts/migrate.sh roles` creates or refreshes the roles from [db/roles.sql](db/roles.sql).
- `db/roles.sql` and `scripts/check-env.sh` require `DB_MIGRATION_USER` to differ from both `APP_DB_USER` and `POSTGRES_USER`. Only the one-shot `docker compose run` migration commands receive `DB_MIGRATION_*`; the long-running backend holds only the runtime role.

`make deploy` and `make update` call `roles` and `up` under their operation lock. Run the standalone commands only for diagnosis, role password rotation or adoption. Every schema command first inspects the selected backend image's `org.morsewell.schema-cli` label and refuses to execute an image that predates the explicit migration CLI; running an older image to probe it could start its `AutoMigrate` server. Never edit an applied migration: its checksum is recorded and a mismatch is refused; add a new `NNNN_name.sql` file instead.

## Updates and rollback

```bash
MORSEWELL_EXPECT_ENV=production make update DRY_RUN=1
MORSEWELL_EXPECT_ENV=production make update
MORSEWELL_EXPECT_ENV=production make update REF=<branch|tag|commit>
MORSEWELL_EXPECT_ENV=production make rollback TO=<sha>
```

`make update` needs a clean tracked working tree. It fetches, resolves a branch, tag or commit (default: upstream of the current branch, and branch updates must fast-forward; detached checkouts need an explicit `REF`), publishes the operation record before changing the checkout, builds the images, writes a pinned pre-update backup, applies migrations, replaces the services, verifies health and schema, then advances the branch and records the release. An interruption after the checkout but before the backup still leaves a recoverable record. `make rollback TO=<sha>` returns only the application to an earlier revision when the live schema version equals that release's required version, never changes the database, writes a new release record and leaves the checkout detached; without `TO` it uses the `from_revision` recorded by the last operation, and if migrations advanced the schema, restore a compatible backup with `make restore` instead.

Configuration, build and backup failures precede migration. Once migration starts, writers may remain stopped and earlier migrations may have committed. After replacement the database is never restored automatically: the operation record, pinned pre-update backup and previous images remain for `make recover`.

## Backups and restore

```bash
MORSEWELL_EXPECT_ENV=production make backup
MORSEWELL_EXPECT_ENV=production scripts/backup.sh --keep 30
MORSEWELL_EXPECT_ENV=production scripts/backup.sh --pinned
```

Each completed backup is a gzip plain-SQL `pg_dump` plus a JSON manifest (archive, format, environment, project, database, recovery point/dump start, dump completion, recording time, deployed revision, PostgreSQL version, size, SHA-256). The recovery point is when `pg_dump` opened its consistent snapshot, so writes after it are the possible loss window; `backup.sh` displays that same recorded recovery point. A backup is published only after the dump completion marker, gzip integrity and checksum pass, and the published archive is re-read and verified before the manifest is written; incomplete pairs are ignored and failed runs never replace an existing backup.

- Rotating backups live in `backups/`; retention defaults to 14 (`BACKUP_RETENTION` or `--keep N`; `0` disables pruning). Pinned backups in `backups/pinned/` are never pruned automatically and are created before update and before a restore cutover; remove them manually after accepting the change. Retention is not off-host storage; copy backups off-host manually, and the backup directory is mode `0700`.

Restore never drops or overwrites the live database. A normal restore requires a manifest whose environment, project and database match the enrollment, plus a valid checksum and size. A historical archive without a manifest, or a cross-environment archive, is refused unless `--unverified` is passed and the operator types `UNVERIFIED`; archive integrity is still checked. It restores into `<db>_restore_<stamp>`, verifies the restored schema with the current release, then asks you to type the staging database name before switching. With no file the newest complete rotating backup is used; pass a pinned archive explicitly.

```bash
MORSEWELL_EXPECT_ENV=production scripts/restore.sh --check   # rehearse: restore + verify, no cutover
MORSEWELL_EXPECT_ENV=production make restore FILE=backups/morsewell_<stamp>.sql.gz
MORSEWELL_EXPECT_ENV=production scripts/restore.sh --unverified /path/to/historical.sql.gz
```

Rehearse with `--check` periodically (monthly is a reasonable default): it performs the archive verification, restore and application verification against the real PostgreSQL server, prints the recovery point and possible data-loss window, then drops its staging database and leaves the live database untouched. A backup is only demonstrated to be restorable when this rehearsal (or a full cutover) has actually loaded it; a matching checksum alone is not sufficient.

On confirmation it stops application writers, takes a pinned pre-cutover backup, records cutover intent, renames the live database to `<db>_previous_<stamp>` and the restored one to the live name, restarts the services and verifies health, schema and recovery point. It prints the possible data-loss window: writes after the backup's recovery point are lost, so the schedule sets the recovery point objective. Both databases are retained; after accepting the restore and verifying the previous database is no longer needed, drop it with the command printed by the script, which uses the enrolled project, environment file, canonical Compose file and database administrator, for example `docker compose --project-name <project> --project-directory <repo> --env-file <repo>/.env -f <repo>/docker-compose.yaml exec -T db psql -U <admin-user> -d postgres -c 'DROP DATABASE "<db>_previous_<stamp>"'`. Switching back after new writes needs an explicit decision. There is no point-in-time recovery or WAL archiving; a restore is always a backup snapshot.

## Recovery

An interrupted deploy, update, rollback or restore leaves `.morsewell-operation` with the phase and relevant revisions/databases. `scripts/recover.sh` reports that record and prints manual steps; it never restores data, renames databases, drops databases or starts services automatically.

The printed order is deliberate: inspect and record the actual state first, then explicitly clear the record with `scripts/recover.sh --abort`, then run the recovery commands. Managed commands such as `deploy`, `update`, `rollback` and `migrate up` refuse to start while the record exists, so they are only printed after the clear step. `scripts/status.sh` and `scripts/migrate.sh status` are read-only and remain usable for inspection.

- Deploy/update before service replacement: inspect `scripts/status.sh`, `scripts/migrate.sh status`, `docker compose ps -a` and `\l`; record the result; clear the record; then re-run `deploy.sh`/`update.sh`, or roll back only when the recorded schema is compatible. A failed first deployment can leave only a database container and data directory; do not remove them unless inspection shows they contain no user data.
- Deploy/update after service replacement: inspect the stack and logs, record the result, clear the record, then correct the target with `update.sh` or return with `rollback.sh` when compatible. The database is not restored automatically.
- Restore before cutover (`restoring`): the live database is untouched. Check whether backend and pgAdmin were stopped for the pre-cutover backup. The staging database may remain; clear the record, optionally remove an inactive, unneeded staging database after checking `pg_stat_database`, then start services and verify.
- Restore at `cutover`/`cutover-done`: application writers are stopped before the renames and may still be stopped. Inspect `\l`, record which of live/restore/previous exist, clear the record, then complete or undo the rename manually. Both databases are retained; drop an unused staging database only after verifying it is inactive and unnecessary.
- Restore at `replacing`/`failed`: both renames normally completed and activation was attempted but failed. Writers may have restarted. Stop them before any manual rename. Inspect the databases and logs, clear the record, start a compatible stack and verify readiness. If readiness still fails, keep both databases; the printed instructions explain the manual rename back to the previous data.

The pre-change/pinned backups and operation record are retained for inspection. Recovery does not cover manual Docker, filesystem or Git changes; preserve the record and backups when reporting an incident.

## Adoption of an existing installation

An installation created by the retired GORM `AutoMigrate` startup path has the schema but no migration history. Migration `0001_baseline` is that schema and `0002_normalize_legacy_indexes` normalises indexes left by earlier startup migrations. Adopt once, in a maintenance window, with the existing stack running and a checkout at the new revision.

```bash
MORSEWELL_EXPECT_ENV=production make check
MORSEWELL_EXPECT_ENV=production scripts/backup.sh --pinned
docker compose --project-name <enrolled-project> build backend
MORSEWELL_EXPECT_ENV=production scripts/migrate.sh roles
MORSEWELL_EXPECT_ENV=production scripts/migrate.sh adopt --yes
MORSEWELL_EXPECT_ENV=production scripts/migrate.sh verify
MORSEWELL_EXPECT_ENV=production make update
```

The extended `.env` (`APP_DB_*`, `DB_MIGRATION_*`) and the enrollment must exist first. Rebuild the backend image before adoption, using the enrolled project name: adoption runs the candidate binary through `docker compose run`, and the old image has no explicit `migrate` command. The new image carries the `org.morsewell.schema-cli` label; `scripts/migrate.sh` inspects that label instead of executing an older image, whose normal startup could run `AutoMigrate`. `scripts/migrate.sh roles` creates or refreshes the two roles and makes the migration role own the schema and existing tables (the Go runner applies all least-privilege grants); it is idempotent. `scripts/migrate.sh adopt --yes` stops both backend and pgAdmin even if restarting (writers cannot interfere or AutoMigrate during the transition), verifies the baseline invariants and refuses an empty, unknown or already-migrated database before stamping `0001` and applying pending migrations transactionally; do not force it, and preserve the pinned backup for review if it refuses. `scripts/migrate.sh up` stops the application before applying schema changes and leaves it stopped after a failure or standalone success; `make update` starts the compatible release after a successful migration. `scripts/migrate.sh verify` proves the runtime role can read the schema with least privilege.

If adoption commits the `0001` baseline and a later pending migration fails, the database remains at the last committed version with the baseline stamped, the legacy backend stays stopped, and the operation is recoverable: fix the migration, rebuild the candidate image, and re-run `scripts/migrate.sh up` (or `make update`) rather than restoring the pinned backup automatically. Adoption records no release, so `make status` fails until `make update` (or `make update REF=<revision>` from a detached checkout) deploys and records the new release; keep the pinned backup until the new release is accepted.

## Status, monitoring and scheduled runs

```bash
MORSEWELL_EXPECT_ENV=production make status
MORSEWELL_EXPECT_ENV=production scripts/status.sh
```

`status` reports deployment identity, environment validation, containers, endpoints, database readiness, schema version and pending migrations, the release against HEAD, interrupted operations, backup age and pinned count. Exit 0 requires a valid enrollment and `.env`, running `db`, `backend`, `frontend` and `pgadmin` containers (with health checks passing where defined), responding backend and frontend HTTP probes, an accepting database, an exact schema match, a recorded release matching HEAD, and no pending operation; a pgAdmin HTTP probe failure and a newest backup older than 7 days are warnings.

```cron
15 3 * * * MORSEWELL_EXPECT_ENV=production /opt/morsewell/scripts/backup.sh >> /var/log/morsewell-backup.log 2>&1
*/5 * * * * MORSEWELL_EXPECT_ENV=production /opt/morsewell/scripts/status.sh >> /var/log/morsewell-status.log 2>&1
```

Configure cron's `PATH` with Bash, Docker, gzip and curl/wget. Scheduled jobs are managed invocations: set `MORSEWELL_EXPECT_ENV` and never run them concurrently with a manual operation; Compose caps log files at three 10 MB files.

| Symptom                              | Check                                                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `database schema ... does not match` | `scripts/migrate.sh status`, then `make status`; deploy/update applies migrations, a manual migration may be missing.     |
| `an interrupted ... is recorded`     | Run `make recover`; do not start another mutating operation or edit the record by hand.                                   |
| Backend keeps restarting             | `docker compose logs --tail=100 backend`; configuration errors, missing `RESEND_*`, or schema/privilege mismatch.         |
| No public site                       | `CLOUDFLARED_TUNNEL_TOKEN` and tunnel ingress; check `docker compose logs cloudflared`.                                     |

## Public access and pgAdmin

For Cloudflare Tunnel set `CLOUDFLARED_TUNNEL_TOKEN` and route public hostnames to `http://frontend:80`, `http://backend:8080` and, only if needed, `http://pgadmin:80` on the Compose network; guard pgAdmin with a Cloudflare Access policy. `CLOUDFLARED_PROTOCOL` selects the transport; an empty token restart-loops the service, which a stack start recreates, so stop it explicitly for LAN-only use. A host reverse proxy must terminate TLS and forward the frontend to port 3000 and the API to port 8080, preserving `/v1` and `/v2`; set `PUBLIC_API_BASE` accordingly and recreate the frontend container after changing it. pgAdmin's login uses `PGADMIN_DEFAULT_*` while its database connection uses `POSTGRES_*`. Bring the stack up after credential changes so `pgadmin-config` reruns [scripts/render-pgadmin.py](scripts/render-pgadmin.py), which writes `servers.json` and a private per-login `.pgpass` into the pgAdmin volume; restarting pgAdmin alone does not. Update any password saved separately in pgAdmin too. The volume holds the database password in plain text and deleting it discards accounts, servers and preferences, so protect it like `.env`.

### PostgreSQL operation

The database uses the upstream image's normal entrypoint and PostgreSQL defaults. Optional resource limits (`POSTGRES_MEMORY_LIMIT`, `POSTGRES_CPU_LIMIT`) and `POSTGRES_SHM_SIZE` are passed directly to Compose; invalid values are reported by Docker. See [db/README.md](db/README.md) for the supported configuration. Replacing the database image, `PGDATA`, entrypoint, command or storage mount in Compose is outside the managed workflow; the scripts verify the running container's storage and stop on a mismatch.

## Owner dashboard

To find the owner's permanent ID, run `docker compose exec db sh -c 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'` and query `SELECT id, username FROM users WHERE username = 'your_exact_username' AND deleted_at IS NULL;`, set `ADMIN_USER_ID` in `.env`, and recreate the backend (`docker compose up -d --no-deps backend`). An empty setting disables the dashboard. Custom learner email (`OWNER_EMAIL_ENABLED`, `OWNER_EMAIL_REPLY_TO`, `OWNER_EMAIL_FOOTER`, `OWNER_EMAIL_UNSUBSCRIBE_URL`) is opt-in and uses the verified `RESEND_FROM_EMAIL` sender; change these only with a monitored mailbox and a reachable HTTPS unsubscribe URL.

## Limits and accepted risks

- Single-operator trust boundary: host, Docker and database administration are trusted; interlocks do not defend against a privileged operator or a compromised host. There is no point-in-time recovery or WAL archiving by requirement; the recovery point objective is the backup schedule. Failed updates never restore data automatically: recovery reports the record and leaves the decision to the operator. Backup retention is local; copy backups off-host manually, so host or disk loss loses the rotation unless copies were exported.
- Adoption requires the exact baseline schema and refuses unknown databases; rollback is application-only and schema-compatible. pgAdmin, tunnel and application exposure remain the operator's responsibility.
- Backups are plain-SQL `pg_dump` output from the pinned PostgreSQL 18 image, whose `psql` trailer commands require a PostgreSQL 18 client; restore with the same pinned image. A future major PostgreSQL upgrade needs a fresh backup and a rehearsal with the new image before switching. Migrations must remain transaction-safe (no `CREATE INDEX CONCURRENTLY`), which the runner's one-transaction-per-migration design relies on.

## Operator quick reference

| Command                                                         | Purpose                                            | Notes                                                                                  |
| --------------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `MORSEWELL_EXPECT_ENV=production make deploy`                   | First installation from an empty project/data path | Runs roles and migrations; refuses existing containers/data; records the release.       |
| `MORSEWELL_EXPECT_ENV=production make update [REF=<rev>]`       | Build, pinned backup, migrate, replace, verify     | Clean tree; failures never restore the database.   |
| `MORSEWELL_EXPECT_ENV=production make rollback [TO=<sha>]`      | Application rollback with a compatible schema      | Never changes the database; use restore when migrations advanced the schema.            |
| `MORSEWELL_EXPECT_ENV=production make backup`                   | Verified dump plus manifest                        | `KEEP=N`; use `scripts/backup.sh` for `--pinned`; retention defaults to 14. |
| `MORSEWELL_EXPECT_ENV=production make restore [FILE=<archive>]` | Restore into a separate database and cut over      | Typed confirmation; keeps the previous database; never drops the live database.         |
| `MORSEWELL_EXPECT_ENV=production make recover`                  | Inspect an interrupted operation                   | Prints manual steps; never restores data or changes services. |
| `MORSEWELL_EXPECT_ENV=production make status`                   | Health, schema, release and backup verdict         | Exit 0 only when ready.                    |
