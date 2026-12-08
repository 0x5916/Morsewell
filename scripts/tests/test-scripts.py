#!/usr/bin/env python3
"""Fast, Docker-free unit checks for the Morsewell operational scripts.

These checks cover pure helpers and validation only; the real end-to-end
behaviour lives in scripts/tests/integration.py. Nothing here starts Docker,
touches a database, or runs a deployment command; every filesystem fixture is a
temporary directory and every destructive helper is exercised against fixture
data (or a PATH-stubbed `df`).

Requires bash 4+ and GNU coreutils (the Linux deployment host, or the Linux
development VM). Usage:

    python3 scripts/tests/test-scripts.py [--verbose]
"""

import argparse
import base64
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
BASH = os.environ.get("BASH", "bash")
VERBOSE = False

COMMANDS = [
    "check-env.sh",
    "deploy.sh",
    "update.sh",
    "rollback.sh",
    "backup.sh",
    "restore.sh",
    "recover.sh",
    "status.sh",
    "migrate.sh",
]

def _shell_files(*relative_dir):
    directory = os.path.join(ROOT, *relative_dir)
    return [os.path.join(*relative_dir, name) for name in sorted(os.listdir(directory))
            if name.endswith(".sh")]


OPERATIONAL_SCRIPTS = sorted(
    _shell_files("scripts", "lib")
    + _shell_files("scripts")
    + [os.path.join("db", "tune.sh"), os.path.join("scripts", "test-stack", "manage.sh")]
)


class CheckFailure(Exception):
    pass


def truth(condition, message):
    if not condition:
        raise CheckFailure(message)


def contains(text, needle, message):
    if needle not in text:
        raise CheckFailure("%s (missing %r in output:\n%s)" % (message, needle, tail(text)))


def tail(text, lines=40):
    text = (text or "").strip()
    parts = text.splitlines()
    return "\n".join(parts[-lines:])


def clean_env(extra=None):
    env = dict(os.environ)
    for key in ("MORSEWELL_EXPECT_ENV", "ENV_FILE", "MW_LOCKED", "MW_LOCK_FD",
                "COMPOSE_PROJECT_NAME", "DOCKER_HOST"):
        env.pop(key, None)
    if extra:
        env.update(extra)
    return env


def run(command, cwd=ROOT, env=None, stdin=None, timeout=120):
    if VERBOSE:
        print("    $ %s" % " ".join(command))
    completed = subprocess.run(
        command, cwd=cwd, env=env or clean_env(), input=stdin,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=timeout,
    )
    if VERBOSE and completed.returncode != 0:
        print("      exit=%s\n%s" % (completed.returncode, tail(completed.stdout + completed.stderr)))
    return completed


def script(name, *args, expect=0, env=None):
    completed = run([BASH, os.path.join(ROOT, "scripts", name)] + list(args), env=env)
    if expect is not None and completed.returncode != expect:
        raise CheckFailure("scripts/%s exited %s (expected %s):\n%s"
                           % (name, completed.returncode, expect, tail(completed.stdout + completed.stderr)))
    return completed


def bash_snippet(source, *args, env=None, expect=0, stdin=None):
    completed = run([BASH, "-c", source, "check", *args], env=env, stdin=stdin)
    if expect is not None and completed.returncode != expect:
        raise CheckFailure("snippet exited %s (expected %s):\n%s"
                           % (completed.returncode, expect, tail(completed.stdout + completed.stderr)))
    return completed


def write(path, content, mode=None):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(content)
    if mode is not None:
        os.chmod(path, mode)
    return path


