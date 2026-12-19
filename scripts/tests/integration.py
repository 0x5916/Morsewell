#!/usr/bin/env python3
"""Disposable, real-Docker integration verification for the Morsewell deployment tooling.

This suite never touches the repository working tree, the shared Docker daemon
state, pre-existing containers/volumes or operator data. For every scenario it:

  1. snapshots the current working tree (tracked + untracked, non-ignored files)
     into a fresh git commit under a temporary directory on the Linux host;
  2. clones that snapshot into a per-test checkout outside the repository;
  3. writes synthetic credentials and a deployment enrollment for a unique
     Compose project, unique free loopback ports supplied through the environment and a
temporary PostgreSQL data directory. The
     credentials file is named `deployment.env` and passed with the documented
     ENV_FILE override (the enrollment's env_file points at the same absolute
     path), so fixtures never use a literal `.env` file;
  4. asserts the project/ports are unused before doing anything destructive;
  5. runs the real candidate `scripts/*.sh` against real PostgreSQL / Compose /
     application containers and asserts operational outcomes;
  6. tears down ONLY its own project resources and temporary directories.

It must run on the Linux deployment host (or the development Linux VM) because
the operational scripts deliberately refuse to run on macOS. Typical use:

    colima ssh -- bash -lc 'cd <repo> && python3 scripts/tests/integration.py'

Options: --only PATTERN (repeatable regex on test names), --keep, --verbose.

The suite is deliberately file-based and dependency-free: Python 3.9+ standard
library only. Generated logs live under a temporary directory and are never
written inside the repository.

Scenario contract mapping (names are the suite test names):

  bundle_lifecycle, bundle_from_source     digest-pinned install and upgrades
  fresh_deployment                          a. fresh deploy, healthy, release+schema
  existing_installation_adoption_upgrade    b. legacy DB -> roles -> adopt -> update
  wrong_target_refusal                      c. MORSEWELL_EXPECT_ENV / repository
  concurrent_operation_refusal              d. operation flock held
  invalid_config_refusal                    e. invalid .env
  failed_deploy_preserves_database          f. image build failure, no DB loss
  transactional_migration_failure           g. bad migration, then valid migration
  interrupted_migration_and_recovery        h. killed/partial migrations, manual completion
  startup_without_schema_mutation           i. verify/serve refuse, no mutation
  backup_during_writes                      j. consistent backup under writes
  corrupted_backup_rejection                k. corrupt/truncated/tampered backups
  restore_separate_database_and_update_after l. restore, cutover, update, backup
  interrupted_restore_recovery              m. interrupted restore/cutover recovery
  incompatible_schema_and_privilege_refusal n. schema/privilege/status refusals
"""

import argparse
import fcntl
from pathlib import Path
import re
import sys
import threading
import time

from integration_support import *  # noqa: F401,F403
import integration_support as harness

MIGRATIONS_DIR = "backend/internal/databases/migrations"


def migration_path(version, name):
    return f"{MIGRATIONS_DIR}/{version:04d}_{name}.sql"


# ---------------------------------------------------------------------------
# scenarios
# ---------------------------------------------------------------------------

def test_fresh_deployment(suite):
    """a. Fresh deployment succeeds, services healthy, release + schema recorded."""
    stack = suite.stack("fresh_deployment")
    dry = stack.script("deploy.sh", "--dry-run", "--yes")
    contains(dry.out, "would verify project", "deploy --dry-run should describe the planned deployment")
    assert_no_change_markers(stack, "deploy --dry-run changed state")
    truth(not os.path.isdir(stack.data_path), "deploy --dry-run must not create the data directory")
    stack.deploy()
    assert stack.status() == 0
    required = assert_schema_current(stack)
    assert_release(stack, revision=stack.head(), schema_version=required)
    assert_history_count(stack, required)
    equal(stack.query_one("SELECT count(*) FROM schema_migrations WHERE version = %d" % required),
          "1", "required migration history row")
    for service in ("db", "backend", "frontend", "pgadmin"):
        truth(stack.container_running(service), "%s container is not running after deploy" % service)
    backend_env = stack.container_env("backend")
    truth("DB_MIGRATION_USER" not in backend_env and "DB_MIGRATION_PASSWORD" not in backend_env,
          "the long-running backend must not receive migration credentials: %s" % sorted(backend_env))
    equal(backend_env.get("DB_USER"), stack.secrets["APP_DB_USER"], "backend runtime role")
    equal(stack.http_status(stack.urls()["api"]), 200, "backend health endpoint")
    equal(stack.http_status(stack.urls()["web"]), 200, "frontend root")
    truth(not stack.pending_operation(), "fresh deployment left a pending operation record")
    equal(stack.operation().get("phase"), "complete", "operation record phase after deploy")
    truth(not stack.release().get("operation") == "", "release record operation field is empty")
    # The release must name the deployed commit and the schema in use.
    truth(re.search(r"^\d{4}-\d{2}-\d{2}T", stack.release().get("recorded_at", "")),
          "release record timestamp: %r" % stack.release())


def test_existing_installation_adoption_upgrade(suite):
    """b. Legacy AutoMigrate database -> roles + adopt -> update.sh."""
    stack = suite.stack("existing_installation_adoption_upgrade")
    stack.compose_ok("up", "-d", "db", timeout=DEPLOY_TIMEOUT)
    wait_until("legacy database readiness", stack.db_healthy, HEALTH_TIMEOUT, interval=2)

    baseline_path = os.path.join(stack.repo, migration_path(1, "baseline"))
    with open(baseline_path, "r", encoding="utf-8") as handle:
        baseline = handle.read()
    expect_ok(stack.psql(baseline), "applying the AutoMigrate baseline as bootstrap admin failed")
    # Legacy installations had no schema_migrations table at all.
    equal(stack.query_one(
        "SELECT to_regclass('public.schema_migrations') IS NOT NULL"), "f", "legacy database must not have history")
    stack.seed_users(4, "legacy")
    stack.seed_profile()
    legacy_count = stack.user_count("legacy")
    equal(legacy_count, 4, "seeded legacy rows")

    # Candidate tooling: the old image predates the migrate subcommand, so build
    # the candidate application images first (the old stack's image cannot run it).
    stack.compose_ok("build", timeout=BUILD_TIMEOUT)
    stack.script("migrate.sh", "roles", timeout=OP_TIMEOUT)
    dry_adopt = stack.script("migrate.sh", "adopt", "--yes", "--dry-run", timeout=OP_TIMEOUT)
    contains(dry_adopt.out, "would verify the existing", "adopt --dry-run should describe the planned adoption")
    equal(stack.query_one("SELECT to_regclass('public.schema_migrations') IS NOT NULL"), "f",
          "adopt --dry-run must not stamp migration history")
    adopt = stack.script("migrate.sh", "adopt", "--yes", timeout=OP_TIMEOUT)
    contains(adopt.out, "adopted_version=1", "adopt should stamp the baseline")
    required = assert_schema_current(stack)
    assert_history_count(stack, required)
    equal(stack.user_count("legacy"), legacy_count, "adoption preserved legacy rows")
    equal(stack.query_int(
        "SELECT count(*) FROM training_profiles WHERE user_id IN "
        "(SELECT id FROM users WHERE username LIKE 'legacy-%')"), 1, "adoption preserved profile rows")
    # Adoption creates/refreshes the least-privilege roles.
    equal(stack.query_one(
        "SELECT rolsuper FROM pg_roles WHERE rolname=%s" % sql_literal(stack.secrets["APP_DB_USER"])),
        "f", "runtime role must not be superuser")
    equal(stack.query_one(
        "SELECT rolcanlogin FROM pg_roles WHERE rolname=%s" % sql_literal(stack.secrets["DB_MIGRATION_USER"])),
        "t", "migration role should be able to log in")

    # A pre-simplification installation has a recorded release; fixture it so the
    # update operates on the state the documented runbook describes.
    with open(stack.release_path, "w", encoding="utf-8") as handle:
        handle.write(
            "version=1\nrevision=%s\nenvironment=test\nschema_version=%d\noperation=manual\n"
            "recorded_at=%s\n" % (stack.base(), required, time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())))
    os.chmod(stack.release_path, 0o600)
    stack.compose_ok("up", "-d", "--no-build", timeout=DEPLOY_TIMEOUT)
    stack.wait_ready()

    upgrade_sha = stack.variant_commit(
        {"backend/deployment-marker.txt": "adoption upgrade target\n"}, "upgrade target", "upgrade")
    update = stack.script("update.sh", "--ref", upgrade_sha, "--timeout", str(HEALTH_TIMEOUT),
                          "--yes", timeout=DEPLOY_TIMEOUT)
    contains(update.out, "update complete", "update should complete")
    equal(stack.head(), upgrade_sha, "update should leave the checkout at the target revision")
    stack.wait_ready()
    assert_release(stack, revision=upgrade_sha, schema_version=assert_schema_current(stack))
    equal(stack.user_count("legacy"), legacy_count, "update preserved adopted legacy rows")
    equal(stack.status(), 0, 'status.sh should report ready after the adoption upgrade')
    truth(not stack.pending_operation(), "update left a pending operation")
    equal(stack.operation().get("phase"), "complete", "update operation phase")
    truth(os.path.isfile(stack.operation().get("backup", "")), "update pinned pre-update backup missing")
    equal(stack.validate_backup(stack.operation()["backup"])["revision"], stack.base(),
          "pre-update backup must identify the deployed release")
    pinned = [name for name in os.listdir(stack.pinned_dir)] if os.path.isdir(stack.pinned_dir) else []
    truth(pinned, "update should keep a pinned pre-update backup")


