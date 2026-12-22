# Morsewell backend development

The Go API entrypoint is [cmd/api-server/main.go](cmd/api-server/main.go). The local [Compose stack](docker-compose.yaml) and [example.env](example.env) are for development; production uses the [root deployment procedure](../DEPLOYMENT.md). Follow the Go version in [go.mod](go.mod).

## Local setup

Run from `backend/`:

```bash
cp example.env .env
openssl rand -base64 32
```

Fill `JWT_SECRET` with the generated value. Set `RESEND_API_KEY` and choose a `RESEND_FROM_EMAIL` address on a verified Resend domain. Keep the original `DB_NAME` when using an existing data volume. Development database defaults are in the template. Never source `.env` as a shell script.

```bash
docker compose up -d db
docker compose run --rm --build app migrate up
docker compose run --rm app migrate status
docker compose up --build -d
curl http://127.0.0.1:8080/v1/health
```

Schema is created and upgraded explicitly; the API does not migrate at startup and refuses to serve until `migrate up` reports the database current. `docker compose run --rm --build app ...` rebuilds the migration binary; without `--build` an existing stale image is reused. The `migrate` subcommands (`status`, `up`, `adopt --yes`) and `verify` accept `--dsn` for tooling; otherwise they read `DB_*` and honour `DB_MIGRATION_USER`/`DB_MIGRATION_PASSWORD` when set. Migration commands refuse `DB_MIGRATION_USER` equal to the runtime `DB_USER`, and the deployment image carries the `org.morsewell.schema-cli` label so operational scripts can prove the explicit CLI exists without starting an older server.

Compose runs the API, PostgreSQL, and pgAdmin. It overrides the API's database host to `db`; the database uses a named `pgdata` volume. pgAdmin binds to loopback. Image versions and ports are defined in Compose. The database uses the root [PostgreSQL configuration](../db/README.md); optional Compose resource limits belong in `backend/.env`.

The development stack runs the API as the bootstrap PostgreSQL superuser (`DB_USER` equals `POSTGRES_USER`), so `backend/example.env` sets `DB_ALLOW_ADMIN_RUNTIME=1` and startup logs a warning while skipping the least-privilege check. This escape hatch is development-only: production deployments use `APP_DB_USER`, and the root `scripts/check-env.sh` rejects `DB_ALLOW_ADMIN_RUNTIME=1`.

To run Go on the host instead, start `docker compose up -d db`, keep `DB_HOST=localhost` in `.env`, apply migrations with `go run ./cmd/api-server migrate up`, then run `go run ./cmd/api-server`. Development mode loads `.env` when present and also supports directly injected environment variables; malformed or unreadable dotenv files stop startup. It enables profiling; keep its `/debug/pprof/*` routes private. The [production Dockerfile](Dockerfile) builds a static binary and sets `GIN_MODE=release`, which disables profiling.

### Authentication source attribution

`AUTH_TRUSTED_PROXY_CIDRS` is an optional comma-separated CIDR allowlist for the source resolver used by rate-limited authentication endpoints. It defaults to empty in the [development template](example.env) and [Compose passthrough](docker-compose.yaml), giving direct-peer attribution with no trusted proxies. Startup validates it before connecting to the database; malformed CIDRs, empty list elements, and trust-all prefixes fail startup. It does not change Gin proxy behavior for other routes or provide runtime quota/concurrency tuning.