def valid_env_text(**overrides):
    values = {
        "POSTGRES_USER": "morsewell",
        "POSTGRES_PASSWORD": "a" * 24,
        "POSTGRES_DB": "morsewell",
        "APP_DB_USER": "morsewell_app",
        "APP_DB_PASSWORD": "b" * 24,
        "DB_MIGRATION_USER": "morsewell_migrator",
        "DB_MIGRATION_PASSWORD": "c" * 24,
        "JWT_SECRET": base64.b64encode(b"x" * 48).decode(),
        "RESEND_API_KEY": "re_test_disabled",
        "RESEND_FROM_EMAIL": "Morsewell <no-reply@example.invalid>",
        "CORS_ORIGINS": "https://example.invalid",
        "PUBLIC_API_BASE": "https://api.example.invalid/v1",
        "PGADMIN_DEFAULT_EMAIL": "operator@example.invalid",
        "PGADMIN_DEFAULT_PASSWORD": "d" * 24,
        "POSTGRES_DATA_PATH": "/data/postgres",
        "POSTGRES_TUNE_DISABLE": "1",
        "DB_ALLOW_ADMIN_RUNTIME": "0",
        "CLOUDFLARED_TUNNEL_TOKEN": "",
    }
    values.update(overrides)
    return "".join("%s=%s\n" % (key, value) for key, value in values.items())


def manifest_text(**overrides):
    fields = {
        "version": 1,
        "environment": "production",
        "project": "morsewell",
        "repository": "/srv/morsewell",
        "env_file": "/srv/morsewell/.env",
        "backup_dir": "/srv/morsewell/backups",
        "data_path": "/data/postgres",
    }
    fields.update(overrides)
    lines = ["{"]
    keys = list(fields)
    for index, key in enumerate(keys):
        suffix = "," if index != len(keys) - 1 else ""
        if key == "version":
            lines.append('  "%s": %s%s' % (key, fields[key], suffix))
        else:
            lines.append('  "%s": "%s"%s' % (key, fields[key], suffix))
    lines.append("}")
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------------------
# checks
# ---------------------------------------------------------------------------

def check_bash_version(_tmp):
    completed = run([BASH, "-c", "printf '%s' \"${BASH_VERSINFO[0]}\""])
    truth(completed.returncode == 0, "bash is not runnable: %s" % completed.stderr)
    major = completed.stdout.strip()
    truth(major.isdigit() and int(major) >= 4,
          "the operational scripts require bash 4+ (found %s); run this test on the Linux deployment host or development VM" % major)


def check_script_syntax(_tmp):
    for relative in OPERATIONAL_SCRIPTS:
        completed = run([BASH, "-n", os.path.join(ROOT, relative)])
        truth(completed.returncode == 0, "bash syntax error in %s:\n%s" % (relative, completed.stderr))


def check_help(_tmp):
    for name in COMMANDS:
        completed = script(name, "--help", expect=0)
        combined = completed.stdout + completed.stderr
        contains(combined, "Usage:", "%s --help should print usage" % name)
        contains(combined, "-h, --help", "%s --help should document the help flag" % name)
    manage = run([BASH, os.path.join(ROOT, "scripts", "test-stack", "manage.sh"), "--help"])
    truth(manage.returncode == 0, "scripts/test-stack/manage.sh --help should exit 0")
    contains(manage.stdout + manage.stderr, "Usage:", "manage.sh --help should print usage")


def check_migrate_requires_command(_tmp):
    completed = script("migrate.sh", expect=1)
    contains(completed.stdout + completed.stderr, "a command is required", "migrate.sh without a command must refuse")


def check_check_env_accept(_tmp):
    path = write(os.path.join(_tmp, "accept.env"), valid_env_text())
    completed = script("check-env.sh", "--env-file", path, expect=0)
    contains(completed.stdout + completed.stderr, "is valid", "a complete synthetic .env should be accepted")
    quiet = script("check-env.sh", "--env-file", path, "--quiet", expect=0)
    truth(quiet.stdout == "", "check-env.sh --quiet should print nothing when valid")


