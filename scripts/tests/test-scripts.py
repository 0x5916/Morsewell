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
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch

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
    + [os.path.join("scripts", "test-stack", "manage.sh")]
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


def check_tunnel_peer(tmp):
    for prefix, trusted, expected in [
        ("", "", 0), ("", "172.30.247.2/32", 0), ("", "172.30.247.0/28", 1),
        ("172.30.248", "172.30.247.2/32", 1), ("172.30.248", "172.30.248.2/32", 0),
    ]:
        path = write(os.path.join(tmp, "tunnel.env"), valid_env_text(
            CLOUDFLARED_TUNNEL_TOKEN="fixture", TUNNEL_IPV4_PREFIX=prefix,
            AUTH_TRUSTED_PROXY_CIDRS=trusted))
        result = script("check-env.sh", "--env-file", path, expect=expected)
        if not trusted:
            contains(result.stderr, "share auth quotas", "empty tunnel trust must warn")


def check_public_config(tmp):
    Path(tmp, "script-hashes").write_text("'sha256-fixture'")
    cases = [
        ("PUBLIC_API_BASE", "/v1", 0),
        ("PUBLIC_API_BASE", "https://api.example.org:8443/proxy/v1", 0),
        ("PUBLIC_API_BASE", "http://[::1]:8080/v1", 0),
        ("PUBLIC_OFFICIAL_URL", "https://example.org/a%20b?lang=en&ref=test#about", 0),
        ("PUBLIC_GOOGLE_CLIENT_ID", "123-web_id.apps.googleusercontent.com", 0),
        ("PUBLIC_API_BASE", "https://host:65536/v1", 1),
        ("PUBLIC_API_BASE", 'https://host/v1";alert(1)', 1),
        ("PUBLIC_OFFICIAL_URL", "javascript:alert(1)", 1),
        ("PUBLIC_DISCORD_INVITE_URL", "https://discord.gg/abc-DE", 0),
        ("PUBLIC_DISCORD_INVITE_URL", "https://discord.com/invite/a1_b/", 0),
        ("PUBLIC_DISCORD_INVITE_URL", "https://discord.gg.example.org/code", 1),
        ("PUBLIC_DISCORD_INVITE_URL", 'https://discord.gg/a";alert(1)', 1),
        ("PUBLIC_GOOGLE_CLIENT_ID", "invalid", 1),
        ("PUBLIC_GOOGLE_CLIENT_ID", "1-" + "x" * 240 + ".apps.googleusercontent.com", 1),
        ("PUBLIC_TEST_ENVIRONMENT", "yes", 1),
    ]
    for key, value, expected in cases:
        values = {"PUBLIC_API_BASE": "https://example.org/v1", key: value}
        path = write(os.path.join(tmp, "public.env"), valid_env_text(**values))
        script("check-env.sh", "--env-file", path, expect=expected)
        runtime = run(["sh", "frontend/runtime-config.sh", tmp, tmp], env=clean_env(values))
        truth(runtime.returncode == expected, "runtime disagrees with preflight for " + key)
    for api, expected in [("/v1", ""), ("https://api.example.org:8443/proxy/v1", "https://api.example.org:8443")]:
        result = run(["sh", "frontend/runtime-config.sh", tmp, tmp], env=clean_env({"PUBLIC_API_BASE": api}))
        policy = Path(tmp, "csp.conf").read_text()
        truth(result.returncode == 0 and f"connect-src 'self' {expected} https://accounts.google.com/gsi/" in policy
              and "'sha256-fixture'" in policy and "/proxy" not in policy, "report-only CSP origin")
    for flag in ("true", "false"):
        result = run(["sh", "frontend/runtime-config.sh", tmp, tmp],
                     env=clean_env({"PUBLIC_API_BASE": "/v1", "PUBLIC_TEST_ENVIRONMENT": flag}))
        rules = Path(tmp, "test-environment.conf").read_text()
        truth(result.returncode == 0 and ("noindex" in rules) == (flag == "true"),
              "startup must replace stale indexing rules")