Keep the setting empty until the owner approves the exact transport-peer CIDRs and verifies that every listed proxy constructs or sanitizes the complete `X-Forwarded-For` chain. Private/Docker ranges and Cloudflare-specific headers do not imply trust. Production allowlist activation requires separate explicit authorization; [deployment](../DEPLOYMENT.md#2-clone-and-configure) owns that setup. With an empty allowlist, users behind the same proxy share its 10 login and 3 registration admissions per rolling minute. The [API contract](API.md#authentication-resource-admission) owns responses, precedence, policy, and acceptance requirements.

## Verification and contracts

```bash
go test ./...
go vet ./...
go test -race -p 1 ./internal/authlimits ./internal/utils ./internal/middlewares ./internal/server ./internal/handlers/v1 ./internal/handlers/v2 ./internal/training
```

The [email-verification](internal/handlers/v1/email_verification_test.go), [refresh-rotation](internal/handlers/v1/auth_test.go), and [registered auth-route integration tests](internal/server/auth_limits_test.go) require `MORSEWELL_TEST_DATABASE_DSN` pointing to an already migrated, disposable PostgreSQL database with the current indexes (`migrate up`). They use isolated fixtures and no live email calls. An unset DSN skips database cases; skips do not satisfy the email race or auth resource-limit acceptance gates.

[test-postgres.sh](scripts/test-postgres.sh) creates that database as a throwaway container instead of borrowing a development one. It uses a unique name, a random password, an ephemeral loopback port, and tmpfs storage; bootstraps the schema through the real `api-server migrate up` command; verifies with `migrate status` that the schema, required index and migration history landed inside that container; and removes the container on exit.

```bash
backend/scripts/test-postgres.sh            # go test -count=1 -p 1 ./...
backend/scripts/test-postgres.sh --verbose  # pass/skip counts
backend/scripts/test-postgres.sh --race     # documented race subset
```

Pass `--keep` only when investigating a failure. Never point `MORSEWELL_TEST_DATABASE_DSN` at a database whose data must survive.

The [password reservation tests](internal/utils/password_test.go) include lifecycle/cancellation checks, injected concurrency workers, and a real Argon2 round-trip control. [Limiter](internal/authlimits/limiter_test.go) and [source](internal/authlimits/source_test.go) unit tests use isolated policies and clocks; real-router tests verify shared registration/login/password-change work, no rejected-request side effects, response precedence, existing outcomes, and CORS. The packet also requires existing backend regressions and the relevant [frontend verification](../frontend/README.md) for localized error mappings. Record command exit codes and pass/skip counts; test source presence alone is not acceptance evidence.

[V1 API](API.md) covers authentication, settings, training, legacy progress, and forum routes, including V1-only session history and change downloads. Training synchronization defines schema-1/schema-2 events, signed download checkpoints, snapshots, settings, and the three temporary V2 aliases. The approved cross-device specification records implemented storage, bootstrap, and [frontend synchronization](../frontend/src/lib/training-sync.svelte.ts); V2 removal still requires its compatibility/release gate. [Session validation](internal/common/training_sessions.go), [strict event validation](internal/handlers/v2/training_strict.go), [request schemas](internal/common/input.go), [response schemas](internal/common/response.go), and [router registration](internal/server/router.go) define the wire contracts.

### Google sign-in

Google sign-in is optional. Set `GOOGLE_CLIENT_ID` to a Google OAuth web client ID and set the frontend's public `PUBLIC_GOOGLE_CLIENT_ID` to the same value. Empty values keep Google disabled. Register the canonical frontend origin `https://morsewell.com` with that web client in Google Cloud. Google routes require exact frontend origins from `CORS_ORIGINS` in every mode; without that list they permit only `https://morsewell.com`. Configure `http://localhost:5173` explicitly for local development. Non-local HTTP, wildcard, null, and malformed origins are rejected when Google is enabled.

[Google handlers](internal/handlers/v1/google_auth.go) use the [identity model](internal/models/user_identity.go) and the [bounded verifier](internal/googleauth/verifier.go). The identity table is part of the embedded baseline schema (`0001_baseline`); schema changes are applied explicitly with `migrate up` and should be rehearsed against a disposable database before deployment. Google-only accounts use the existing application refresh/logout flow. Password users can add Google sign-in from Settings using the same table and Google web client configuration. See the [Google API contract](API.md#google-sign-in) for identity ownership, password confirmation, and conflict handling.

History tests use the same disposable database opt-in. [Migration unit tests](internal/databases/migrations_test.go) cover loading, validation and checksums; the [runner integration tests](internal/databases/runner_integration_test.go) apply, re-apply and roll back real migrations, adoption and schema verification against a disposable server, and `backend/scripts/test-postgres.sh` creates that database with `migrate up`. Then run backend tests with `-p 1` and the same DSN to exercise [session writes/rollback](internal/handlers/v2/session_storage_test.go), [bootstrap/pagination](internal/handlers/v2/session_history_test.go), [change-feed/bootstrap/concurrency](internal/handlers/v2/training_changes_test.go), [strict retries/rollback](internal/handlers/v2/training_strict_test.go), and [registered V1 routes](internal/server/session_routes_test.go). These checks use isolated fixtures; [frontend gates](../frontend/README.md) separately verify account partitions, outbox/download transactions, imports, and browser behavior. They do not alter a production database or deploy services.

Schema changes are versioned SQL files under [internal/databases/migrations](internal/databases/migrations/); add a new `NNNN_name.sql` and never edit an applied file, because its checksum is recorded and a mismatch is refused. Under a session advisory lock, each migration and its history row commit in their own transaction. Earlier commits survive a later failure. `migrate up` grants least privilege to the runtime role, then verifies the final version, history and schema invariants before reporting success. Startup only verifies the schema (version, history checksums, [baseline and email preference invariants](internal/databases/schema.go) and runtime privileges) and aborts rather than serving on mismatch; it never migrates. The hardening contract adds a default-zero non-null OTP failure counter; use a disposable database created with `migrate up` for its [guess-budget](internal/handlers/v1/verification_attempts_test.go), [session-race](internal/handlers/v1/sessions_test.go), [body-limit](internal/server/auth_json_test.go), and bounded-history tests. Run database lock-observation suites sequentially (`-p 1`) so unrelated tests cannot supply misleading lock evidence. An unset test DSN must not be reported as a passed database acceptance gate. Preserve data before changing revisions; an image rollback does not reverse a schema migration. Local `docker compose down -v` removes both PostgreSQL and pgAdmin named volumes.

### Email preferences staging

The unreleased [0004 migration](internal/databases/migrations/0004_email_preferences.sql) now preserves historical unsubscribe links. Stage from a fresh disposable database or a schema 3 staging snapshot with the original grants and tokens. Use a synthetic mail provider and verify [all four combinations](API.md#optional-email).

The draft at `f541f66` has SHA-256 `f21c1800da3842927b168b9d53253cda286820157dc34a537b6bbb7b58db8611`. The revised file has SHA-256 `f6626ceae42e11cf3c4f7c8ad41a4cdbe5c0c2552a72d6314654c7115e72ca2c`. Both migration and startup verification reject the earlier checksum. That draft discarded the original tokens. If staging already ran it, preserve the existing database and prepare a separate database from a pre-0004 snapshot or reseed disposable fixtures. Never edit `schema_migrations` to bypass the check.

### Owner dashboard acceptance

Build the frontend with `PUBLIC_API_BASE=/v1 npm run build` and install the frontend's Playwright Chromium engine. From the repository root, run `MORSEWELL_TEST_ADMIN_BROWSER=1 backend/scripts/test-postgres.sh --verbose` with Node 26 on `PATH`. The browser case serves that static build and the real API on a temporary loopback port, creates isolated owner and learner fixtures, and exercises both desktop and mobile widths. Owner email tests use a simulated provider for preference changes, recipient review, queue recovery and submission history. No production sender settings are needed. The reporting reconciliation tests run in the usual PostgreSQL suite.