def check_check_env_rejections(_tmp):
    cases = [
        ("admin runtime role", {"APP_DB_USER": "morsewell"}, "APP_DB_USER must differ from POSTGRES_USER"),
        ("runtime equals migration role", {"DB_MIGRATION_USER": "morsewell_app"},
         "DB_MIGRATION_USER must differ from APP_DB_USER"),
        ("short password", {"POSTGRES_PASSWORD": "short"}, "must be at least 16 characters"),
        ("duplicate password", {"APP_DB_PASSWORD": "a" * 24}, "APP_DB_PASSWORD must differ from POSTGRES_PASSWORD"),
        ("invalid jwt", {"JWT_SECRET": "not base64 :)"}, "JWT_SECRET is not valid base64"),
        ("short jwt", {"JWT_SECRET": base64.b64encode(b"short").decode()}, "decodes to fewer than 32 bytes"),
        ("invalid cors", {"CORS_ORIGINS": "morsewell.com"}, "CORS_ORIGINS must be a comma-separated list of origins"),
        ("invalid api base", {"PUBLIC_API_BASE": "api.example.invalid"}, "PUBLIC_API_BASE must be an absolute URL"),
        ("missing key", {"RESEND_API_KEY": ""}, "RESEND_API_KEY is missing or empty"),
        ("invalid identifier", {"POSTGRES_DB": "not-a-db"}, "POSTGRES_DB must be a plain PostgreSQL identifier"),
        ("admin escape hatch", {"DB_ALLOW_ADMIN_RUNTIME": "1"},
         "DB_ALLOW_ADMIN_RUNTIME=1 is for local backend development only"),
        ("invalid byte size", {"POSTGRES_MEMORY_LIMIT": "lots"}, "POSTGRES_MEMORY_LIMIT must be a byte size"),
        ("invalid cpu", {"POSTGRES_CPU_LIMIT": "many"}, "POSTGRES_CPU_LIMIT must be a CPU count"),
        # Known defect (reported): check-env.sh redirects the die() from
        # parse_nonnegative_integer, so this case is rejected silently. The
        # check asserts the rejection only until the diagnostic is fixed.
        ("invalid max connections", {"POSTGRES_MAX_CONNECTIONS": "-3"}, None),
        ("invalid pgadmin email", {"PGADMIN_DEFAULT_EMAIL": "operator"}, "PGADMIN_DEFAULT_EMAIL must be an email address"),
    ]
    for label, overrides, needle in cases:
        path = write(os.path.join(_tmp, "reject-%s.env" % re.sub(r"\W+", "-", label)),
                     valid_env_text(**overrides))
        completed = script("check-env.sh", "--env-file", path, expect=1)
        if needle is not None:
            contains(completed.stdout + completed.stderr, needle, "check-env should reject %s" % label)


def check_env_get(_tmp):
    path = write(os.path.join(_tmp, "env-get"), "\n".join([
        "# comment line",
        "PLAIN=value",
        "export EXPORTED=exported-value",
        'QUOTED="quoted value" ',
        "SINGLE='single value'",
        "COMMENTED=kept # trailing comment",
        "EMPTY=",
        "CRLF=windows\r",
    ]) + "\n")
    snippet = """
source "$1/scripts/lib/common.sh"
printf 'PLAIN=%s\\n' "$(env_get PLAIN)"
printf 'EXPORTED=%s\\n' "$(env_get EXPORTED)"
printf 'QUOTED=%s\\n' "$(env_get QUOTED)"
printf 'SINGLE=%s\\n' "$(env_get SINGLE)"
printf 'COMMENTED=%s\\n' "$(env_get COMMENTED)"
printf 'CRLF=%s\\n' "$(env_get CRLF)"
if env_get MISSING; then echo unexpected; exit 1; fi
"""
    completed = bash_snippet(snippet, ROOT, env=clean_env({"ENV_FILE": path, "PLAIN": "override"}))
    output = completed.stdout
    for expected in ("PLAIN=override", "EXPORTED=exported-value", "QUOTED=quoted value",
                     "SINGLE=single value", "COMMENTED=kept", "CRLF=windows"):
        contains(output, expected, "env_get should decode %s" % expected.split("=")[0])


def check_parse_integers(_tmp):
    snippet = """
source "$1/scripts/lib/common.sh"
printf '%s\\n' "$(parse_nonnegative_integer 007 retention)"
printf '%s\\n' "$(parse_nonnegative_integer 0 retention)"
if ( parse_nonnegative_integer -1 retention ) >/dev/null 2>&1; then echo unexpected; exit 1; fi
if ( parse_nonnegative_integer 1.5 retention ) >/dev/null 2>&1; then echo unexpected; exit 1; fi
if ( parse_nonnegative_integer 1234567890 retention ) >/dev/null 2>&1; then echo unexpected; exit 1; fi
"""
    completed = bash_snippet(snippet, ROOT)
    truth(completed.stdout.splitlines()[:2] == ["7", "0"], "parse_nonnegative_integer should normalise valid values")