def check_production_urls(tmp):
    env = clean_env({"MORSEWELL_EXPECT_ENV": "production"})
    test_env = clean_env({"MORSEWELL_EXPECT_ENV": "test"})
    path = os.path.join(tmp, "production.env")
    write(path, valid_env_text(CORS_ORIGINS="https://one.example, https://two.example"))
    script("check-env.sh", "--env-file", path, env=env)
    for api in ("/v1", "http://api.example/v1"):
        write(path, valid_env_text(PUBLIC_API_BASE=api))
        result = script("check-env.sh", "--env-file", path, env=env, expect=1)
        contains(result.stderr, "PUBLIC_API_BASE must use https", "production API")
        write(path, valid_env_text(PUBLIC_API_BASE=api, PUBLIC_TEST_ENVIRONMENT="true"))
        script("check-env.sh", "--env-file", path, env=test_env)
    write(path, valid_env_text(CORS_ORIGINS="https://one.example, http://two.example"))
    result = script("check-env.sh", "--env-file", path, env=env, expect=1)
    contains(result.stderr, "every CORS_ORIGINS entry must use https", "production CORS")
    write(path, valid_env_text(PUBLIC_TEST_ENVIRONMENT="true"))
    result = script("check-env.sh", "--env-file", path, env=env, expect=1)
    contains(result.stderr, "PUBLIC_TEST_ENVIRONMENT must not be true", "production test flag")
    for flag in ("", "false"):
        write(path, valid_env_text(PUBLIC_TEST_ENVIRONMENT=flag))
        result = script("check-env.sh", "--env-file", path, env=test_env, expect=1)
        contains(result.stderr, "PUBLIC_TEST_ENVIRONMENT must be true", "test env flag")