def test_wrong_target_refusal(suite):
    """c. Environment, path and running-container target mismatches are refused."""
    stack = suite.stack("wrong_target_refusal")
    wrong_env = stack.script("backup.sh", "--dry-run", expect=1, timeout=SHORT_TIMEOUT,
                             extra_env={"MORSEWELL_EXPECT_ENV": "production"})
    contains(wrong_env.out, "does not match the enrolled environment",
             "MORSEWELL_EXPECT_ENV mismatch must be refused")
    assert_no_change_markers(stack, "wrong environment refusal changed state")

    stack.write_manifest(repository="/opt/not-this-checkout")
    wrong_repo = stack.script("backup.sh", "--dry-run", expect=1, timeout=SHORT_TIMEOUT)
    contains(wrong_repo.out, "does not match the enrolled repository",
             "enrollment repository mismatch must be refused")
    assert_no_change_markers(stack, "repository mismatch refusal changed state")
    truth(not os.path.isdir(stack.data_path), "wrong-target refusal must not create the data directory")
    stack.write_manifest()

    # A .env that points Compose somewhere else is a target change.
    env_text = open(stack.env_path, encoding="utf-8").read()
    other_data = os.path.join(stack.dir, "other-postgres")
    os.makedirs(other_data, exist_ok=True)
    with open(stack.env_path, "w", encoding="utf-8") as handle:
        handle.write(re.sub(r"^POSTGRES_DATA_PATH=.*$", "POSTGRES_DATA_PATH=" + other_data,
                            env_text, flags=re.MULTILINE))
    wrong_path = stack.script("backup.sh", "--dry-run", expect=1, timeout=SHORT_TIMEOUT)
    contains(wrong_path.out, "not the enrolled data path", "a different POSTGRES_DATA_PATH must be refused")
    with open(stack.env_path, "w", encoding="utf-8") as handle:
        handle.write(env_text)

    # Managed operations use exactly the repository Compose file. A root
    # override would make the rendered target unpredictable, so it is refused.
    override = os.path.join(stack.repo, "docker-compose.override.yaml")
    with open(override, "w", encoding="utf-8") as handle:
        handle.write("services:\n  db:\n    volumes: []\n")
    try:
        unsupported = stack.script("backup.sh", "--dry-run", expect=1, timeout=SHORT_TIMEOUT)
        contains(unsupported.out, "not supported by managed operations",
                 "a root Compose override must be refused")
    finally:
        os.remove(override)

    # The running container is authoritative: a PGDATA redirected outside the
    # enrolled bind is refused before the operation proceeds.
    redirected = os.path.join(stack.dir, "redirected-pgdata")
    os.makedirs(redirected, exist_ok=True)
    fake_db = stack.project + "-fake-db"
    run_cmd(["docker", "rm", "-f", fake_db], timeout=SHORT_TIMEOUT)
    fake = run_cmd(
        ["docker", "run", "-d", "--name", fake_db,
         "--label", "com.docker.compose.project=" + stack.project,
         "--label", "com.docker.compose.service=db",
         "--label", "com.docker.compose.oneoff=False",
         "--label", "com.docker.compose.container-number=1",
         "--label", "com.docker.compose.version=5.1.4",
         "--label", "com.docker.compose.project.config_files=" + os.path.join(stack.repo, "docker-compose.yaml"),
         "--label", "com.docker.compose.project.working_dir=" + stack.repo,
         "--label", "com.docker.compose.project.environment_file=" + stack.env_path,
         "--label", "com.docker.compose.config-hash=probe",
         "--label", "com.docker.compose.image=probe",
         "--entrypoint", "/bin/sh",
         "-e", "PGDATA=/redirected/pgdata",
         "-e", "POSTGRES_USER=" + stack.secrets["POSTGRES_USER"],
         "-e", "POSTGRES_PASSWORD=" + stack.secrets["POSTGRES_PASSWORD"],
         "-e", "POSTGRES_DB=" + stack.secrets["POSTGRES_DB"],
         "-v", stack.data_path + ":/var/lib/postgresql",
         "-v", redirected + ":/redirected/pgdata",
         "postgres:18.7-alpine3.24", "-c", "sleep 120"],
        timeout=SHORT_TIMEOUT)
    try:
        expect_ok(fake, "the disposable running database should start")
        wrong_running = stack.script("backup.sh", "--dry-run", expect=1, timeout=SHORT_TIMEOUT)
        contains(wrong_running.out, "running database PGDATA",
                 "a running database with redirected PGDATA must be refused")
        truth(not stack.pending_operation(), "running-target refusal must not record an operation")
    finally:
        run_cmd(["docker", "rm", "-f", fake_db], timeout=SHORT_TIMEOUT)


def test_concurrent_operation_refusal(suite):
    """d. One deployment-scoped lock refuses every concurrent mutating command."""
    stack = suite.stack("concurrent_operation_refusal")
    lock_path = stack.lock_path()
    truth(lock_path == stack.data_path + ".lock",
          "the lock must be derived from the enrolled data path, not the checkout")
    handle = open(lock_path, "w+")
    fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    try:
        refused = stack.script("deploy.sh", "--yes", expect=1, timeout=SHORT_TIMEOUT)
        contains(refused.out, "another operation is already running",
                 "concurrent deploy must be refused by the operation lock")
        truth(not os.path.exists(stack.operation_path), "refused operation must not write an operation record")
        stack.assert_no_project_resources("refused operation must not create containers or volumes")
        truth(not os.path.isdir(stack.data_path), "refused operation must not create the data directory")

        # A second checkout enrolled for the same data directory must share the
        # lock: the guarantee belongs to the deployment, not to a working copy.
        second_repo, second_env, _ = stack.second_checkout()
        second = run_cmd(
            [os.path.join(second_repo, "scripts", "deploy.sh"), "--yes"],
            cwd=second_repo, env=stack.env({"ENV_FILE": second_env}), timeout=SHORT_TIMEOUT,
        )
        expect_fail(second, "a second checkout must not bypass the deployment lock",
                    "another operation is already running")
        truth(not os.path.exists(os.path.join(second_repo, ".morsewell-operation.lock")),
              "the lock file must not live inside either checkout")
        stack.assert_no_project_resources("the second checkout must not create resources")
    finally:
        fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
        handle.close()
    # A second mutating command class (update) must also refuse, not just deploy.
    handle = open(lock_path, "w+")
    fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    try:
        refused = stack.script("update.sh", "--ref", stack.base(), expect=1, timeout=SHORT_TIMEOUT)
        contains(refused.out, "another operation is already running", "concurrent update must be refused")
    finally:
        fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
        handle.close()
    stack.assert_no_project_resources("refused operations left project resources")