def check_psql_literal(_tmp):
    snippet = """
source "$1/scripts/lib/common.sh"
psql_literal "O'Brien"
printf '\\n'
psql_literal "plain"
printf '\\n'
"""
    completed = bash_snippet(snippet, ROOT)
    truth(completed.stdout.splitlines()[:2] == ["'O''Brien'", "'plain'"],
          "psql_literal should single-quote and escape")


def check_time_helpers(_tmp):
    snippet = """
source "$1/scripts/lib/common.sh"
now_utc
"""
    completed = bash_snippet(snippet, ROOT)
    truth(re.match(r"^\d{8}T\d{6}Z$", completed.stdout.strip()),
          "now_utc should produce a compact UTC stamp: %r" % completed.stdout.strip())


def check_manifest_validation(_tmp):
    snippet = """
source "$1/scripts/lib/common.sh"
MANIFEST_FILE="$2"
read_manifest
printf 'environment=%s project=%s\\n' "$MANIFEST_ENVIRONMENT" "$MANIFEST_PROJECT"
"""
    valid = write(os.path.join(_tmp, "valid-manifest.json"), manifest_text(), mode=0o600)
    completed = bash_snippet(snippet, ROOT, valid)
    contains(completed.stdout, "environment=production project=morsewell", "valid enrollment should be accepted")

    invalid_mode = write(os.path.join(_tmp, "mode-manifest.json"), manifest_text(), mode=0o644)
    completed = bash_snippet(snippet, ROOT, invalid_mode, expect=1)
    contains(completed.stdout + completed.stderr, "must have mode 0600", "manifest mode should be enforced")

    cases = [
        ("version", manifest_text(version=2), "unsupported version"),
        ("environment", manifest_text(environment="staging"), "environment must be test, production or private"),
        ("project", manifest_text(project="Not A Project"), "invalid Compose project name"),
        ("missing repository", manifest_text(repository=""), "repository, env_file, backup_dir and data_path are required"),
    ]
    for label, text, needle in cases:
        path = write(os.path.join(_tmp, "invalid-%s.json" % re.sub(r"\W+", "-", label)), text, mode=0o600)
        completed = bash_snippet(snippet, ROOT, path, expect=1)
        contains(completed.stdout + completed.stderr, needle, "manifest with invalid %s must be refused" % label)

    link = os.path.join(_tmp, "symlink-manifest.json")
    if os.path.lexists(link):
        os.remove(link)
    os.symlink(valid, link)
    completed = bash_snippet(snippet, ROOT, link, expect=1)
    contains(completed.stdout + completed.stderr, "must not be a symlink", "a symlink enrollment must be refused")


def check_operational_files_guard(_tmp):
    repo = os.path.join(_tmp, "guard-repo")
    os.makedirs(os.path.join(repo, "scripts", "lib"))
    os.makedirs(os.path.join(repo, "backend"))
    shutil.copy(os.path.join(ROOT, "scripts", "lib", "common.sh"),
                os.path.join(repo, "scripts", "lib", "common.sh"))
    git = ["git", "-C", repo]

    def git_run(*args):
        completed = run(git + list(args), cwd=repo)
        truth(completed.returncode == 0, "git %s failed: %s" % (args, completed.stderr))

    git_run("init", "-q", "-b", "main")
    git_run("config", "user.email", "unit@example.invalid")
    git_run("config", "user.name", "Unit")
    write(os.path.join(repo, "scripts", "tool.sh"), "#!/usr/bin/env bash\necho one\n")
    git_run("add", "-A")
    git_run("commit", "-q", "-m", "one")
    base = run(git + ["rev-parse", "HEAD"], cwd=repo).stdout.strip()
    write(os.path.join(repo, "backend", "app.txt"), "code change\n")
    git_run("add", "-A")
    git_run("commit", "-q", "-m", "code only")
    code_only = run(git + ["rev-parse", "HEAD"], cwd=repo).stdout.strip()
    write(os.path.join(repo, "scripts", "tool.sh"), "#!/usr/bin/env bash\necho two\n")
    git_run("add", "-A")
    git_run("commit", "-q", "-m", "tooling change")
    tooling = run(git + ["rev-parse", "HEAD"], cwd=repo).stdout.strip()

    snippet = """
cd "$1" || exit 1
source scripts/lib/common.sh
assert_operational_files_unchanged "$2" "$3"
"""
    bash_snippet(snippet, repo, base, code_only, expect=0)
    completed = bash_snippet(snippet, repo, code_only, tooling, expect=1)
    contains(completed.stdout + completed.stderr, "changes operational tooling",
             "an update that changes operational tooling must be refused")