def check_check_env_rejections(_tmp):
    cases = [
        ("admin runtime role", {"APP_DB_USER": "morsewell"}, "APP_DB_USER must differ from POSTGRES_USER"),
        ("runtime equals migration role", {"DB_MIGRATION_USER": "morsewell_app"},
         "DB_MIGRATION_USER must differ from APP_DB_USER"),
        ("migration equals admin role", {"DB_MIGRATION_USER": "morsewell"},
         "DB_MIGRATION_USER must differ from POSTGRES_USER"),
        ("short password", {"POSTGRES_PASSWORD": "short"}, "must be at least 16 characters"),
        ("duplicate password", {"APP_DB_PASSWORD": "a" * 24}, "APP_DB_PASSWORD must differ from POSTGRES_PASSWORD"),
        ("migration reuses admin password", {"DB_MIGRATION_PASSWORD": "a" * 24},
         "DB_MIGRATION_PASSWORD must differ from POSTGRES_PASSWORD"),
        ("invalid jwt", {"JWT_SECRET": "not base64 :)"}, "JWT_SECRET is not valid base64"),
        ("short jwt", {"JWT_SECRET": base64.b64encode(b"short").decode()}, "decodes to fewer than 32 bytes"),
        ("invalid cors", {"CORS_ORIGINS": "morsewell.com"}, "CORS_ORIGINS must be a comma-separated list of origins"),
        ("invalid api base", {"PUBLIC_API_BASE": "api.example.invalid"}, "PUBLIC_API_BASE must be an absolute URL"),
        ("missing key", {"RESEND_API_KEY": ""}, "RESEND_API_KEY is missing or empty"),
        ("invalid identifier", {"POSTGRES_DB": "not-a-db"}, "POSTGRES_DB must be a plain PostgreSQL identifier"),
        ("admin escape hatch", {"DB_ALLOW_ADMIN_RUNTIME": "1"},
         "DB_ALLOW_ADMIN_RUNTIME=1 is for local backend development only"),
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
    data_parent = os.path.join(_tmp, "data")
    os.makedirs(data_parent)
    data_path = os.path.join(data_parent, "postgres")
    valid_manifest = manifest_text(data_path=data_path)
    valid = write(os.path.join(_tmp, "valid-manifest.json"), valid_manifest, mode=0o600)
    completed = bash_snippet(snippet, ROOT, valid)
    contains(completed.stdout, "environment=production project=morsewell", "valid enrollment should be accepted")

    invalid_mode = write(os.path.join(_tmp, "mode-manifest.json"), valid_manifest, mode=0o644)
    completed = bash_snippet(snippet, ROOT, invalid_mode, expect=1)
    contains(completed.stdout + completed.stderr, "must have mode 0600", "manifest mode should be enforced")

    def manifest_with(**overrides):
        fields = {"data_path": data_path}
        fields.update(overrides)
        return manifest_text(**fields)

    cases = [
        ("version", manifest_with(version=2), "unsupported version"),
        ("environment", manifest_with(environment="staging"), "environment must be test, production or private"),
        ("project", manifest_with(project="Not A Project"), "invalid Compose project name"),
        ("missing repository", manifest_with(repository=""), "repository, env_file, backup_dir and data_path are required"),
        ("relative data path", manifest_with(data_path="data/postgres"), "data_path must be an absolute path"),
        ("non-canonical data path", manifest_with(data_path=data_parent + "/./postgres"), "data_path must be a canonical"),
        ("missing data parent", manifest_with(data_path=os.path.join(_tmp, "absent", "postgres")),
         "parent of data_path must already exist"),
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
printf 'version=%s\\n' "$(backup_manifest_field "$2" version)"
printf 'sha=%s\\n' "$(backup_manifest_field "$2" sha256)"
printf 'recovery=%s\\n' "$(backup_manifest_field "$2" recovery_point)"
if backup_manifest_field "$2" missing >/dev/null 2>&1; then echo unexpected; exit 1; fi
if backup_manifest_field "$2/absent" sha256 >/dev/null 2>&1; then echo unexpected; exit 1; fi
"""
    completed = bash_snippet(snippet, ROOT, manifest)
    contains(completed.stdout, "version=1\n", "backup_manifest_field should read a numeric version")
    contains(completed.stdout, "sha=" + "a" * 64, "backup_manifest_field should read the checksum")
    contains(completed.stdout, "recovery=2026-01-01T00:00:00Z", "backup_manifest_field should read the recovery point")


def check_protected_record_permissions(_tmp):
    operation = os.path.join(_tmp, ".morsewell-operation")
    release = os.path.join(_tmp, ".morsewell-release")
    snippet = """
source "$1/scripts/lib/common.sh"
OPERATION_FILE="$2"
RELEASE_FILE="$3"
DEPLOYMENT_ENV=test
operation_begin probe from to
release_write 0123456789abcdef 2
stat -c '%a' "$OPERATION_FILE" "$RELEASE_FILE"
"""
    completed = bash_snippet(snippet, ROOT, operation, release)
    modes = completed.stdout.split()
    truth(modes == ["600", "600"], "operation/release records must be mode 600, got %r" % modes)
    contains(open(operation, encoding="utf-8").read(), "phase=preparing",
             "operation record should contain the published phase")
    contains(open(release, encoding="utf-8").read(), "revision=0123456789abcdef",
             "release record should contain the revision")


def check_make_preserves_literal_arguments(_tmp):
    make = shutil.which("make")
    truth(make is not None, "make is required for this check")
    shutil.copy(os.path.join(ROOT, "Makefile"), os.path.join(_tmp, "Makefile"))
    os.makedirs(os.path.join(_tmp, "scripts"))
    marker = os.path.join(_tmp, "should-not-exist")
    for target in ("restore", "update"):
        script_path = os.path.join(_tmp, "scripts", target + ".sh")
        write(script_path, "#!%s\nimport json, sys\nprint(json.dumps(sys.argv[1:]))\n" % sys.executable,
              mode=0o755)
    cases = [
        ("restore", "FILE", "space and 'quote.sql.gz", "--file"),
        ("restore", "FILE", "$(touch %s)" % marker, "--file"),
        ("restore", "FILE", "$(shell touch %s)" % marker, "--file"),
        ("update", "REF", "branch'; touch %s; echo '" % marker, "--ref"),
    ]
    for target, key, value, flag in cases:
        completed = run([make, target, "%s=%s" % (key, value)], cwd=_tmp)
        truth(completed.returncode == 0, "make %s %s=%r failed: %s" % (target, key, value, completed.stderr))
        equal_args = json.loads(completed.stdout)
        truth(equal_args == [flag, value],
              "make %s %s should preserve the literal argument (got %r)" % (target, key, equal_args))
        truth(not os.path.exists(marker), "make must not evaluate the argument as a shell expression")


def check_pgadmin_renderer_escapes_credentials(_tmp):
    spec = importlib.util.spec_from_file_location("render-pgadmin", os.path.join(ROOT, "scripts", "render-pgadmin.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    values = {
        "DB_USER": 'user:*"\\quoted',
        "DB_NAME": 'db:*"\\quoted',
        "DB_PASSWORD": 'pass:*"\\quoted',
        "PGADMIN_DEFAULT_EMAIL": '123:*"/\\quoted@example.com',
    }
    destination = os.path.join(_tmp, "pgadmin")
    os.makedirs(destination)
    with patch.dict(os.environ, values, clear=True):
        module.render(Path(destination))
    server = json.loads(open(os.path.join(destination, "servers.json"), encoding="utf-8").read())["Servers"]["1"]
    truth(server["Username"] == values["DB_USER"], "pgAdmin username must round-trip exactly")
    truth(server["MaintenanceDB"] == values["DB_NAME"], "pgAdmin maintenance database must round-trip exactly")
    passfile = os.path.join(destination, "storage", 'pga_user_123:*"slashslashquoted_example.com', ".pgpass")
    escaped = [values[key].replace("\\", "\\\\").replace(":", "\\:").replace("*", "\\*")
               for key in ("DB_NAME", "DB_USER", "DB_PASSWORD")]
    truth(open(passfile, encoding="utf-8").read() == "db:5432:" + ":".join(escaped) + "\n",
          "pgAdmin .pgpass must escape backslash, colon and star")
    for path in (passfile, os.path.join(destination, "servers.json")):
        truth(os.stat(path).st_mode & 0o777 == 0o600, "rendered pgAdmin credentials must be mode 600: %s" % path)
    for key in values:
        for bad in ("", "bad\nvalue", "bad\rvalue"):
            with patch.dict(os.environ, values | {key: bad}, clear=True):
                try:
                    module.render(Path(destination))
                except ValueError:
                    pass
                else:
                    raise CheckFailure("renderer should reject %s=%r" % (key, bad))


def check_migration_cli_capability_guard(_tmp):
    snippet = """
source "$1/scripts/lib/common.sh"
backend_service_image() { printf 'candidate-backend'; }
docker() {
  if [[ "$1 $2" == "image inspect" ]]; then
    printf '%s' "${STUB_LABEL:-}"
    return 0
  fi
  return 1
}
require_migration_cli
"""
    stale = bash_snippet(snippet, ROOT, env=clean_env({"STUB_LABEL": ""}), expect=1)
    contains(stale.stdout + stale.stderr, "does not advertise the explicit migration CLI",
             "an image without the capability label must be refused before execution")
    good = bash_snippet(snippet, ROOT,
                        env=clean_env({"STUB_LABEL": "explicit-migrations-v1"}), expect=0)
    truth(good.returncode == 0, "the labelled migration image must be accepted")



def check_local_docker_endpoint(_tmp):
    snippet = """
source "$1/scripts/lib/common.sh"
docker() { return 1; }
require_local_docker
"""
    remote = bash_snippet(snippet, ROOT, env=clean_env({"DOCKER_HOST": "ssh://remote.example"}), expect=1)
    contains(remote.stdout + remote.stderr, "not a local Docker endpoint",
             "a remote DOCKER_HOST must be refused")
    local = bash_snippet(snippet, ROOT, env=clean_env({"DOCKER_HOST": "unix:///var/run/docker.sock"}), expect=0)
    truth(local.returncode == 0, "a local Docker socket must remain supported")


def check_operation_lock_metadata(_tmp):
    lock = os.path.join(_tmp, "data.lock")
    snippet = """
source "$1/scripts/lib/common.sh"
LOCK_FILE="$2"
acquire_lock "$3"
"""
    history = "".join(
        "pid=%d operation=historical-%d started=2026-01-01T00:00:00Z\n" % (1000 + index, index)
        for index in range(20)
    )
    with open(lock, "w", encoding="utf-8") as handle:
        handle.write(history)
    inode = os.stat(lock).st_ino

    handle = open(lock, "r+", encoding="utf-8")
    try:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        before = open(lock, "rb").read()
        refused = bash_snippet(snippet, ROOT, lock, "backup", expect=1)
        combined = refused.stdout + refused.stderr
        contains(combined, "another operation is already running", "a held lock must refuse a second operation")
        contains(combined, "operation=historical-19", "the refusal must name the current holder")
        truth("operation=historical-0 " not in combined,
              "the refusal must not concatenate historical lock holders")
        truth(open(lock, "rb").read() == before, "a refused acquirer must not rewrite lock metadata")
        truth(os.stat(lock).st_ino == inode, "a refused acquirer must not replace the lock inode")
    finally:
        fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
        handle.close()

    accepted = bash_snippet(snippet, ROOT, lock, "update")
    truth(accepted.returncode == 0, "an uncontended acquisition must succeed")
    content = open(lock, "r", encoding="utf-8").read()
    truth(len(content.splitlines()) == 1, "acquiring the lock must replace stale metadata, got %r" % content)
    truth(content.startswith("pid="), "the lock must record the current holder: %r" % content)
    truth(os.stat(lock).st_ino == inode, "metadata replacement must keep the lock inode")

    for operation in ("backup", "restore", "update"):
        bash_snippet(snippet, ROOT, lock, operation)
        content = open(lock, "r", encoding="utf-8").read()
        truth(len(content.splitlines()) == 1,
              "repeated %s operations must not accumulate lock metadata, got %r" % (operation, content))
        truth(os.path.getsize(lock) < 200,
              "the lock file must stay bounded, got %s bytes" % os.path.getsize(lock))


def check_data_directory_validation(_tmp):
    target = os.path.join(_tmp, "postgres")
    os.makedirs(target)
    snippet = """
source "$1/scripts/lib/common.sh"
DATA_PATH="$2"
COMPOSE_DB_NAME=mwtest_app
_compose_exec() {
  case "$*" in
    *"ps -q db"*)
      case ${STUB_DB:-running} in
        missing) return 0 ;;
        error) return 1 ;;
        running) printf 'fake-db\n' ;;
      esac ;;
    *"SHOW data_directory"*)
      if [[ ${STUB_QUERY_FAIL:-0} == 1 ]]; then
        printf 'connection failed\n' >&2
        return 1
      fi
      printf '%s\n' "${STUB_DATA_DIRECTORY:-/var/lib/postgresql/18/docker}"
      ;;
    *) printf '' ;;
  esac
}
docker() {
  case "$*" in
    *Mounts*) printf '%s|/var/lib/postgresql\n' "$DATA_PATH" ;;
    *Config.Env*) printf 'PGDATA=/var/lib/postgresql/18/docker\n' ;;
    *) return 1 ;;
  esac
}
compose() { :; }
verify_services() { :; }
schema_status() { SCHEMA_REQUIRED_VERSION=2; }
operation_set_phase() { echo "$1"; }
release_write() { echo DATA_DIRECTORY_OK; }
activate_release revision 1 inspect
"""
    good = bash_snippet(snippet, ROOT, target)
    contains(good.stdout, "DATA_DIRECTORY_OK", "matching data_directory should be accepted")
    for state in ("missing", "error"):
        absent = bash_snippet(snippet, ROOT, target, env=clean_env({"STUB_DB": state}), expect=1)
        truth("failed" in absent.stdout and "DATA_DIRECTORY_OK" not in absent.stdout,
              "cannot record an unavailable database")
    mismatch = bash_snippet(snippet, ROOT, target,
                            env=clean_env({"STUB_DATA_DIRECTORY": "/var/lib/postgresql/redirected"}),
                            expect=1)
    truth("failed" in mismatch.stdout and "DATA_DIRECTORY_OK" not in mismatch.stdout,
          "activation must fail before recording a mismatched target")
    contains(mismatch.stdout + mismatch.stderr, "data_directory is",
             "a running PostgreSQL data_directory mismatch must be refused")
    failed = bash_snippet(snippet, ROOT, target,
                          env=clean_env({"STUB_QUERY_FAIL": "1"}), expect=1)
    contains(failed.stdout + failed.stderr, "cannot read the PostgreSQL data directory",
             "a failed data_directory query must be reported")


def check_restarting_writers(tmp):
    # Exercise both command paths against a restarting stack without Docker.
    shutil.copy(Path(ROOT, "scripts/migrate.sh"), tmp)
    write(os.path.join(tmp, "lib/common.sh"), """