def test_invalid_config_refusal(suite):
    """e. Invalid .env is refused before any change."""
    stack = suite.stack("invalid_config_refusal")
    expect_ok(stack.script("check-env.sh", timeout=SHORT_TIMEOUT), "valid synthetic .env should be accepted")

    lines = []
    for key, _value in stack.env_lines():
        if key == "APP_DB_USER":
            lines.append("APP_DB_USER=%s" % stack.secrets["POSTGRES_USER"])
        elif key in ("CLOUDFLARED_TUNNEL_TOKEN", "JWT_SECRET"):
            lines.append(key + "=")
        else:
            lines.append("%s=%s" % (key, dict(stack.env_lines())[key]))
    with open(stack.env_path, "w", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")
    os.chmod(stack.env_path, 0o600)

    bad_env = stack.script("check-env.sh", expect=1, timeout=SHORT_TIMEOUT)
    contains(bad_env.out, "APP_DB_USER must differ from POSTGRES_USER", "check-env should reject the admin runtime role")
    deploy = stack.script("deploy.sh", "--yes", expect=1, timeout=SHORT_TIMEOUT)
    contains(deploy.out, "fix the problems above", "deploy should refuse an invalid .env")
    with open(stack.env_path, encoding="utf-8") as handle:
        truth(handle.read().splitlines() == lines, "invalid install must not save a generated JWT")
    assert_no_change_markers(stack, "invalid .env refusal changed state")


def test_failed_deploy_preserves_database(suite):
    """f. A failing image build leaves the previous services and data untouched."""
    stack = suite.stack("failed_deploy_preserves_database").deploy()
    stack.seed_users(3, "preserve")
    released = assert_release(stack, revision=stack.head(), schema_version=assert_schema_current(stack))
    backup_count = len(stack.list_backups())
    container_ids = {service: stack.container_id(service) for service in ("db", "backend", "frontend")}

    dockerfile = os.path.join(stack.repo, "backend", "Dockerfile")
    with open(dockerfile, "r", encoding="utf-8") as handle:
        broken = handle.read() + "\nCOPY this-path-does-not-exist /broken-copy\n"
    bad_sha = stack.variant_commit({"backend/Dockerfile": broken}, "broken image build", "broken-build")

    update = stack.script("update.sh", "--ref", bad_sha, "--timeout", str(HEALTH_TIMEOUT),
                          "--yes", expect=1, timeout=BUILD_TIMEOUT)
    contains(update.out, "image build failed", "update should report the failed image build")
    equal(stack.head(), bad_sha, "failed update leaves the target checkout in place for inspection")
    stack.wait_ready()
    assert_release(stack, revision=released["revision"], schema_version=released["schema_version"])
    equal(stack.user_count("preserve"), 3, "failed update must preserve database rows")
    equal(len(stack.list_backups()), backup_count, "failed build must not publish a backup")
    equal(stack.operation().get("phase"), "preparing", "failed update should leave the operation record pending")
    for service, container in container_ids.items():
        equal(stack.container_id(service), container, "%s container must not be replaced by a failed update" % service)
    recovered = stack.script("recover.sh", timeout=SHORT_TIMEOUT)
    contains(recovered.out, "stopped before service replacement",
             "recover should report the interrupted update and manual steps")
    stack.git_ok("checkout", "-q", "main")
    stack.build("backend")
    stack.script("recover.sh", "--abort", timeout=SHORT_TIMEOUT)
    equal(stack.status(), 0, 'status.sh should report ready after manual recovery')


def test_transactional_migration_failure(suite):
    """g. A malformed migration rolls back; a later valid migration applies."""
    stack = suite.stack("transactional_migration_failure").deploy()
    stack.seed_users(2, "txn")
    base_version = assert_schema_current(stack)

    bad_path = migration_path(base_version + 1, "bad_statement")
    bad_sha = stack.variant_commit(
        {bad_path:
         "CREATE TABLE it_transaction_partial (id integer);\nSELECT no_such_function_here();\n"},
        "malformed migration", "bad-migration")
    stack.git_ok("checkout", "-q", "--detach", bad_sha)
    stack.build("backend")
    failed = stack.script("migrate.sh", "up", expect=1, timeout=OP_TIMEOUT)
    contains(failed.out, Path(bad_path).stem, "the failing migration should be named in the error")
    assert_database_version(stack, base_version, "failed migration must not change the applied schema version")
    equal(stack.query_one("SELECT to_regclass('public.it_transaction_partial') IS NOT NULL"), "f",
          "failed migration must not leave partial objects")
    assert_history_count(stack, base_version)
    equal(stack.user_count("txn"), 2, "failed migration must preserve data")
    equal(stack.container_running("backend"), False,
          "failed schema migration must leave application writers stopped")

    # The update path must report the same stopped-writer/partial-migration
    # state rather than claiming the previous stack is still running.
    stack.reset_to_base()
    update_failed = stack.script("update.sh", "--ref", bad_sha, expect=1,
                                 timeout=DEPLOY_TIMEOUT)
    contains(update_failed.out, "application writers remain stopped",
             "update must report that writers remain stopped after migration failure")
    contains(update_failed.out, "earlier migrations may already have committed",
             "update must not claim the database is unchanged")
    contains(update_failed.out, Path(bad_path).stem,
             "update must preserve the original migration error")
    equal(stack.container_running("backend"), False,
          "failed update migration must leave application writers stopped")
    equal(stack.user_count("txn"), 2, "failed update migration must preserve data")
    assert_database_version(stack, base_version, "failed update migration must not advance the schema")
    stack.script("recover.sh", "--abort", timeout=SHORT_TIMEOUT)

    stack.reset_to_base()
    good_sha = stack.variant_commit(
        {migration_path(base_version + 1, "good_schema"):
         "CREATE TABLE it_transaction_committed (id integer PRIMARY KEY);\n"},
        "valid migration", "good-migration")
    stack.git_ok("checkout", "-q", "--detach", good_sha)
    stack.build("backend")
    dry_up = stack.script("migrate.sh", "up", "--dry-run", timeout=OP_TIMEOUT)
    contains(dry_up.out, "would apply pending migrations", "migrate up --dry-run should report the plan")
    assert_database_version(stack, base_version, "migrate up --dry-run must not apply migrations")
    equal(stack.query_one("SELECT to_regclass('public.it_transaction_committed') IS NOT NULL"), "f",
          "migrate up --dry-run must not create schema objects")
    stack.script("migrate.sh", "up", expect=0, timeout=OP_TIMEOUT)
    assert_schema_current(stack, expected_version=base_version + 1)
    equal(stack.query_one("SELECT to_regclass('public.it_transaction_committed') IS NOT NULL"), "t",
          "valid migration should create its object")
    assert_history_count(stack, base_version + 1)
    expect_ok(stack.compose_verify(), "application verify should accept the valid migration")
    expect_ok(stack.script("migrate.sh", "verify", timeout=SHORT_TIMEOUT),
              "migrate.sh verify should accept the valid migration")


def test_interrupted_migration_and_recovery(suite):
    """h. Interrupted migration rolls back; recover.sh resolves an interrupted update."""
    stack = suite.stack("interrupted_migration_and_recovery").deploy()
    stack.seed_users(2, "interrupt")
    base_version = assert_schema_current(stack)

    # -- h1: kill a migration that is sleeping inside its transaction ----------
    slow_sha = stack.variant_commit(
        {migration_path(base_version + 1, "slow_step"):
         "CREATE TABLE it_interrupted_migration (id integer);\nSELECT pg_sleep(300);\n"},
        "sleeping migration", "slow-migration")
    stack.git_ok("checkout", "-q", "--detach", slow_sha)
    stack.build("backend")
    migration = stack.script_async("migrate.sh", "up", label="slow-migration")
    wait_until(
        "the sleeping migration to run",
        lambda: stack.query_one(
            "SELECT pid FROM pg_stat_activity WHERE query LIKE '%%pg_sleep(300)%%' AND pid <> pg_backend_pid()",
            db="postgres"),
        timeout=180,
    )
    stack.psql_ok(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
        "WHERE query LIKE '%%pg_sleep(300)%%' AND pid <> pg_backend_pid()", db="postgres")
    code = migration.wait(180)
    truth(code != 0, "interrupted migration should exit non-zero (got %s)\n%s" % (code, tail(migration.output(), 40)))
    migration.close()
    assert_database_version(stack, base_version, "interrupted migration must not change the applied schema version")
    assert_history_count(stack, base_version)
    equal(stack.query_one("SELECT to_regclass('public.it_interrupted_migration') IS NOT NULL"), "f",
          "interrupted migration must not leave partial objects")
    equal(stack.user_count("interrupt"), 2, "interrupted migration must preserve data")
    equal(stack.container_running("backend"), False,
          "failed schema migration must leave application writers stopped")
    # The failed migration did not change the schema. Return to the deployed
    # checkout, rebuild its compatible backend image, and restart writers
    # manually before exercising the next interruption.
    stack.git_ok("checkout", "-q", "main")
    stack.build("backend")
    stack.compose_ok("up", "-d", "--no-build", timeout=DEPLOY_TIMEOUT)
    stack.wait_ready()

    # -- h2: kill update.sh while the operation record exists ------------------
    # Return to the deployed revision and restore the project's image tag: the
    # interrupted migration built a candidate image (requiring the unapplied
    # migration) and tagged it for this Compose project, exactly as an operator
    # would have to do after abandoning that candidate.
    stack.git_ok("checkout", "-q", "main")
    stack.build("backend")
    dockerfile = os.path.join(stack.repo, "backend", "Dockerfile")
    with open(dockerfile, "r", encoding="utf-8") as handle:
        slow_dockerfile = handle.read().replace(
            "COPY --from=builder /out/morsewell /app/morsewell",
            "RUN sleep 300\nCOPY --from=builder /out/morsewell /app/morsewell")
    slow_build_sha = stack.variant_commit(
        {"backend/Dockerfile": slow_dockerfile}, "slow image build", "slow-build")
    released = assert_release(stack, revision=stack.base(), schema_version=base_version)
    container_ids = {service: stack.container_id(service) for service in ("db", "backend", "frontend")}

    update = stack.script_async("update.sh", "--ref", slow_build_sha, "--timeout", str(HEALTH_TIMEOUT),
                                "--yes", label="interrupted-update")
    stack.wait_operation_phase("preparing", timeout=180)
    time.sleep(0.5)
    update.kill_group()
    update.wait(60)
    update.close()
    equal(stack.head(), slow_build_sha, "the interrupted update should leave the target checkout in place")
    equal(stack.operation().get("phase"), "preparing", "operation record should remain pending at phase preparing")
    stack.wait_ready()
    for service, container in container_ids.items():
        equal(stack.container_id(service), container,
              "%s container must not be replaced by the interrupted update" % service)

    recover = stack.script("recover.sh", timeout=OP_TIMEOUT)
    contains(recover.out, "stopped before service replacement",
             "recover should report the interrupted update and manual steps")
    equal(stack.head(), slow_build_sha, "recovery must not change the checkout automatically")
    equal(stack.operation().get("phase"), "preparing", "recovery must preserve the operation record")
    equal(stack.user_count("interrupt"), 2, "recovery must not touch data")
    stack.git_ok("checkout", "-q", "main")
    stack.build("backend")
    stack.script("recover.sh", "--abort", timeout=SHORT_TIMEOUT)
    assert_release(stack, revision=released["revision"], schema_version=released["schema_version"])
    wait_until("the recovered stack to report ready",
               lambda: stack.script("status.sh", expect=None, timeout=SHORT_TIMEOUT).code == 0,
               timeout=120, interval=2)
    equal(stack.status(), 0, 'status.sh should report ready after manual recovery')

    # -- h3: kill an update after one of several migrations committed ----------
    # The database is then partially advanced; recovery must not claim the old
    # release is usable or restore its checkout implicitly.
    base_version = assert_schema_current(stack)
    stack.psql_ok("CREATE TABLE it_slow_gate (id integer)")
    multi_sha = stack.variant_commit(
        {
            migration_path(base_version + 1, "first_step"):
                "CREATE TABLE it_interrupted_first (id integer);\n",
            migration_path(base_version + 2, "second_step"):
                "CREATE TABLE it_interrupted_second (id integer);\n"
                "SELECT pg_sleep(300) WHERE to_regclass('public.it_slow_gate') IS NOT NULL;\n",
        },
        "multi-step migration", "multi-migration")
    interrupted = stack.script_async("update.sh", "--ref", multi_sha, "--timeout", str(HEALTH_TIMEOUT),
                                     "--yes", label="multi-migration-update")
    stack.wait_operation_phase("prepared", timeout=BUILD_TIMEOUT)
    deadline = time.monotonic() + BUILD_TIMEOUT
    while time.monotonic() < deadline:
        phase = stack.operation().get("phase")
        if phase in ("aborted", "failed", "complete"):
            raise TestFailure("the update left phase %s before the second migration blocked; see the scenario log" % phase)
        if stack.query_one(
            "SELECT pid FROM pg_stat_activity WHERE query LIKE '%%pg_sleep(300)%%' AND pid <> pg_backend_pid()",
            db="postgres",
        ):
            break
        time.sleep(0.2)
    else:
        raise TestFailure("timed out waiting for the second migration's blocking statement")
    interrupted.kill_group()
    interrupted.wait(120)
    interrupted.close()
    stack.psql_ok(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
        "WHERE query LIKE '%%pg_sleep(300)%%' AND pid <> pg_backend_pid()", db="postgres")
    assert_database_version(stack, base_version + 1,
                            "the first of several migrations should have committed before the kill")
    equal(stack.operation().get("phase"), "prepared", "multi-migration interruption phase")
    equal(stack.head(), multi_sha, "the interrupted update should leave the target checkout in place")
    assert_release(stack, revision=stack.base(), schema_version=base_version)

    recover = stack.script("recover.sh", timeout=OP_TIMEOUT)
    contains(recover.out, "stopped before service replacement",
             "recovery must report the interrupted update")
    contains(recover.out, "Complete the target through the ordinary update path",
             "recovery must explain manual completion when migrations advanced")
    abort_pos = recover.out.index("scripts/recover.sh --abort")
    update_pos = recover.out.index("scripts/update.sh")
    truth(abort_pos < update_pos, "recover must print --abort before the update command")
    truth(stack.pending_operation(), "recovery must preserve the operation record")
    equal(stack.head(), multi_sha, "recovery must not change the target checkout")
    equal(stack.operation().get("phase"), "prepared", "recovery must leave the recorded phase intact")
    equal(stack.user_count("interrupt"), 2, "recovery must not change data")

    # Complete manually through the ordinary update path. First resolve the
    # record, remove the test gate, then run update against the same target.
    stack.script("recover.sh", "--abort", timeout=SHORT_TIMEOUT)
    stack.psql_ok("DROP TABLE it_slow_gate")
    forward = stack.script("update.sh", "--ref", multi_sha, "--timeout", str(HEALTH_TIMEOUT),
                           "--yes", timeout=DEPLOY_TIMEOUT)
    contains(forward.out, "update complete", "manual update should complete the target")
    assert_schema_current(stack, expected_version=base_version + 2)
    equal(stack.query_one("SELECT to_regclass('public.it_interrupted_first') IS NOT NULL"), "t",
          "completion should keep the committed first migration")
    equal(stack.query_one("SELECT to_regclass('public.it_interrupted_second') IS NOT NULL"), "t",
          "completion should apply the remaining migration")
    assert_release(stack, revision=multi_sha, schema_version=base_version + 2)
    equal(stack.user_count("interrupt"), 2, "completion must preserve data")
    wait_until("the completed stack to report ready",
               lambda: stack.script("status.sh", expect=None, timeout=SHORT_TIMEOUT).code == 0,
               timeout=120, interval=2)
    equal(stack.status(), 0, "status.sh should report ready after manual completion")
    truth(not stack.pending_operation(), "completion should finish the operation record")


def test_startup_without_schema_mutation(suite):
    """i. verify/serve refuse a damaged or history-less database and change nothing."""
    stack = suite.stack("startup_without_schema_mutation").deploy()
    stack.seed_users(2, "startup")
    base_version = assert_schema_current(stack)
    assert_history_count(stack, base_version)

    stack.psql_ok("DROP INDEX idx_users_deleted_at")
    verify = stack.compose_verify(expect=1)
    contains(verify.out, "missing index", "runtime verify should refuse a dropped required index")
    serve = stack.compose_serve(expect=1)
    truth(serve.code != 0, "serve should refuse to start on an incompatible schema")
    contains(serve.out, "schema verification failed", "serve should log the verification failure")
    equal(stack.query_one("SELECT to_regclass('public.idx_users_deleted_at') IS NOT NULL"), "f",
          "refused startup must not recreate the missing index")
    assert_history_count(stack, base_version)
    equal(stack.user_count("startup"), 2, "refused startup must not modify data")

    fresh_db = "no_history_check"
    stack.create_database(fresh_db)
    historyless_verify = stack.compose_verify(expect=1, db=fresh_db)
    contains(historyless_verify.out, "schema_migrations table is missing",
             "verify should refuse a database without migration history")
    historyless_serve = stack.compose_serve(expect=1, db=fresh_db)
    contains(historyless_serve.out, "schema_migrations table is missing", "serve should refuse a history-less database")
    equal(stack.query_int(
        "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'", db=fresh_db), 0,
        "refused startup must not create objects in a history-less database")
    equal(stack.query_one("SELECT to_regclass('public.schema_migrations') IS NOT NULL", db=fresh_db), "f",
          "refused startup must not create schema_migrations")


def test_backup_during_writes(suite):
    """j. backup.sh publishes a consistent archive while the database is written to."""
    stack = suite.stack("backup_during_writes").deploy()
    stack.seed_users(1, "jseed")
    app_user = stack.secrets["APP_DB_USER"]
    app_password = stack.secrets["APP_DB_PASSWORD"]
    db_name = stack.secrets["POSTGRES_DB"]

    writer_command = stack.compose_args() + [
        "exec", "-T", "-e", "PGPASSWORD=%s" % app_password, "db", "sh", "-c",
        "psql -v ON_ERROR_STOP=1 -q -tA -h 127.0.0.1 -U %s -d %s" % (
            shlex.quote(app_user), shlex.quote(db_name)),
    ]
    writer = subprocess.Popen(
        writer_command, cwd=stack.repo, env=stack.env(), stdin=subprocess.PIPE,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1,
    )
    stop = threading.Event()
    written = {"last": 0}

    def write_loop():
        sequence = 0
        try:
            while not stop.is_set() and sequence < 4000:
                sequence += 1
                writer.stdin.write(
                    "INSERT INTO users (id, created_at, updated_at, username, email, password) "
                    "VALUES (gen_random_uuid(), now(), now(), %s, %s, 'writer');\n"
                    % (sql_literal("jwrite-%05d" % sequence), sql_literal("jwrite-%05d@example.invalid" % sequence)))
                writer.stdin.flush()
                written["last"] = sequence
                time.sleep(0.004)
        except (BrokenPipeError, ValueError):
            pass

    thread = threading.Thread(target=write_loop, daemon=True)
    thread.start()
    try:
        wait_until("the concurrent writer to commit rows",
                   lambda: stack.user_count("jwrite") >= 40, timeout=120)
        before = stack.user_count("jwrite")
        archive = stack.backup()
        after = stack.user_count("jwrite")
        truth(after >= before, "row count went backwards during backup")
        truth(after > before, "the writer did not commit rows while the backup was running (before=%d after=%d)"
              % (before, after))
    finally:
        stop.set()
        thread.join(timeout=60)
        try:
            writer.stdin.close()
        except (BrokenPipeError, ValueError):
            pass
        try:
            writer.wait(timeout=60)
        except subprocess.TimeoutExpired:
            writer.kill()

    manifest = stack.validate_backup(archive)
    restored_db = "wj_snapshot_check"
    stack.restore_archive_into(archive, restored_db)
    rows = stack.query_one(
        "SELECT count(*) || ':' || coalesce(max(split_part(username, '-', 2)::int), 0) "
        "FROM users WHERE username LIKE 'jwrite-%'", db=restored_db)
    count_text, max_text = rows.split(":", 1)
    truth(count_text.isdigit() and max_text.isdigit(), "could not inspect the restored snapshot: %r" % rows)
    snapshot_count, snapshot_max = int(count_text), int(max_text)
    equal(snapshot_count, snapshot_max,
          "a consistent snapshot has no gaps (count=%d max=%d)" % (snapshot_count, snapshot_max))
    truth(snapshot_max >= before,
          "restored snapshot is missing rows committed before the backup (snapshot max=%d, before=%d)"
          % (snapshot_max, before))
    truth(snapshot_max <= after, "restored snapshot contains rows written after the dump finished")
    truth(re.search(r"^\d{4}-\d{2}-\d{2}T", manifest.get("recovery_point", "")),
          "manifest records a recovery point")
    contains(stack.last_backup_result.out, "recovery point " + manifest["recovery_point"],
             "backup.sh should display the recovery point it recorded, not the dump completion time")
    stack.drop_database(restored_db)


def test_corrupted_backup_rejection(suite):
    """k. Corrupted, truncated and tampered backups are refused before any DB is created."""
    stack = suite.stack("corrupted_backup_rejection").deploy()
    stack.seed_users(2, "corrupt")
    good = stack.backup()
    good_manifest = good[: -len(".sql.gz")] + ".json"
    variants = os.path.join(stack.dir, "bad-backups")
    os.makedirs(variants)

    with open(good, "rb") as handle:
        payload = handle.read()

    with open(good_manifest, "r", encoding="utf-8") as handle:
        manifest_text = handle.read()

    def manifest_for_archive(archive, text):
        # The manifest's archive field must name the variant, otherwise the
        # archive-name check (correctly) fires before the checksum check.
        text, replaced = re.subn(
            r'("archive":")[^"]*"', r'\g<1>' + os.path.basename(archive) + '"', text)
        truth(replaced == 1, "fixture could not point the manifest at %s" % archive)
        with open(archive[: -len(".sql.gz")] + ".json", "w", encoding="utf-8") as handle:
            handle.write(text)

    corrupt = os.path.join(variants, "morsewell_corrupt.sql.gz")
    flipped = bytearray(payload)
    flipped[len(flipped) // 2] ^= 0xFF
    with open(corrupt, "wb") as handle:
        handle.write(flipped)
    manifest_for_archive(corrupt, manifest_text)

    truncated = os.path.join(variants, "morsewell_truncated.sql.gz")
    with open(truncated, "wb") as handle:
        handle.write(payload[: len(payload) // 2])
    manifest_for_archive(truncated, manifest_text)

    tampered = os.path.join(variants, "morsewell_tampered.sql.gz")
    shutil.copy(good, tampered)
    # Keep the production manifest layout; only the recorded checksum is tampered with.
    tampered_text, replaced = re.subn(r'("sha256":")[0-9a-f]{64}"', r'\g<1>' + "0" * 64 + '"', manifest_text)
    truth(replaced == 1, "fixture could not tamper with the manifest checksum")
    manifest_for_archive(tampered, tampered_text)
    tampered_manifest = tampered[: -len(".sql.gz")] + ".json"

    no_manifest = os.path.join(variants, "morsewell_no_manifest.sql.gz")
    shutil.copy(good, no_manifest)
    os.chmod(no_manifest, 0o600)

    foreign = os.path.join(variants, "morsewell_foreign.sql.gz")
    shutil.copy(good, foreign)
    foreign_text = manifest_text.replace('"environment":"test"', '"environment":"production"')
    truth(foreign_text != manifest_text, "fixture could not change the manifest environment")
    manifest_for_archive(foreign, foreign_text)

    for path in (corrupt, truncated, tampered, tampered_manifest):
        if path.endswith(".json") or "no_manifest" in path:
            continue
        os.chmod(path, 0o600)
    for path in (corrupt, truncated, tampered):
        os.chmod(path[: -len(".sql.gz")] + ".json", 0o600)

    databases_before = stack.query_lines("SELECT datname FROM pg_database ORDER BY datname", db="postgres")
    cases = [
        (corrupt, "checksum mismatch", "corrupted archive"),
        (truncated, "checksum mismatch", "truncated archive"),
        (tampered, "checksum mismatch", "tampered manifest checksum"),
    ]
    for path, needle, label in cases:
        refused = stack.script("restore.sh", "--file", path, "--yes", expect=1, timeout=OP_TIMEOUT)
        contains(refused.out, needle, "%s must be refused" % label)
        truth(not stack.pending_operation(), "%s refusal must not record a pending operation" % label)
        equal(stack.query_lines("SELECT datname FROM pg_database ORDER BY datname", db="postgres"),
              databases_before, "%s refusal must not create or drop databases" % label)
    unverified = stack.script("restore.sh", "--file", no_manifest, "--check", "--yes",
                              expect=1, timeout=OP_TIMEOUT)
    contains(unverified.out, "normal restores require a manifest",
             "a historical archive without a manifest must require explicit authorization")
    foreign_refused = stack.script("restore.sh", "--file", foreign, "--check", "--yes",
                                   expect=1, timeout=OP_TIMEOUT)
    contains(foreign_refused.out, "belongs to production",
             "a cross-environment archive must require explicit authorization")
    missing = stack.script("restore.sh", "--file", "/tmp/morsewell-missing-backup.sql.gz",
                           "--check", "--yes", expect=1, timeout=SHORT_TIMEOUT)
    contains(missing.out, "cannot find backup '/tmp/morsewell-missing-backup.sql.gz'",
             "a missing backup refusal must keep the requested path in the diagnostic")
    equal(stack.databases_like("%_restore_%"), [], "no staging database should exist after refusals")
    equal(stack.status(), 0, "the live deployment must remain healthy")
    equal(stack.user_count("corrupt"), 2, "refusals must not modify data")

    for path, label in ((no_manifest, "historical"), (foreign, "cross-environment")):
        rehearsal = stack.script("restore.sh", "--file", path, "--unverified", "--check", "--yes",
                                 timeout=DEPLOY_TIMEOUT)
        contains(rehearsal.out, "restore rehearsal passed",
                 "explicit authorization should rehearse a %s archive" % label)
        equal(stack.databases_like("%_restore_%"), [],
              "the %s rehearsal should remove its staging database" % label)
    equal(stack.user_count("corrupt"), 2, "unverified rehearsals must not modify live data")

def test_restore_separate_database_and_update_after(suite):
    """l. Restore into a separate database, cut over, then update and back up."""
    stack = suite.stack("restore_separate_database_and_update_after").deploy()
    stack.seed_users(5, "restore")
    archive = stack.backup()
    stack.seed_users(2, "late")
    equal(stack.user_count("restore"), 5, "seed rows before backup")
    equal(stack.user_count("late"), 2, "rows written after the backup")

    dry_restore = stack.script("restore.sh", archive, "--dry-run", "--yes", timeout=SHORT_TIMEOUT)
    contains(dry_restore.out, "would restore into", "restore --dry-run should describe the cutover plan")
    equal(stack.databases_like("%%_restore_%%"), [], "restore --dry-run must not create a staging database")
    truth(not stack.pending_operation(), "restore --dry-run must not write an operation record")

    # Rehearsal (--check): restore + verify into a separate database, no cutover.
    rehearsal = stack.script("restore.sh", archive, "--check", "--yes", timeout=DEPLOY_TIMEOUT)
    contains(rehearsal.out, "restore rehearsal passed", "restore --check rehearsal should verify and stop")
    equal(stack.databases_like("%%_restore_%%"), [], "rehearsal should drop its staging database")
    truth(not stack.pending_operation(), "rehearsal should not leave a pending operation")
    equal(stack.user_count("restore"), 5, "rehearsal must not touch the live data")
    equal(stack.user_count("late"), 2, "rehearsal must not touch the live data")
    stack.wait_ready()

    # The checkout can be at an unrelated revision while the deployed release
    # keeps running; the restore must record the running release, not HEAD.
    unrelated = stack.variant_commit(
        {"backend/unrelated-checkout.txt": "not deployed\n"}, "unrelated checkout", "unrelated")
    stack.git_ok("checkout", "-q", "--detach", unrelated)
    restored = stack.script("restore.sh", archive, "--yes", timeout=DEPLOY_TIMEOUT)
    contains(restored.out, "restore complete", "restore should complete")
    equal(stack.release().get("revision"), stack.base(),
          "restore must record the running release revision, not the unrelated checkout")
    stack.git_ok("checkout", "-q", "main")
    record = stack.operation()
    live_db = record.get("live_db")
    previous_db = record.get("previous_db")
    truth(live_db and previous_db, "restore operation record should name both databases: %s" % record)
    equal(record.get("phase"), "complete", "restore operation phase")
    truth(not stack.pending_operation(), "restore left a pending operation")

    stack.wait_ready()
    assert_schema_current(stack)
    equal(stack.user_count("restore"), 5, "restored live database should contain the backup rows")
    stack.seed_users(1, "postcutover")
    equal(stack.user_count("postcutover"), 1, "the restored live database should accept new writes")
    equal(stack.user_count("late"), 0, "restored live database must not contain post-backup writes")
    truth(stack.db_exists(previous_db), "previous database should be retained: %s" % previous_db)
    equal(stack.query_int("SELECT count(*) FROM users WHERE username LIKE 'late-%'", db=previous_db), 2,
          "previous database should keep the pre-restore data")
    equal(sorted(stack.databases_like("%s%%" % live_db)), sorted([live_db, previous_db]),
          "live and previous databases should be the only databases for this installation")

    # The printed cleanup command must run unchanged from outside the checkout:
    # it names the enrolled project, env file and canonical Compose file, and
    # passes the SQL as one argument. Pin the file so a stray override cannot
    # change what the operator executes.
    cleanup = [line.strip() for line in restored.out.splitlines()
               if line.strip().startswith("docker compose ") and "DROP DATABASE" in line]
    truth(len(cleanup) == 1,
          "restore should print exactly one previous-database cleanup command: %r" % cleanup)
    cleanup_command = cleanup[0]
    compose_file = os.path.join(stack.repo, BASE_COMPOSE)
    truth("--project-name %s" % stack.project in cleanup_command,
          "the printed cleanup command must name the enrolled project: %s" % cleanup_command)
    truth("--env-file %s" % stack.env_path in cleanup_command,
          "the printed cleanup command must name the enrolled env file: %s" % cleanup_command)
    truth("-f %s" % compose_file in cleanup_command,
          "the printed cleanup command must pin the canonical Compose file: %s" % cleanup_command)
    truth("'DROP DATABASE \"%s\"'" % previous_db in cleanup_command,
          "the printed cleanup command must quote the SQL as one psql argument: %s" % cleanup_command)
    override = os.path.join(stack.repo, "docker-compose.override.yaml")
    with open(override, "w", encoding="utf-8") as handle:
        handle.write(
            "services:\n"
            "  db:\n"
            "    environment:\n"
            "      MORSEWELL_OVERRIDE_GUARD: ${MORSEWELL_OVERRIDE_GUARD:?unsupported override must not load}\n"
        )
    try:
        cleaned = run_cmd(["/bin/bash", "-c", cleanup_command], cwd="/tmp", env=stack.env(),
                          timeout=OP_TIMEOUT)
        expect_ok(cleaned,
                  "the printed previous-database cleanup command must ignore an unsupported Compose override")
    finally:
        os.remove(override)
    truth(not stack.db_exists(previous_db),
          "the printed cleanup command should drop the previous database")
    equal(stack.user_count("restore"), 5,
          "dropping the previous database must not touch the restored live database")

    pre_cutover = record.get("pre_cutover_backup")
    truth(pre_cutover and os.path.isfile(pre_cutover), "pinned pre-cutover backup should be retained: %r" % pre_cutover)
    equal(os.path.dirname(pre_cutover), stack.pinned_dir, "pre-cutover backup should live in the pinned directory")
    stack.validate_backup(pre_cutover)
    equal(stack.status(), 0, 'status.sh should report ready after the restore')
    assert_release(stack, revision=stack.base(), schema_version=assert_schema_current(stack))

    # A subsequent update and backup must keep working on the restored installation.
    target_sha = stack.variant_commit(
        {"backend/post-restore-marker.txt": "post restore update\n"}, "post restore update", "post-restore")
    update = stack.script("update.sh", "--ref", target_sha, "--timeout", str(HEALTH_TIMEOUT),
                          "--yes", timeout=DEPLOY_TIMEOUT)
    contains(update.out, "update complete", "update after restore should complete")
    stack.wait_ready()
    assert_release(stack, revision=target_sha, schema_version=assert_schema_current(stack))
    equal(stack.user_count("restore"), 5, "update after restore must preserve restored rows")
    equal(stack.user_count("postcutover"), 1, "update after restore must preserve post-cutover writes")
    equal(stack.status(), 0, 'status.sh should report ready after the post-restore update')

    backups_before = len(stack.list_backups())
    stack.backup()
    equal(len(stack.list_backups()), backups_before + 1, "backup after restore should publish a new archive")
    equal(stack.status(), 0, 'status.sh should report ready after the post-restore backup')


def test_interrupted_restore_recovery(suite):
    """m. Interrupted restore (pre-cutover and during cutover) is recovered safely."""
    stack = suite.stack("interrupted_restore_recovery").deploy()
    stack.seed_users(5, "mrestore")
    archive = stack.backup()
    stack.seed_users(2, "mafter")
    base_version = assert_schema_current(stack)
    assert_release(stack, revision=stack.base(), schema_version=base_version)

    # -- m1: kill restore while it is loading the staging database -------------
    restoring = stack.script_async("restore.sh", archive, "--yes", label="restore-abort")
    stack.wait_operation_phase("restoring", timeout=OP_TIMEOUT)
    staging = wait_until(
        "the staging database to be created",
        lambda: (stack.databases_like("%%_restore_%%") or [None])[0],
        timeout=OP_TIMEOUT, interval=0.1,
    )
    restoring.kill_group()
    restoring.wait(120)
    restoring.close()
    truth(stack.pending_operation(), "the killed restore should leave a pending operation record")
    equal(stack.operation().get("phase"), "restoring", "interrupted restore phase")
    # Remove any load connection the killed client left behind so recovery can drop it.
    stack.psql_ok(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=%s AND pid <> pg_backend_pid()"
        % sql_literal(staging), db="postgres")
    recover = stack.script("recover.sh", timeout=OP_TIMEOUT)
    contains(recover.out, "stopped before cutover", "recover should report the interrupted restore")
    contains(recover.out, "writers may already be stopped", "writers stop before the pre-cutover backup")
    contains(recover.out, "FROM pg_stat_database", "staging inspection uses the database statistics view")
    equal(stack.operation().get("phase"), "restoring", "recovery must preserve the operation record")
    truth(stack.db_exists(staging), "recovery must not remove the staging database automatically")
    equal(stack.user_count("mrestore"), 5, "interrupted restore must keep the live data")
    equal(stack.user_count("mafter"), 2, "interrupted restore must keep post-backup live writes")
    stack.script("recover.sh", "--abort", timeout=SHORT_TIMEOUT)
    stack.drop_database(staging)
    equal(stack.status(), 0, 'status.sh should report ready after manual pre-cutover cleanup')

    # -- m2: kill restore around the cutover renames ---------------------------
    second = stack.script_async("restore.sh", archive, "--yes", label="restore-cutover")
    stack.wait_operation_phase("cutover", timeout=OP_TIMEOUT)
    truth(not stack.container_running("backend"),
          "the cutover must fence the application writers before renaming databases")
    second.kill_group(signal.SIGSTOP)
    time.sleep(0.5)
    record = stack.operation()
    live_db = record["live_db"]
    previous_db = record["previous_db"]
    restore_db = record["restore_db"]
    for _ in range(200):
        if stack.db_exists(previous_db):
            break
        time.sleep(0.05)
    if not stack.db_exists(previous_db):
        # The kill landed before the first rename; create the exact mid-cutover
        # state the documented recovery completes (first rename applied, record
        # still at phase cutover) so the completion path is deterministic.
        killed_ok = stack.psql('ALTER DATABASE "%s" RENAME TO "%s"' % (live_db, previous_db),
                               db="postgres")
        expect_ok(killed_ok, "fixture rename to the mid-cutover state failed")
    second.kill_group()
    second.wait(120)
    second.close()
    truth(stack.pending_operation(), "the killed cutover restore should leave a pending operation record")

    recover = stack.script("recover.sh", timeout=OP_TIMEOUT)
    contains(recover.out, "database cutover was interrupted",
             "recover should report the interrupted cutover and manual database names")
    contains(recover.out, "Application writers may already be stopped",
             "recover should explain that writers may be stopped")
    abort_pos = recover.out.index("scripts/recover.sh --abort")
    start_pos = recover.out.index("docker compose up -d --no-build")
    truth(abort_pos < start_pos, "recover must print --abort before the recovery command")
    truth(stack.pending_operation(), "recovery must preserve the cutover record")
    truth(stack.db_exists(previous_db), "the previous database should be retained")
    equal(stack.query_int("SELECT count(*) FROM users WHERE username LIKE 'mafter-%'", db=previous_db), 2,
          "the previous database should keep the pre-cutover data")

    # Execute the printed order: inspect, clear the record, then complete the
    # rename and start the services manually.
    stack.script("recover.sh", "--abort", timeout=SHORT_TIMEOUT)
    if not stack.db_exists(live_db):
        stack.psql_ok('ALTER DATABASE "%s" RENAME TO "%s"' % (restore_db, live_db), db="postgres")
    stack.compose_ok("up", "-d", "--no-build", timeout=DEPLOY_TIMEOUT)
    stack.wait_ready()
    # pgAdmin's HTTP endpoint can answer while its Docker health check is still
    # starting; status deliberately requires healthy.
    wait_until("the manually restored stack to become fully healthy",
               lambda: stack.script("status.sh", expect=None, timeout=SHORT_TIMEOUT).code == 0,
               timeout=120, interval=2)
    equal(stack.user_count("mrestore"), 5, "manual recovery should expose the restored rows")
    equal(stack.user_count("mafter"), 0, "manual recovery should use the restored snapshot")
    equal(sorted(stack.databases_like("%s%%" % live_db)), sorted([live_db, previous_db]),
          "manual recovery should retain exactly the live and previous databases")
    equal(stack.status(), 0, 'status.sh should report ready after manual cutover recovery')
    assert_release(stack, revision=stack.base(), schema_version=assert_schema_current(stack))

    # A restore that reaches activation and then fails is recorded as
    # restore:replacing/failed. Recovery must handle both phases explicitly and
    # print the same inspect -> clear -> recover ordering without changing data.
    for phase in ("replacing", "failed"):
        fake_record = {
            "version": "1",
            "operation": "restore",
            "phase": phase,
            "from_revision": stack.base(),
            "to_revision": stack.base(),
            "started_at": "2026-01-01T00:00:00Z",
            "pid": "1",
            "live_db": live_db,
            "restore_db": restore_db,
            "previous_db": previous_db,
            "recovery_point": "2026-01-01T00:00:00Z",
            "archive": "fixture.sql.gz",
        }
        with open(stack.operation_path, "w", encoding="utf-8") as handle:
            handle.write("".join("%s=%s\n" % (key, value) for key, value in fake_record.items()))
        os.chmod(stack.operation_path, 0o600)
        post_cutover = stack.script("recover.sh", timeout=OP_TIMEOUT)
        contains(post_cutover.out, "recorded operation: restore at phase %s" % phase,
                 "recover must identify the post-cutover restore phase")
        contains(post_cutover.out, "restored application did not become ready",
                 "recover must describe the failed post-cutover state")
        contains(post_cutover.out, "Application writers may already be stopped",
                 "recover must warn that post-cutover writers may be stopped")
        abort_pos = post_cutover.out.index("scripts/recover.sh --abort")
        start_pos = post_cutover.out.index("docker compose up -d --no-build")
        truth(abort_pos < start_pos, "post-cutover recovery must clear the record before starting services")
        equal(stack.user_count("mrestore"), 5, "post-cutover recovery instructions must not change live data")
        equal(stack.user_count("mafter"), 0, "post-cutover recovery instructions must preserve the restored snapshot")
        stack.script("recover.sh", "--abort", timeout=SHORT_TIMEOUT)
        equal(stack.status(), 0, 'status.sh should report ready after clearing the %s record' % phase)


def test_incompatible_schema_and_privilege_refusal(suite):
    """n. Incompatible schemas, unsafe roles and negative status are refused."""
    stack = suite.stack("incompatible_schema_and_privilege_refusal").deploy()
    stack.seed_users(2, "refusal")
    base_version = assert_schema_current(stack)
    equal(stack.status(), 0, "healthy stack should report ready")

    # Missing required index.
    stack.psql_ok("DROP INDEX idx_users_deleted_at")
    dropped_index = stack.script("migrate.sh", "status", expect=1, timeout=SHORT_TIMEOUT)
    contains(dropped_index.out, "missing index", "migrate status should report the missing index")
    final_state = stack.script("migrate.sh", "up", expect=1, timeout=SHORT_TIMEOUT)
    contains(final_state.out, "did not reach the required schema state",
             "migrate up must verify the final schema even when no migration is pending")
    verify = stack.compose_verify(expect=1)
    contains(verify.out, "missing index", "verify should refuse the missing required index")
    equal(stack.status(), 1, "status.sh should exit non-zero for a damaged schema")
    stack.psql_ok("CREATE INDEX idx_users_deleted_at ON users USING btree (deleted_at)")
    assert_schema_current(stack, expected_version=base_version)

    # Missing required column.
    stack.psql_ok("ALTER TABLE users DROP COLUMN call_sign CASCADE")
    verify = stack.compose_verify(expect=1)
    contains(verify.out, "call_sign", "verify should refuse the missing required column")
    stack.psql_ok("ALTER TABLE users ADD COLUMN call_sign text")
    stack.psql_ok("CREATE UNIQUE INDEX idx_users_call_sign ON users USING btree (call_sign)")
    assert_schema_current(stack, expected_version=base_version)
    expect_ok(stack.compose_verify(), "verify should pass after the schema is repaired")

    # A database claiming a newer schema than this build supports.
    stack.psql_ok(
        "INSERT INTO schema_migrations (version, name, checksum, applied_by, execution_ms) "
        "VALUES (99, 'future', %s, 'integration', 0)" % sql_literal("0" * 64))
    newer = stack.script("migrate.sh", "status", expect=1, timeout=SHORT_TIMEOUT)
    contains(newer.out, "newer than this build supports", "migrate status should refuse a newer schema version")
    verify = stack.compose_verify(expect=1)
    contains(verify.out, "newer than this build supports", "verify should refuse a newer schema version")
    equal(stack.status(), 1, "status.sh should exit non-zero for a newer schema version")
    equal(stack.user_count("refusal"), 2, "schema inspection must not modify data")
    stack.psql_ok("DELETE FROM schema_migrations WHERE version = 99")
    assert_schema_current(stack, expected_version=base_version)
    # The failed migrate.sh up stopped application writers; start the compatible
    # release again before checking readiness.
    stack.compose_ok("up", "-d", "--no-build", timeout=DEPLOY_TIMEOUT)
    stack.wait_ready()
    wait_until("the repaired stack to report ready",
               lambda: stack.script("status.sh", expect=None, timeout=SHORT_TIMEOUT).code == 0,
               timeout=120, interval=2)
    equal(stack.status(), 0, "status.sh should report ready again")

    # check-env refuses an application role equal to the database admin.
    bad_env = os.path.join(stack.dir, "admin-runtime.env")
    admin_lines = []
    for key, value in stack.env_lines():
        if key == "APP_DB_USER":
            admin_lines.append("APP_DB_USER=%s" % stack.secrets["POSTGRES_USER"])
        elif key == "CLOUDFLARED_TUNNEL_TOKEN":
            admin_lines.append("CLOUDFLARED_TUNNEL_TOKEN=")
        else:
            admin_lines.append("%s=%s" % (key, value))
    with open(bad_env, "w", encoding="utf-8") as handle:
        handle.write("\n".join(admin_lines) + "\n")
    os.chmod(bad_env, 0o600)
    rejected = stack.script("check-env.sh", "--env-file", bad_env, expect=1, timeout=SHORT_TIMEOUT)
    contains(rejected.out, "APP_DB_USER must differ from POSTGRES_USER", "check-env should reject an admin runtime role")

    # verify refuses a superuser runtime role unless the development escape hatch is on.
    superuser_verify = stack.compose_verify(expect=1, extra_env={
        "DB_USER": stack.secrets["POSTGRES_USER"],
        "DB_PASSWORD": stack.secrets["POSTGRES_PASSWORD"],
    })
    contains(superuser_verify.out, "superuser", "verify should refuse a superuser runtime role")
    allowed = stack.compose_verify(expect=0, extra_env={
        "DB_USER": stack.secrets["POSTGRES_USER"],
        "DB_PASSWORD": stack.secrets["POSTGRES_PASSWORD"],
        "DB_ALLOW_ADMIN_RUNTIME": "1",
    })
    contains(allowed.out, "schema verification passed", "DB_ALLOW_ADMIN_RUNTIME=1 should allow the admin runtime role")
    expect_ok(stack.compose_verify(), "verify should pass for the least-privilege runtime role")

    # recover.sh with no operation record is a no-op success.
    recover = stack.script("recover.sh", timeout=SHORT_TIMEOUT)
    contains(recover.out, "no interrupted operation is recorded", "recover with no record should be a no-op")
    equal(recover.code, 0, "recover with no record should succeed")


def test_bundle_lifecycle(suite, from_source=False):
    """Build fixtures locally, then operate solely from extracted bundles."""
    stack = suite.stack("bundle_from_source" if from_source else "bundle_lifecycle")
    if from_source:
        stack.deploy()
        stack.seed_users(2, "existing")
    root = Path(stack.repo)
    releases = root / "releases"
    releases.mkdir()

    def pinned(tag):
        result = run_cmd(["docker", "image", "inspect", "-f", "{{index .RepoDigests 0}}", tag])
        return expect_ok(result, "fixture digest requires Docker containerd image store").stdout.strip()

    def fixture(service, version):
        tag = stack.project + "-" + service + ":fixture" + version
        expect_ok(run_cmd(["docker", "buildx", "build", "--load", "--label", "fixture=" + version,
                           "-t", tag, service], cwd=stack.repo, timeout=BUILD_TIMEOUT), "build fixture")
        stack.fixture_images.append(tag)
        return pinned(tag)

    frontend, pgadmin = fixture("frontend", "1"), fixture("pgadmin", "1")
    infra = []
    for tag in ("postgres:18.7-alpine3.24", "cloudflare/cloudflared:latest"):
        if run_cmd(["docker", "image", "inspect", tag]).code:
            expect_ok(run_cmd(["docker", "pull", tag]), "fixture base")
        infra.append(pinned(tag))
    # Embedded migrations are contiguous from 1. Count before adding the bundle-only step.
    base_version = len(list((root / MIGRATIONS_DIR).glob("*.sql")))
    versions = ("1",) if from_source else ("1", "2", "3")
    for n in versions:
        if n == "3":
            (root / migration_path(base_version + 1, "bundle")).write_text(
                "CREATE TABLE it_bundle (id integer PRIMARY KEY);\n")
        digests = [frontend, fixture("backend", n), pgadmin, *infra]
        (root / "VERSION").write_text("0.0." + n + "\n")
        expect_ok(run_cmd(["python3", "scripts/release-bundle.py", stack.dir, n * 40, *digests],
                          cwd=stack.repo), "package")
        archive = "morsewell-v0.0." + n + ".tar.gz"
        expect_ok(run_cmd(["sha256sum", "-c", archive + ".sha256"], cwd=stack.dir), "checksum")
        expect_ok(run_cmd(["tar", "-xzf", archive, "-C", str(releases)], cwd=stack.dir), "unpack")
    # Keep the harness's Compose file for inspection and cleanup only.
    for name in (".git", "frontend", "backend", "pgadmin", "db"):
        (root / name).rename(Path(stack.dir) / name)

    def bundle(n, *args, expect=0):
        cli = releases / ("v0.0." + n) / "scripts/bundle.sh"
        result = run_cmd([str(cli), *args], cwd=stack.repo, env=stack.env())
        equal(result.code, expect, result.describe())
        return result.out

    if from_source:
        bundle("1", "update")
        bundle("1", "status")
        equal(stack.user_count("existing"), 2, "source upgrade preserves data")
        assert_history_count(stack, base_version)
        return

    stack.secrets["JWT_SECRET"] = ""
    stack.write_env()
    bundle("1", "install", "--yes")
    truth(re.search(r"^JWT_SECRET=\S+$", Path(stack.env_path).read_text(), re.M),
          "first install should persist the generated JWT secret")
    bundle("1", "status")
    # Simulate interruption between starting services and recording readiness.
    (root / ".morsewell-release").rename(root / "held-release")
    record = Path(stack.operation_path)
    record.write_text(record.read_text().replace("phase=complete", "phase=replacing"))
    bundle("2", "resume", expect=1)
    bundle("1", "resume")
    bundle("1", "status")
    stack.seed_users(2, "bundled")
    bundle("2", "install", expect=1)
    bundle("2", "update")
    equal(stack.release()["revision"], "2" * 40, "updated revision")
    truth(os.path.exists(stack.operation()["backup"]), "pinned pre-update backup")
    contains(bundle("1", "status", expect=1), "backend image drift", "changed backend")
    stack.psql_ok(
        "INSERT INTO schema_migrations (version, name, checksum, applied_by, execution_ms) "
        "VALUES (99, 'future', %s, 'integration', 0)" % sql_literal("0" * 64))
    contains(bundle("1", "rollback", expect=1), "rollback refused", "schema compatibility")
    stack.psql_ok("DELETE FROM schema_migrations WHERE version = 99")
    record.write_text(record.read_text().replace("phase=complete", "phase=replacing"))
    bundle("1", "rollback", expect=1)
    contains(bundle("2", "recover"), "replacing", "interrupted operation")
    bundle("2", "recover", "--abort")
    bundle("1", "rollback")
    bundle("1", "status")
    equal(stack.user_count("bundled"), 2, "bundle rollback preserves data")
    assert_history_count(stack, base_version)
    bundle("1", "backup", "--print-path")
    contains(bundle("1", "restore", "--check", "--yes"), "restore rehearsal passed", "restore")
    stack.seed_users(1, "later")
    bundle("1", "restore", "--yes")
    bundle("1", "status")
    equal(stack.user_count("later"), 0, "restored recovery point")
    equal(stack.user_count("bundled"), 2, "original users retained")

    bundle("3", "update")
    bundle("3", "status")
    assert_history_count(stack, base_version + 1)
    equal(stack.query_one("SELECT to_regclass('public.it_bundle')"), "it_bundle", "migration applied")
    equal(stack.validate_backup(stack.operation()["backup"])["revision"], "1" * 40,
          "backup must identify the pre-migration bundle")
    contains(bundle("2", "rollback", expect=1), "rollback refused", "older schema")
    bundle("3", "status")
    equal(stack.user_count("bundled"), 2, "schema upgrade preserves data")


TESTS = [
    ("bundle_lifecycle", test_bundle_lifecycle),
    ("bundle_from_source", lambda suite: test_bundle_lifecycle(suite, from_source=True)),
    ("fresh_deployment", test_fresh_deployment),
    ("existing_installation_adoption_upgrade", test_existing_installation_adoption_upgrade),
    ("wrong_target_refusal", test_wrong_target_refusal),
    ("concurrent_operation_refusal", test_concurrent_operation_refusal),
    ("invalid_config_refusal", test_invalid_config_refusal),
    ("failed_deploy_preserves_database", test_failed_deploy_preserves_database),
    ("transactional_migration_failure", test_transactional_migration_failure),
    ("interrupted_migration_and_recovery", test_interrupted_migration_and_recovery),
    ("startup_without_schema_mutation", test_startup_without_schema_mutation),
    ("backup_during_writes", test_backup_during_writes),
    ("corrupted_backup_rejection", test_corrupted_backup_rejection),
    ("restore_separate_database_and_update_after", test_restore_separate_database_and_update_after),
    ("interrupted_restore_recovery", test_interrupted_restore_recovery),
    ("incompatible_schema_and_privilege_refusal", test_incompatible_schema_and_privilege_refusal),
]


# ---------------------------------------------------------------------------
# entry point
# ---------------------------------------------------------------------------

def main(argv):
    parser = argparse.ArgumentParser(
        description="Disposable real-Docker integration verification for the Morsewell deployment tooling.")
    parser.add_argument("--only", action="append", metavar="PATTERN", default=None,
                        help="run only tests whose name matches this regular expression (repeatable)")
    parser.add_argument("--keep", action="store_true",
                        help="keep the temporary checkout, containers, volumes and logs for inspection")
    parser.add_argument("--verbose", action="store_true", help="stream script output to the console")
    parser.add_argument("--list", action="store_true", help="list test names and exit")
    args = parser.parse_args(argv)
    harness._VERBOSE = args.verbose

    if args.list:
        for name, _function in TESTS:
            say(name)
        return 0

    selected = []
    patterns = [re.compile(pattern) for pattern in (args.only or [])]
    for name, function in TESTS:
        if not patterns or any(pattern.search(name) for pattern in patterns):
            selected.append((name, function))
    if not selected:
        say("no tests match %r" % (args.only,))
        return 2

    suite = Suite(args)
    results = []
    started = time.monotonic()
    try:
        suite.certify_isolation()
        suite.prepare_candidate()
        say("Selected %d test(s): %s" % (len(selected), ", ".join(name for name, _ in selected)))
        for name, function in selected:
            passed, duration = suite.run_test(name, function)
            results.append((name, passed, duration))
    except KeyboardInterrupt:
        say("interrupted")
    finally:
        try:
            suite.cleanup()
        except Exception as error:  # noqa: BLE001
            say("cleanup warning: %s" % error)
        if not args.keep:
            try:
                suite.sweep_own_resources()
            except Exception as error:  # noqa: BLE001
                say("sweep warning: %s" % error)

    total = time.monotonic() - started
    say("")
    say("=" * 78)
    say("SUMMARY")
    say("=" * 78)
    failures = 0
    for name, passed, duration in results:
        say("%s %-48s %8.1fs" % ("PASS" if passed else "FAIL", name, duration))
        if not passed:
            failures += 1
    not_run = [name for name, _function in TESTS if name not in {item[0] for item in results}]
    if not_run:
        say("not run: %s" % ", ".join(not_run))
    if not args.keep:
        say("temporary directory %s removed (use --keep to keep it)" % suite.run_dir)
    else:
        say("temporary directory kept: %s" % suite.run_dir)
    say("%d passed, %d failed, %d selected, total %.1fs"
        % (len(results) - failures, failures, len(results), total))
    return 0 if failures == 0 and len(results) == len(selected) else 1


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except TestFailure as failure:
        say("fatal: %s" % failure)
        sys.exit(1)