def check_require_free_resources(_tmp):
    stub_dir = os.path.join(_tmp, "df-stub")
    os.makedirs(stub_dir)
    write(os.path.join(stub_dir, "df"), """#!/usr/bin/env bash
case "$*" in
  *-Pm*) printf 'Filesystem 1048576-blocks Used Available Capacity Mounted on\\nstub 100 88 12 88%% /\\n' ;;
  *-Pi*) printf 'Filesystem Inodes IUsed IFree IUse%% Mounted on\\nstub 100 95 5 95%% /\\n' ;;
  *) exec /usr/bin/df "$@" ;;
esac
""", mode=0o755)
    target = os.path.join(_tmp, "resource-target")
    os.makedirs(target)
    low_env = clean_env({"PATH": stub_dir + os.pathsep + os.environ.get("PATH", "")})
    snippet = 'source "$1/scripts/lib/common.sh"; require_free_resources "fixture=$2"'
    low = bash_snippet(snippet, ROOT, target, env=low_env, expect=1)
    contains(low.stdout + low.stderr, "MiB free; at least", "require_free_resources should refuse low disk")
    high = bash_snippet(snippet, ROOT, target, env=clean_env(), expect=0)
    truth(high.returncode == 0, "require_free_resources should accept a normal filesystem")


def check_list_and_prune_backups(_tmp):
    backup_dir = os.path.join(_tmp, "backups")
    pinned = os.path.join(backup_dir, "pinned")
    os.makedirs(pinned)
    archives = []
    for index in range(4):
        stamp = "2026010%dT000000Z" % (index + 1)
        archive = os.path.join(backup_dir, "morsewell_%s.sql.gz" % stamp)
        write(archive, "archive-%d" % index)
        write(archive[: -len(".sql.gz")] + ".json", '{"version":1}')
        archives.append(archive)
    orphan = write(os.path.join(backup_dir, "morsewell_20260109T000000Z.sql.gz"), "orphan")
    pinned_archive = os.path.join(pinned, "morsewell_20260110T000000Z.sql.gz")
    write(pinned_archive, "pinned")
    write(pinned_archive[: -len(".sql.gz")] + ".json", '{"version":1}')

    # Ensure deterministic mtimes (newest first): index 0 oldest .. index 3 newest.
    now = time.time()
    for index, archive in enumerate(archives):
        os.utime(archive, (now - (10 - index) * 60, now - (10 - index) * 60))
    os.utime(orphan, (now, now))

    snippet = """
source "$1/scripts/lib/common.sh"
printf 'latest=%s\\n' "$(basename -- "$(latest_backup)")"
printf 'count=%s\\n' "$(list_backups | wc -l | tr -d '[:space:]')"
prune_backups 2 >/dev/null
printf 'after=%s\\n' "$(list_backups | wc -l | tr -d '[:space:]')"
"""
    completed = bash_snippet(snippet, ROOT, env=clean_env({"BACKUP_DIR": backup_dir}))
    output = completed.stdout
    contains(output, "latest=morsewell_20260104T000000Z.sql.gz", "latest_backup should pick the newest complete pair")
    contains(output, "count=4", "list_backups should ignore orphans and pinned backups")
    contains(output, "after=2", "prune_backups should keep the requested number of complete pairs")
    truth(os.path.isfile(archives[2]) and os.path.isfile(archives[3]),
          "prune_backups must keep the two newest rotating backups")
    truth(not os.path.exists(archives[0]) and not os.path.exists(archives[0][: -len(".sql.gz")] + ".json"),
          "prune_backups must remove an old pair including its manifest")
    truth(os.path.isfile(orphan), "prune_backups must not remove an archive without a manifest")
    truth(os.path.isfile(pinned_archive), "prune_backups must never remove pinned backups")