DRY_RUN=0 COMPOSE_DB_NAME=test DEPLOYMENT_ENV=test
require_linux() { :; }
require_docker() { :; }
require_compose_file() { :; }
lock_deployment() { :; }
validate_deployment() { :; }
require_db_running() { :; }
require_migration_cli() { :; }
typed_confirm() { :; }
info() { :; }
operation_pending() { return 1; }
container_state() { echo restarting; }
compose() { echo "$*" >&2; return "$STOP_STATUS"; }
die() { exit 1; }
migrate_up() { echo migrate >&2; }
backend_migrate() { echo migrate >&2; }
""")
    for action in ("adopt", "up"):
        for status in (0, 1):
            result = run([BASH, os.path.join(tmp, "migrate.sh"), action],
                         env=clean_env({"STOP_STATUS": str(status)}))
            expected = ["stop backend pgadmin"] + ([] if status else ["migrate"])
            truth(result.returncode == status and result.stderr.splitlines() == expected,
                  action + ": " + result.stderr)


def check_release_bundle(tmp):
    tool = [sys.executable, os.path.join(ROOT, "scripts/release-bundle.py")]
    valid = ("1.2.3", "0.1.0-alpha.1", "0.1.4-beta.1", "0.1.4-rc.1")
    for value in (*valid, "01.0.1", "1.0.0-01", "1.2.3+meta", "1.2.3\nfoo"):
        Path(tmp, "VERSION").write_text(value + "\n")
        result = run(tool + ["--version"], cwd=tmp)
        truth((result.returncode == 0) == (value in valid), value)

    releases = Path(tmp, "releases")
    releases.mkdir()
    refs = ["fixture/" + name + "@sha256:" + str(i) * 64 for i, name in
            enumerate(("frontend", "backend", "pgadmin", "postgres", "cloudflared"))]
    args = tool + [str(releases), "f" * 40]
    truth(run(args + refs[:-1] + ["cloudflared:latest"]).returncode != 0, "mutable image")
    packaged = run(args + refs)
    truth(packaged.returncode == 0, packaged.stderr)
    root = releases / ("v" + Path(ROOT, "VERSION").read_text().strip())
    guide = (root / "docs/bundles.md").read_text()
    truth("## Adoption of an existing installation" in (root / "DEPLOYMENT.md").read_text(),
          "missing legacy instructions")
    truth(not re.search(r"tag=v\d+\.", guide), "hardcoded release tag")
    compose = (root / "docker-compose.yaml").read_text()
    images = re.findall(r"^    image: (.*)$", compose, re.M)
    truth("build:" not in compose and sorted(images) == sorted(refs + [refs[2]]), "image pins")
    truth(not any((root / item).exists() for item in (".env", ".git", "backend", "frontend/src")),
          "unexpected server files")
    command = [str(root / "scripts/bundle.sh"), "status", "--help"]
    truth(run(command).returncode == 0, "unmodified bundle")
    (root / "images.lock").write_text("backend=bad\n")
    truth(run(command).returncode != 0, "altered bundle accepted")

    # Package a fixed RC independently of the version currently in the checkout.
    for item in ("scripts", "docs", "db", "frontend", "docker-compose.yaml", "LICENSE.md",
                 "NOTICE", "example.env", "DEPLOYMENT.md"):
        Path(tmp, item).symlink_to(Path(ROOT, item))
    Path(tmp, "VERSION").write_text("0.1.4-rc.1\n")
    rc = Path(tmp, "rc", "releases")
    rc.mkdir(parents=True)
    packaged = run(tool + [str(rc), "f" * 40] + refs, cwd=tmp)
    truth(packaged.returncode == 0, packaged.stderr)
    bundle = rc / "v0.1.4-rc.1"
    truth(run([str(bundle / "scripts/bundle.sh"), "status", "--help"]).returncode == 0,
          "prerelease bundle rejected")
    renamed = bundle.rename(rc / "v0.1.4")
    truth(run([str(renamed / "scripts/bundle.sh"), "status", "--help"]).returncode != 0,
          "prerelease accepted under a stable directory name")


CHECKS = [
    ("restarting_writers", check_restarting_writers),
    ("release_bundle", check_release_bundle),
    ("bash_version", check_bash_version),
    ("script_syntax", check_script_syntax),
    ("tunnel_peer", check_tunnel_peer),
    ("public_config", check_public_config),
    ("production_urls", check_production_urls),
    ("command_help", check_help),
    ("migrate_requires_command", check_migrate_requires_command),
    ("check_env_accept", check_check_env_accept),
    ("check_env_rejections", check_check_env_rejections),
    ("env_get_parsing", check_env_get),
    ("parse_nonnegative_integer", check_parse_integers),
    ("psql_literal", check_psql_literal),
    ("time_helpers", check_time_helpers),
    ("manifest_validation", check_manifest_validation),
    ("backup_listing_and_pruning", check_list_and_prune_backups),
    ("backup_manifest_field", check_backup_manifest_field),
    ("protected_record_permissions", check_protected_record_permissions),
    ("make_literal_arguments", check_make_preserves_literal_arguments),
    ("pgadmin_credential_escaping", check_pgadmin_renderer_escapes_credentials),
    ("migration_cli_capability_guard", check_migration_cli_capability_guard),
    ("local_docker_endpoint", check_local_docker_endpoint),
    ("operation_lock_metadata", check_operation_lock_metadata),
    ("data_directory_validation", check_data_directory_validation),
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