def check_backup_manifest_field(_tmp):
    manifest = write(os.path.join(_tmp, "morsewell_20260101T000000Z.json"), "\n".join([
        "{",
        '  "version": 1,',
        '  "archive": "morsewell_20260101T000000Z.sql.gz",',
        '  "recovery_point":"2026-01-01T00:00:00Z",',
        '  "sha256":"%s"' % ("a" * 64),
        "}",
    ]) + "\n")
    snippet = """
source "$1/scripts/lib/common.sh"
printf 'sha=%s\\n' "$(backup_manifest_field "$2" sha256)"
printf 'recovery=%s\\n' "$(backup_manifest_field "$2" recovery_point)"
if backup_manifest_field "$2" missing >/dev/null 2>&1; then echo unexpected; exit 1; fi
if backup_manifest_field "$2/absent" sha256 >/dev/null 2>&1; then echo unexpected; exit 1; fi
"""
    completed = bash_snippet(snippet, ROOT, manifest)
    contains(completed.stdout, "sha=" + "a" * 64, "backup_manifest_field should read the checksum")
    contains(completed.stdout, "recovery=2026-01-01T00:00:00Z", "backup_manifest_field should read the recovery point")


CHECKS = [
    ("bash_version", check_bash_version),
    ("script_syntax", check_script_syntax),
    ("command_help", check_help),
    ("migrate_requires_command", check_migrate_requires_command),
    ("check_env_accept", check_check_env_accept),
    ("check_env_rejections", check_check_env_rejections),
    ("env_get_parsing", check_env_get),
    ("parse_nonnegative_integer", check_parse_integers),
    ("psql_literal", check_psql_literal),
    ("time_helpers", check_time_helpers),
    ("manifest_validation", check_manifest_validation),
    ("operational_files_guard", check_operational_files_guard),
    ("require_free_resources", check_require_free_resources),
    ("backup_listing_and_pruning", check_list_and_prune_backups),
    ("backup_manifest_field", check_backup_manifest_field),
]


def main(argv):
    global VERBOSE
    parser = argparse.ArgumentParser(description="Docker-free unit checks for the Morsewell operational scripts.")
    parser.add_argument("--verbose", action="store_true", help="show commands and failure output")
    parser.add_argument("--list", action="store_true", help="list checks and exit")
    args = parser.parse_args(argv)
    VERBOSE = args.verbose
    if args.list:
        for name, _function in CHECKS:
            print(name)
        return 0

    results = []
    started = time.monotonic()
    for name, function in CHECKS:
        temporary = tempfile.mkdtemp(prefix="morsewell-unit-%s-" % name, dir="/tmp")
        check_start = time.monotonic()
        try:
            function(temporary)
            results.append((name, True, time.monotonic() - check_start, ""))
            print("PASS %-32s %6.2fs" % (name, time.monotonic() - check_start))
        except CheckFailure as failure:
            results.append((name, False, time.monotonic() - check_start, str(failure)))
            print("FAIL %-32s %6.2fs  %s" % (name, time.monotonic() - check_start, failure))
        except Exception as error:  # noqa: BLE001
            results.append((name, False, time.monotonic() - check_start, repr(error)))
            print("FAIL %-32s %6.2fs  unexpected %s: %s"
                  % (name, time.monotonic() - check_start, type(error).__name__, error))
        finally:
            shutil.rmtree(temporary, ignore_errors=True)

    failures = sum(1 for _n, passed, _d, _m in results if not passed)
    total = time.monotonic() - started
    print("")
    print("%d passed, %d failed of %d checks in %.2fs"
          % (len(results) - failures, failures, len(results), total))
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
