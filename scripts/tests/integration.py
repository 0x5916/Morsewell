#!/usr/bin/env python3
"""Disposable, real-Docker integration verification for the Morsewell deployment tooling.

This suite never touches the repository working tree, the shared Docker daemon
state, pre-existing containers/volumes or operator data. For every scenario it:

  1. snapshots the current working tree (tracked + untracked, non-ignored files)
     into a fresh git commit under a temporary directory on the Linux host;
  2. clones that snapshot into a per-test checkout outside the repository;
  3. writes synthetic credentials and a deployment enrollment for a unique
     Compose project, unique free loopback ports (docker-compose.override.yaml
     with `ports: !override`) and a temporary PostgreSQL data directory. The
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

  fresh_deployment                          a. fresh deploy, healthy, release+schema
  existing_installation_adoption_upgrade    b. legacy DB -> roles -> adopt -> update
  wrong_target_refusal                      c. MORSEWELL_EXPECT_ENV / repository
  concurrent_operation_refusal              d. operation flock held
  invalid_config_and_low_disk_refusal       e. invalid .env, stubbed low disk
  failed_deploy_preserves_database          f. image build failure, no DB loss
  transactional_migration_failure           g. bad migration, then valid migration
  interrupted_migration_and_recovery        h. killed migration, killed update
  startup_without_schema_mutation           i. verify/serve refuse, no mutation
  backup_during_writes                      j. consistent backup under writes
  corrupted_backup_rejection                k. corrupt/truncated/tampered backups
  restore_separate_database_and_update_after l. restore, cutover, update, backup
  interrupted_restore_recovery              m. interrupted restore/cutover recovery
  incompatible_schema_and_privilege_refusal n. schema/privilege/status refusals
"""

import argparse
import fcntl
import gzip
import hashlib
import json
import os
import re
import shlex
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import uuid


# ---------------------------------------------------------------------------
# constants and small helpers
# ---------------------------------------------------------------------------

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
BASE_COMPOSE = "docker-compose.yaml"
OVERRIDE_COMPOSE = "docker-compose.override.yaml"
ENV_BASENAME = "deployment.env"  # never `.env`: the harness keeps fixtures explicit

BUILD_TIMEOUT = 2400      # image builds (frontend npm ci+verify+build is slow)
DEPLOY_TIMEOUT = 1800     # deploy / update / rollback / restore operations
HEALTH_TIMEOUT = 600      # per-service readiness waits
OP_TIMEOUT = 1200         # individual mutating script invocations
SHORT_TIMEOUT = 240       # status/refusal checks

VERSION_RE = re.compile(r"^[0-9a-f]{40}$")
IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
PROJECT_RE = re.compile(r"^[a-z0-9][a-z0-9_-]*$")
STAMP_RE = re.compile(r"^\d{8}T\d{6}Z$")


class TestFailure(Exception):
    """A contract assertion failed."""


def fail(message):
    raise TestFailure(message)


def truth(condition, message):
    if not condition:
        raise TestFailure(message)


def equal(actual, expected, message):
    if actual != expected:
        raise TestFailure("%s (expected %r, got %r)" % (message, expected, actual))


def contains(text, needle, message):
    if needle not in text:
        raise TestFailure("%s (missing %r)\n--- output ---\n%s" % (message, needle, tail(text)))


def tail(text, lines=80):
    text = (text or "").strip("\n")
    parts = text.splitlines()
    if len(parts) <= lines:
        return text
    return "\n".join(["... (%d earlier lines omitted) ..." % (len(parts) - lines)] + parts[-lines:])


class Result:
    def __init__(self, cmd, code, stdout, stderr, duration):
        self.cmd = cmd
        self.code = code
        self.stdout = stdout or ""
        self.stderr = stderr or ""
        self.duration = duration

    @property
    def out(self):
        return self.stdout + self.stderr

    def describe(self):
        return "$ %s\n[exit %s in %.1fs]\n%s" % (
            " ".join(shlex.quote(part) for part in self.cmd),
            self.code,
            self.duration,
            tail(self.out, 120),
        )


_VERBOSE = False
_CURRENT_LOG = None


def say(message=""):
    print(message)
    sys.stdout.flush()


def note(message):
    if _CURRENT_LOG is not None:
        _CURRENT_LOG.write(message + "\n")
        _CURRENT_LOG.flush()
    if _VERBOSE:
        print("    " + message)
        sys.stdout.flush()


def run_cmd(cmd, cwd=None, env=None, stdin=None, timeout=OP_TIMEOUT, label=None):
    label = label or os.path.basename(cmd[0])
    note("$ %s" % " ".join(shlex.quote(str(part)) for part in cmd))
    start = time.monotonic()
    try:
        completed = subprocess.run(
            cmd,
            cwd=cwd,
            env=env,
            input=stdin,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=timeout,
        )
    except subprocess.TimeoutExpired as error:
        duration = time.monotonic() - start
        stdout = (error.stdout or "") if isinstance(error.stdout, str) else ""
        stderr = (error.stderr or "") if isinstance(error.stderr, str) else ""
        result = Result([str(part) for part in cmd], "timeout(%ss)" % timeout, stdout, stderr, duration)
        note(result.describe())
        raise TestFailure("%s timed out after %ss" % (label, timeout))
    duration = time.monotonic() - start
    result = Result([str(part) for part in cmd], completed.returncode, completed.stdout, completed.stderr, duration)
    note("  exit=%s duration=%.1fs" % (result.code, result.duration))
    if _VERBOSE or result.code != 0:
        note(tail(result.out, 60))
    return result


def expect_ok(result, message):
    if result.code != 0:
        raise TestFailure("%s\n%s" % (message, result.describe()))
    return result


def expect_fail(result, message, needle=None):
    if result.code == 0:
        raise TestFailure("%s (command unexpectedly succeeded)\n%s" % (message, result.describe()))
    if needle is not None:
        contains(result.out, needle, message + " (expected diagnostic)")
    return result


def wait_until(description, check, timeout, interval=0.2):
    start = time.monotonic()
    last = None
    while time.monotonic() - start < timeout:
        try:
            value = check()
            if value:
                return value
        except Exception as error:  # noqa: BLE001 - transient conditions are expected
            last = error
        time.sleep(interval)
    suffix = " (last error: %s)" % last if last is not None else ""
    raise TestFailure("timed out after %ss waiting for %s%s" % (timeout, description, suffix))


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def read_kv(path):
    fields = {}
    if not os.path.isfile(path):
        return fields
    with open(path, "r", encoding="utf-8", errors="replace") as handle:
        for line in handle:
            line = line.rstrip("\n")
            if "=" not in line:
                continue
            key, value = line.split("=", 1)
            fields[key] = value
    return fields


def gzip_complete(path):
    try:
        with gzip.open(path, "rt", errors="replace") as handle:
            handle.seek(0, 2)
            size = handle.tell()
            handle.seek(max(0, size - 4096))
            return "PostgreSQL database dump complete" in handle.read()
    except (OSError, EOFError):
        return False


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def valid_identifier(value, label):
    if not IDENT_RE.match(value or ""):
        raise TestFailure("%s is not a plain identifier: %r" % (label, value))
    return value


def sql_literal(value):
    return "'" + str(value).replace("'", "''") + "'"


# ---------------------------------------------------------------------------
# candidate snapshot
# ---------------------------------------------------------------------------

def snapshot_candidate(worktree, destination):
    """Copy the current working tree and commit it as the candidate revision.

    The copy is filesystem-based, not ``git ls-files`` based: the migration
    workstream's embedded SQL files are ignored by a broad ``backend/.gitignore``
    pattern while they are still part of the build, and the candidate must be
    exactly what the operator currently has on disk. Known generated/operational
    paths are excluded explicitly; everything else is committed with ``git add -f``
    so ignored-but-built source is included.
    """
    os.makedirs(destination)
    excludes = [
        "./.git",
        "./.agents",
        "./output",
        "./node_modules",
        "./frontend/node_modules",
        "./frontend/build",
        "./frontend/.svelte-kit",
        "./frontend/.vercel",
        "./data",
        "./backups",
        "./scripts/test-stack/runtime",
        "./.morsewell-operation",
        "./.morsewell-operation.lock",
        "./.morsewell-release",
        "./.morsewell-deployment.json",
        "./deployment.env",
        "./.env",
        "./.env.local",
        "./__pycache__",
        "./.pytest_cache",
    ]
    tar_cmd = ["tar", "-cf", "-"]
    for exclude in excludes:
        tar_cmd.append("--exclude=%s" % exclude)
    tar_cmd.append(".")
    gather = subprocess.Popen(tar_cmd, cwd=worktree, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    extract = subprocess.Popen(["tar", "-xf", "-", "-C", destination], stdin=gather.stdout)
    gather.stdout.close()
    if extract.wait() != 0:
        raise TestFailure("failed to extract the candidate snapshot")
    stderr = gather.stderr.read().decode("utf-8", "replace")
    if gather.wait() != 0:
        raise TestFailure("failed to archive the working tree: %s" % stderr)
    env = dict(os.environ)
    env.update({
        "GIT_AUTHOR_NAME": "Morsewell Integration",
        "GIT_AUTHOR_EMAIL": "integration@example.invalid",
        "GIT_COMMITTER_NAME": "Morsewell Integration",
        "GIT_COMMITTER_EMAIL": "integration@example.invalid",
    })
    for cmd in (
        ["git", "init", "-q", "-b", "main"],
        ["git", "config", "user.name", "Morsewell Integration"],
        ["git", "config", "user.email", "integration@example.invalid"],
        ["git", "add", "-A", "-f"],
        ["git", "commit", "-q", "-m", "candidate revision"],
    ):
        completed = subprocess.run(cmd, cwd=destination, env=env, capture_output=True, text=True)
        if completed.returncode != 0:
            raise TestFailure("candidate snapshot failed at %r: %s" % (cmd, completed.stderr))
    sha = subprocess.run(
        ["git", "-C", destination, "rev-parse", "HEAD"], capture_output=True, text=True, check=True
    ).stdout.strip()
    count = len(subprocess.run(
        ["git", "-C", destination, "ls-files"], capture_output=True, text=True, check=True
    ).stdout.splitlines())
    return sha, count


# ---------------------------------------------------------------------------
# async script runs (used for interruption scenarios)
# ---------------------------------------------------------------------------

class AsyncRun:
    def __init__(self, stack, label, command, log_path):
        self.stack = stack
        self.label = label
        self.log_path = log_path
        self.handle = open(log_path, "w", encoding="utf-8")
        note("$ (background) %s > %s" % (" ".join(shlex.quote(part) for part in command), log_path))
        self.proc = subprocess.Popen(
            command,
            cwd=stack.repo,
            env=stack.env(),
            stdout=self.handle,
            stderr=subprocess.STDOUT,
            text=True,
            start_new_session=True,
        )

    def output(self):
        self.handle.flush()
        if os.path.isfile(self.log_path):
            with open(self.log_path, "r", encoding="utf-8", errors="replace") as handle:
                return handle.read()
        return ""

    def wait(self, timeout):
        try:
            return self.proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            raise TestFailure("%s did not exit within %ss" % (self.label, timeout))

    def kill_group(self, sig=signal.SIGKILL):
        try:
            os.killpg(os.getpgid(self.proc.pid), sig)
        except ProcessLookupError:
            pass

    def close(self):
        self.handle.close()


# ---------------------------------------------------------------------------
# per-test deployment stack
# ---------------------------------------------------------------------------

class Stack:
    def __init__(self, suite, name):
        self.suite = suite
        self.name = name
        self.tag = suite.tag
        self.project = ("%s-%s" % (suite.tag, re.sub(r"[^a-z0-9_-]+", "-", name.lower())))[:60]
        if not PROJECT_RE.match(self.project):
            raise TestFailure("invalid generated project name %r" % self.project)
        self.dir = os.path.join(suite.run_dir, name)
        self.repo = os.path.join(self.dir, "repo")
        self.data_path = os.path.join(self.dir, "data", "postgres")
        self.env_path = os.path.join(self.repo, ENV_BASENAME)
        self.override_path = os.path.join(self.repo, OVERRIDE_COMPOSE)
        self.manifest_path = os.path.join(self.repo, ".morsewell-deployment.json")
        self.operation_path = os.path.join(self.repo, ".morsewell-operation")
        self.release_path = os.path.join(self.repo, ".morsewell-release")
        self.backup_dir = os.path.join(self.repo, "backups")
        self.pinned_dir = os.path.join(self.backup_dir, "pinned")
        self.base_sha = suite.candidate_sha
        self.secrets = {}
        self.ports = {}
        self.services = []
        self.prepared = False

    # -- setup ---------------------------------------------------------------

    def prepare(self):
        if self.prepared:
            return self
        truth(self.dir.startswith("/tmp/"), "deployment directory must live under /tmp")
        truth(os.path.abspath(self.dir) != os.path.abspath(REPO_ROOT), "refusing to operate on the repository root")
        os.makedirs(self.dir)
        clone = subprocess.run(
            ["git", "clone", "--no-hardlinks", "-q", self.suite.candidate_dir, self.repo],
            capture_output=True,
            text=True,
        )
        if clone.returncode != 0:
            raise TestFailure("could not clone the candidate: %s" % clone.stderr)
        self.git("config", "user.name", "Morsewell Integration")
        self.git("config", "user.email", "integration@example.invalid")
        os.makedirs(os.path.dirname(self.data_path), exist_ok=True)

        taken = set()
        for label in ("db", "api", "web", "pgadmin"):
            port = free_port()
            while port in taken:
                port = free_port()
            taken.add(port)
            self.ports[label] = port

        self.secrets = {
            "POSTGRES_USER": "mwtest_admin",
            "POSTGRES_PASSWORD": uuid.uuid4().hex + uuid.uuid4().hex,
            "POSTGRES_DB": "mwtest_app",
            "APP_DB_USER": "mwtest_runtime",
            "APP_DB_PASSWORD": uuid.uuid4().hex + uuid.uuid4().hex,
            "DB_MIGRATION_USER": "mwtest_migrator",
            "DB_MIGRATION_PASSWORD": uuid.uuid4().hex + uuid.uuid4().hex,
            "JWT_SECRET": self._jwt_secret(),
            "PGADMIN_DEFAULT_EMAIL": "operator@morsewell-integration.dev",
            "PGADMIN_DEFAULT_PASSWORD": uuid.uuid4().hex + uuid.uuid4().hex,
        }
        self.write_env()
        self.write_override()
        self.write_manifest()
        self.assert_project_isolated()
        self.assert_ports_available()
        self.prepared = True
        say("")
        say("  scenario: %s" % self.name)
        say("  compose project: %s" % self.project)
        say("  candidate checkout: %s" % self.repo)
        say("  postgres data dir: %s" % self.data_path)
        say("  loopback ports: db=%s api=%s web=%s pgadmin=%s" % (
            self.ports["db"], self.ports["api"], self.ports["web"], self.ports["pgadmin"]))
        say("  credentials: freshly generated synthetic values (not displayed)")
        say("  layout: %s" % self.dir)
        return self

    @staticmethod
    def _jwt_secret():
        import base64

        return base64.b64encode(uuid.uuid4().bytes + uuid.uuid4().bytes + uuid.uuid4().bytes + uuid.uuid4().bytes).decode()

    def env_lines(self):
        return [
            ("POSTGRES_USER", self.secrets["POSTGRES_USER"]),
            ("POSTGRES_PASSWORD", self.secrets["POSTGRES_PASSWORD"]),
            ("POSTGRES_DB", self.secrets["POSTGRES_DB"]),
            ("APP_DB_USER", self.secrets["APP_DB_USER"]),
            ("APP_DB_PASSWORD", self.secrets["APP_DB_PASSWORD"]),
            ("DB_MIGRATION_USER", self.secrets["DB_MIGRATION_USER"]),
            ("DB_MIGRATION_PASSWORD", self.secrets["DB_MIGRATION_PASSWORD"]),
            ("DB_PORT", str(self.ports["db"])),
            ("PGADMIN_PORT", str(self.ports["pgadmin"])),
            ("POSTGRES_DATA_PATH", self.data_path),
            ("POSTGRES_TUNE_DISABLE", "1"),
            ("JWT_SECRET", self.secrets["JWT_SECRET"]),
            ("RESEND_API_KEY", "integration-disabled"),
            ("RESEND_FROM_EMAIL", "Morsewell Integration <no-reply@example.invalid>"),
            ("CORS_ORIGINS", "http://127.0.0.1:%s" % self.ports["web"]),
            ("PUBLIC_API_BASE", "http://127.0.0.1:%s/v1" % self.ports["api"]),
            ("PRERENDER_ORIGIN", "http://127.0.0.1:%s" % self.ports["web"]),
            ("PGADMIN_DEFAULT_EMAIL", self.secrets["PGADMIN_DEFAULT_EMAIL"]),
            ("PGADMIN_DEFAULT_PASSWORD", self.secrets["PGADMIN_DEFAULT_PASSWORD"]),
            ("CLOUDFLARED_TUNNEL_TOKEN", ""),
            ("DB_ALLOW_ADMIN_RUNTIME", "0"),
        ]

    def write_env(self):
        prepared = []
        for key, value in self.env_lines():
            if key == "CLOUDFLARED_TUNNEL_TOKEN":
                prepared.append("%s=" % key)
            else:
                prepared.append("%s=%s" % (key, value))
        with open(self.env_path, "w", encoding="utf-8") as handle:
            handle.write("\n".join(prepared) + "\n")
        os.chmod(self.env_path, 0o600)

    def write_override(self):
        """Effective-port and readiness override for one disposable project.

        `ports: !override` replaces the published ports of the base file with
        the free ports allocated for this run, so the suite can never collide
        with another stack. Healthcheck windows are shortened so a disposable
        run does not spend minutes polling; the checks themselves are unchanged.
        cloudflared is disabled: a disposable verification stack has no tunnel
        token and must not restart-loop.
        """
        lines = [
            "# Generated by scripts/tests/integration.py for a disposable, isolated project.",
            "services:",
            "  db:",
            "    ports: !override",
            '      - "127.0.0.1:%d:5432"' % self.ports["db"],
            "    healthcheck:",
            "      interval: 2s",
            "      timeout: 3s",
            "      retries: 30",
            "      start_period: 5s",
            "  frontend:",
            "    ports: !override",
            '      - "127.0.0.1:%d:80"' % self.ports["web"],
            "    healthcheck:",
            "      interval: 3s",
            "      timeout: 3s",
            "      retries: 20",
            "      start_period: 5s",
            "  backend:",
            "    ports: !override",
            '      - "127.0.0.1:%d:8080"' % self.ports["api"],
            "  pgadmin:",
            "    ports: !override",
            '      - "127.0.0.1:%d:80"' % self.ports["pgadmin"],
            "    healthcheck:",
            "      interval: 3s",
            "      timeout: 3s",
            "      retries: 20",
            "      start_period: 15s",
            "  cloudflared:",
            "    profiles:",
            '      - "morsewell-integration-disabled"',
        ]
        with open(self.override_path, "w", encoding="utf-8") as handle:
            handle.write("\n".join(lines) + "\n")

    def write_manifest(self, repository=None):
        manifest = {
            "version": 1,
            "environment": "test",
            "project": self.project,
            "repository": repository or os.path.realpath(self.repo),
            "env_file": self.env_path,
            "backup_dir": self.backup_dir,
            "data_path": self.data_path,
        }
        # The enrollment reader is deliberately line-oriented, so write one field
        # per line (valid JSON, matching the documented enrollment example).
        with open(self.manifest_path, "w", encoding="utf-8") as handle:
            json.dump(manifest, handle, indent=2)
            handle.write("\n")
        os.chmod(self.manifest_path, 0o600)

    def assert_project_isolated(self):
        for command, noun in (
            (["docker", "ps", "-aq", "--filter", "label=com.docker.compose.project=%s" % self.project], "containers"),
            (["docker", "volume", "ls", "-q", "--filter", "label=com.docker.compose.project=%s" % self.project], "volumes"),
            (["docker", "network", "ls", "-q", "--filter", "label=com.docker.compose.project=%s" % self.project], "networks"),
        ):
            result = run_cmd(command, timeout=60)
            if result.stdout.strip():
                raise TestFailure(
                    "refusing to run: Compose project %r already owns %s: %s"
                    % (self.project, noun, result.stdout.strip())
                )

    def assert_ports_available(self):
        for label, port in self.ports.items():
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                try:
                    sock.bind(("127.0.0.1", port))
                except OSError as error:
                    raise TestFailure("refusing to run: allocated %s port %s is not free: %s" % (label, port, error))

    # -- command plumbing ----------------------------------------------------

    def env(self, extra=None):
        env = dict(os.environ)
        for key in ("MW_LOCKED", "MW_LOCK_FD", "MORSEWELL_EXPECT_ENV", "ENV_FILE", "COMPOSE_PROJECT_NAME"):
            env.pop(key, None)
        env["ENV_FILE"] = self.env_path
        env["MORSEWELL_EXPECT_ENV"] = "test"
        if extra:
            env.update(extra)
        return env

    def compose_args(self):
        return [
            "docker", "compose",
            "--project-name", self.project,
            "--project-directory", self.repo,
            "--env-file", self.env_path,
            "-f", os.path.join(self.repo, BASE_COMPOSE),
            "-f", self.override_path,
        ]

    def compose(self, *args, timeout=OP_TIMEOUT, extra_env=None):
        return run_cmd(self.compose_args() + [str(part) for part in args], cwd=self.repo,
                       env=self.env(extra_env), timeout=timeout)

    def compose_ok(self, *args, timeout=OP_TIMEOUT, extra_env=None):
        return expect_ok(self.compose(*args, timeout=timeout, extra_env=extra_env),
                         "docker compose %s failed" % " ".join(str(part) for part in args))

    def git(self, *args, timeout=120):
        return run_cmd(["git", "-C", self.repo] + [str(part) for part in args], timeout=timeout)

    def git_ok(self, *args):
        return expect_ok(self.git(*args), "git %s failed" % " ".join(str(part) for part in args))

    def head(self):
        return self.git_ok("rev-parse", "HEAD").stdout.strip()

    def base(self):
        return self.base_sha

    def reset_to_base(self):
        self.git_ok("checkout", "-q", "--detach", self.base_sha)

    def script(self, name, *args, expect=0, timeout=OP_TIMEOUT, extra_env=None, stdin=None):
        command = [os.path.join(self.repo, "scripts", name)] + [str(part) for part in args]
        result = run_cmd(command, cwd=self.repo, env=self.env(extra_env), stdin=stdin, timeout=timeout)
        if expect is not None and result.code != expect:
            raise TestFailure(
                "scripts/%s exited %s (expected %s)\n%s" % (name, result.code, expect, result.describe())
            )
        return result

    def script_async(self, name, *args, extra_env=None, label=None):
        command = [os.path.join(self.repo, "scripts", name)] + [str(part) for part in args]
        log_path = os.path.join(self.suite.log_dir, "%s-%s.log" % (self.name, label or name))
        return AsyncRun(self, label or name, command, log_path)

    def compose_async(self, *args, label="compose"):
        command = self.compose_args() + [str(part) for part in args]
        log_path = os.path.join(self.suite.log_dir, "%s-%s.log" % (self.name, label))
        runner = AsyncRun.__new__(AsyncRun)
        runner.stack = self
        runner.label = label
        runner.log_path = log_path
        runner.handle = open(log_path, "w", encoding="utf-8")
        note("$ (background) %s > %s" % (" ".join(shlex.quote(part) for part in command), log_path))
        runner.proc = subprocess.Popen(
            command, cwd=self.repo, env=self.env(), stdout=runner.handle,
            stderr=subprocess.STDOUT, text=True, start_new_session=True,
        )
        return runner

    # -- commits -------------------------------------------------------------

    def commit(self, files, message):
        """Commit exactly the given paths (harness fixtures stay untracked)."""
        paths = list(files)
        for relative, content in files.items():
            target = os.path.join(self.repo, relative)
            if content is None:
                if os.path.exists(target):
                    os.remove(target)
                continue
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with open(target, "w", encoding="utf-8") as handle:
                handle.write(content)
        self.git_ok("add", "-A", "--", *paths)
        self.git_ok("commit", "-q", "-m", message)
        return self.head()

    def variant_commit(self, files, message, branch):
        """Create a commit on a temporary branch, leaving `main` where it was."""
        base = self.head()
        self.git_ok("checkout", "-q", "-B", branch, base)
        sha = self.commit(files, message)
        self.git_ok("checkout", "-q", "main")
        return sha

    # -- records and database access ----------------------------------------

    def release(self):
        return read_kv(self.release_path)

    def operation(self):
        return read_kv(self.operation_path)

    def pending_operation(self):
        phase = self.operation().get("phase")
        return phase not in (None, "complete", "aborted")

    def schema(self, expect=0):
        result = self.script("migrate.sh", "status", expect=expect, timeout=SHORT_TIMEOUT)
        status = {}
        for line in result.stdout.splitlines():
            if "=" in line:
                key, value = line.split("=", 1)
                status[key.strip()] = value.strip()
        return status

    def psql(self, sql, db=None, user=None, password=None, timeout=SHORT_TIMEOUT):
        db = db or self.secrets["POSTGRES_DB"]
        if user is None:
            user = self.secrets["POSTGRES_USER"]
            password = self.secrets["POSTGRES_PASSWORD"] if password is None else password
        valid_identifier(db, "database")
        valid_identifier(user, "role")
        args = ["exec", "-T"]
        if password:
            args += ["-e", "PGPASSWORD=%s" % password]
        statement = "psql -v ON_ERROR_STOP=1 -q -tA -h 127.0.0.1 -U %s -d %s" % (
            shlex.quote(user), shlex.quote(db))
        args += ["db", "sh", "-c", statement]
        return run_cmd(
            self.compose_args() + args, cwd=self.repo, env=self.env(), stdin=sql, timeout=timeout
        )

    def psql_ok(self, sql, **kwargs):
        return expect_ok(self.psql(sql, **kwargs), "psql failed: %s" % tail(sql, 5))

    def query_lines(self, sql, **kwargs):
        result = self.psql_ok(sql, **kwargs)
        return [line for line in result.stdout.splitlines() if line != ""]

    def query_one(self, sql, **kwargs):
        rows = self.query_lines(sql, **kwargs)
        return rows[0] if rows else None

    def query_int(self, sql, **kwargs):
        value = self.query_one(sql, **kwargs)
        truth(value is not None and re.match(r"^-?\d+$", value), "expected an integer from %r, got %r" % (sql, value))
        return int(value)

    def db_exists(self, name):
        return self.query_one("SELECT 1 FROM pg_database WHERE datname=%s" % sql_literal(name), db="postgres") == "1"

    def databases_like(self, pattern):
        return self.query_lines(
            "SELECT datname FROM pg_database WHERE datname LIKE %s ORDER BY datname" % sql_literal(pattern),
            db="postgres",
        )

    def create_database(self, name):
        if not self.db_exists(name):
            self.psql_ok('CREATE DATABASE "%s"' % name, db="postgres")

    def drop_database(self, name):
        self.psql_ok(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=%s AND pid <> pg_backend_pid()"
            % sql_literal(name), db="postgres")
        self.psql_ok('DROP DATABASE IF EXISTS "%s"' % name, db="postgres")

    def seed_users(self, count, prefix):
        values = []
        for index in range(1, count + 1):
            values.append("(gen_random_uuid(), now(), now(), %s, %s, 'synthetic')" % (
                sql_literal("%s-%03d" % (prefix, index)), sql_literal("%s-%03d@example.invalid" % (prefix, index))))
        self.psql_ok("INSERT INTO users (id, created_at, updated_at, username, email, password) VALUES %s"
                     % ", ".join(values))

    def user_count(self, prefix):
        return self.query_int("SELECT count(*) FROM users WHERE username LIKE %s" % sql_literal(prefix + "-%"))

    def seed_profile(self):
        self.psql_ok(
            "INSERT INTO training_profiles (id, created_at, updated_at, user_id) "
            "SELECT gen_random_uuid(), now(), now(), id FROM users ORDER BY username LIMIT 1")

    # -- readiness -----------------------------------------------------------

    def http_status(self, url, timeout=5):
        import urllib.error
        import urllib.request

        try:
            with urllib.request.urlopen(url, timeout=timeout) as response:
                return response.status
        except (urllib.error.URLError, OSError):
            return None

    def urls(self):
        return {
            "api": "http://127.0.0.1:%s/v1/health" % self.ports["api"],
            "web": "http://127.0.0.1:%s/" % self.ports["web"],
            "pgadmin": "http://127.0.0.1:%s/misc/ping" % self.ports["pgadmin"],
        }

    def wait_ready(self, timeout=HEALTH_TIMEOUT):
        def ready():
            if self.http_status(self.urls()["api"], 3) != 200:
                return False
            if self.http_status(self.urls()["web"], 3) not in (200, 301, 302, 404):
                return False
            if self.query_one("SELECT 1", db="postgres") != "1":
                return False
            if self.http_status(self.urls()["pgadmin"], 3) != 200:
                return False
            return True

        wait_until("the stack to become ready (api/web/db/pgadmin)", ready, timeout, interval=2)
        return self

    def wait_http(self, url, timeout=HEALTH_TIMEOUT):
        wait_until("HTTP 200 from %s" % url, lambda: self.http_status(url, 3) == 200, timeout, interval=2)

    def status(self, expect=None):
        result = self.script("status.sh", "--skip-disk", expect=expect, timeout=SHORT_TIMEOUT)
        return result.code

    def assert_healthy(self, message="stack is not healthy"):
        self.wait_ready()
        code = self.status()
        if code != 0:
            raise TestFailure("%s: scripts/status.sh exited %s" % (message, code))
        return self

    def db_healthy(self):
        return self.query_one("SELECT 1", db="postgres") == "1"

    # -- docker helpers ------------------------------------------------------

    def container_id(self, service):
        result = self.compose("ps", "-q", service, timeout=60)
        ids = [line for line in result.stdout.splitlines() if line.strip()]
        return ids[0] if ids else None

    def container_running(self, service):
        container = self.container_id(service)
        if not container:
            return False
        result = run_cmd(["docker", "inspect", "-f", "{{.State.Running}}", container], timeout=60)
        return result.stdout.strip() == "true"

    def oneoff_containers(self):
        result = run_cmd(
            ["docker", "ps", "-q", "--filter", "label=com.docker.compose.project=%s" % self.project,
             "--filter", "label=com.docker.compose.oneoff=True"],
            timeout=60,
        )
        return [line for line in result.stdout.splitlines() if line.strip()]

    def project_containers(self, all_containers=True):
        flag = "-a" if all_containers else ""
        command = ["docker", "ps"] + ([flag] if flag else []) + [
            "--filter", "label=com.docker.compose.project=%s" % self.project,
            "--format", "{{.ID}}",
        ]
        return [line for line in run_cmd(command, timeout=60).stdout.splitlines() if line.strip()]

    def assert_no_project_resources(self, message="project should have no resources"):
        containers = self.project_containers()
        if containers:
            raise TestFailure("%s (containers: %s)" % (message, " ".join(containers)))
        volumes = run_cmd(["docker", "volume", "ls", "-q", "--filter",
                           "label=com.docker.compose.project=%s" % self.project], timeout=60).stdout.strip()
        if volumes:
            raise TestFailure("%s (volumes: %s)" % (message, volumes.split()))
        networks = run_cmd(["docker", "network", "ls", "-q", "--filter",
                            "label=com.docker.compose.project=%s" % self.project], timeout=60).stdout.strip()
        if networks:
            raise TestFailure("%s (networks: %s)" % (message, networks.split()))

    # -- backups -------------------------------------------------------------

    def backup(self, *extra, timeout=DEPLOY_TIMEOUT):
        result = self.script("backup.sh", "--print-path", *extra, timeout=timeout)
        paths = [line.strip() for line in result.stdout.splitlines() if line.strip().endswith(".sql.gz")]
        truth(paths, "backup.sh --print-path did not print an archive path:\n%s" % result.describe())
        archive = paths[-1]
        truth(os.path.isfile(archive), "backup archive does not exist: %s" % archive)
        self.validate_backup(archive)
        return archive

    def validate_backup(self, archive):
        manifest_path = archive[: -len(".sql.gz")] + ".json"
        truth(os.path.isfile(manifest_path), "backup manifest missing for %s" % archive)
        with open(manifest_path, "r", encoding="utf-8") as handle:
            manifest = json.load(handle)
        equal(manifest.get("version"), 1, "backup manifest version")
        equal(manifest.get("format"), "pg_dump-plain-gzip", "backup manifest format")
        equal(manifest.get("database"), self.secrets["POSTGRES_DB"], "backup manifest database")
        truth(re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$", manifest.get("recovery_point", "")),
              "backup manifest recovery point: %r" % manifest.get("recovery_point"))
        equal(manifest.get("sha256"), sha256_file(archive), "backup manifest checksum")
        equal(manifest.get("size_bytes"), os.path.getsize(archive), "backup manifest size")
        truth(gzip_complete(archive), "backup archive is not a complete gzip pg_dump: %s" % archive)
        return manifest

    def restore_archive_into(self, archive, database):
        self.create_database(database)
        with gzip.open(archive, "rt", errors="replace") as handle:
            sql = handle.read()
        result = self.psql(sql, db=database, timeout=OP_TIMEOUT)
        expect_ok(result, "loading %s into %s failed" % (archive, database))
        return database

    def list_backups(self):
        if not os.path.isdir(self.backup_dir):
            return []
        return sorted(
            os.path.join(self.backup_dir, name)
            for name in os.listdir(self.backup_dir)
            if name.endswith(".sql.gz") and os.path.isfile(os.path.join(self.backup_dir, name))
        )

    # -- deployment actions --------------------------------------------------

    def deploy(self, timeout=HEALTH_TIMEOUT):
        self.script("deploy.sh", "--yes", "--timeout", str(timeout), expect=0, timeout=DEPLOY_TIMEOUT)
        self.wait_ready()
        return self

    def build(self, *services):
        args = ["build"] + list(services)
        self.compose_ok(*args, timeout=BUILD_TIMEOUT)
        return self

    def compose_verify(self, expect=0, extra_env=None, db=None):
        args = ["run", "--rm", "--no-deps", "-T"]
        if db:
            args += ["-e", "DB_NAME=%s" % db]
        for key, value in (extra_env or {}).items():
            args += ["-e", "%s=%s" % (key, value)]
        args += ["backend", "verify"]
        return self.compose(*args, timeout=SHORT_TIMEOUT)

    def compose_serve(self, expect=0, extra_env=None, db=None, timeout=120):
        args = ["run", "--rm", "--no-deps", "-T"]
        if db:
            args += ["-e", "DB_NAME=%s" % db]
        for key, value in (extra_env or {}).items():
            args += ["-e", "%s=%s" % (key, value)]
        args += ["backend", "serve"]
        return self.compose(*args, timeout=timeout)

    # -- operation record helpers -------------------------------------------

    def wait_operation_phase(self, phases, timeout=OP_TIMEOUT):
        if isinstance(phases, str):
            phases = {phases}
        return wait_until(
            "operation record phase in %s" % sorted(phases),
            lambda: read_kv(self.operation_path).get("phase") in phases,
            timeout,
            interval=0.02,
        )

    def wait_operation_field(self, key, value, timeout=OP_TIMEOUT):
        return wait_until(
            "operation record %s=%s" % (key, value),
            lambda: read_kv(self.operation_path).get(key) == value,
            timeout,
            interval=0.02,
        )

    # -- teardown ------------------------------------------------------------

    def cleanup(self):
        if not self.prepared:
            return
        note("cleaning up %s" % self.project)
        down = run_cmd(
            self.compose_args() + ["down", "-v", "--remove-orphans", "--rmi", "local"],
            cwd=self.repo, env=self.env(), timeout=600,
        )
        if down.code != 0:
            note("compose down returned %s" % down.code)
        for container in self.project_containers():
            run_cmd(["docker", "rm", "-f", container], timeout=120)
        for kind, flag in (("volume", "ls"), ("network", "ls")):
            listing = run_cmd(["docker", kind, "ls", "-q", "--filter",
                               "label=com.docker.compose.project=%s" % self.project], timeout=60)
            for name in listing.stdout.split():
                run_cmd(["docker", kind, "rm"] + (["-f"] if kind == "network" else []) + [name], timeout=60)
        self.remove_tree(self.dir)

    @staticmethod
    def remove_tree(path):
        shutil.rmtree(path, ignore_errors=True)
        if not os.path.exists(path):
            return
        # PostgreSQL data directories are created root-owned inside the bind mount.
        run_cmd(
            ["docker", "run", "--rm", "-u", "0", "-v", "%s:/cleanup" % os.path.abspath(path),
             "postgres:18.7-alpine3.24", "sh", "-c", "rm -rf /cleanup/* /cleanup/.[!.]* 2>/dev/null || true"],
            timeout=180,
        )
        shutil.rmtree(path, ignore_errors=True)


# ---------------------------------------------------------------------------
# suite
# ---------------------------------------------------------------------------

class Suite:
    def __init__(self, args):
        self.args = args
        self.tag = "mwit-%s" % uuid.uuid4().hex[:8]
        self.run_dir = tempfile.mkdtemp(prefix="morsewell-integration-", dir="/tmp")
        self.log_dir = os.path.join(self.run_dir, "logs")
        os.makedirs(self.log_dir)
        self.candidate_dir = os.path.join(self.run_dir, "candidate")
        self.candidate_sha = None
        self.stacks = []
        self.test_log = None

    # -- isolation checks ----------------------------------------------------

    def certify_isolation(self):
        import platform

        truth(platform.system() == "Linux", "the integration suite must run on the Linux deployment host (found %s)" % platform.system())
        equal(os.path.realpath("/tmp").startswith("/tmp"), True, "unexpected /tmp resolution")
        docker_host = os.environ.get("DOCKER_HOST", "")
        if docker_host:
            normalised = docker_host.removeprefix("unix://")
            truth(
                normalised in ("/var/run/docker.sock", "/run/docker.sock"),
                "refusing to run: DOCKER_HOST=%r does not point at the local default Docker socket" % docker_host,
            )
        for command in ("docker", "git", "flock", "openssl", "gzip", "sha256sum"):
            truth(shutil.which(command), "required command not found on PATH: %s" % command)
        expect_ok(run_cmd(["docker", "info"], timeout=120), "cannot talk to the local Docker daemon")
        version = run_cmd(["docker", "compose", "version"], timeout=120)
        expect_ok(version, "docker compose v2 plugin is required")
        truth(subprocess.run(["git", "-C", REPO_ROOT, "rev-parse", "--git-dir"],
                             capture_output=True).returncode == 0,
              "%s is not a git checkout" % REPO_ROOT)
        say("Isolation certification")
        say("  linux host: yes")
        say("  docker daemon: local default socket (docker %s)" % run_cmd(
            ["docker", "version", "--format", "{{.Server.Version}}"], timeout=120).stdout.strip())
        say("  run directory: %s" % self.run_dir)
        say("  compose project prefix: %s-*" % self.tag)
        say("  the suite will not touch any container/volume it did not create")

    def prepare_candidate(self):
        status = run_cmd(["git", "-C", REPO_ROOT, "status", "--short"], timeout=120)
        say("Snapshotting the working tree as the candidate revision")
        self.candidate_sha, count = snapshot_candidate(REPO_ROOT, self.candidate_dir)
        say("  candidate commit: %s (%d files)" % (self.candidate_sha, count))
        say("  source HEAD: %s" % run_cmd(["git", "-C", REPO_ROOT, "rev-parse", "HEAD"], timeout=120).stdout.strip())
        tracked = [line for line in status.stdout.splitlines() if line.strip()]
        say("  source working tree has %d uncommitted path(s); they are included in the snapshot" % len(tracked))

    def stack(self, name):
        prepared = Stack(self, name).prepare()
        self.stacks.append(prepared)
        return prepared

    # -- test execution ------------------------------------------------------

    def run_test(self, name, function):
        log_path = os.path.join(self.log_dir, "%s.log" % name)
        handle = open(log_path, "w", encoding="utf-8")
        global _CURRENT_LOG
        _CURRENT_LOG = handle
        started_stacks = len(self.stacks)
        start = time.monotonic()
        say("")
        say("=" * 78)
        say("TEST %s" % name)
        say("=" * 78)
        try:
            function(self)
            duration = time.monotonic() - start
            say("PASS %s (%.1fs)" % (name, duration))
            return True, duration
        except TestFailure as error:
            duration = time.monotonic() - start
            say("FAIL %s (%.1fs): %s" % (name, duration, error))
            if not _VERBOSE:
                say(tail(str(error), 40))
            return False, duration
        except Exception as error:  # noqa: BLE001
            duration = time.monotonic() - start
            say("FAIL %s (%.1fs): unexpected %s: %s" % (name, duration, type(error).__name__, error))
            traceback.print_exc()
            return False, duration
        finally:
            _CURRENT_LOG = None
            handle.flush()
            handle.close()
            if not self.args.keep:
                for stack in self.stacks[started_stacks:]:
                    try:
                        stack.cleanup()
                    except Exception as error:  # noqa: BLE001
                        say("  cleanup warning for %s: %s" % (stack.name, error))
                del self.stacks[started_stacks:]
            else:
                for stack in self.stacks[started_stacks:]:
                    say("  kept: project=%s checkout=%s logs=%s" % (
                        stack.project, stack.repo, os.path.join(self.log_dir, stack.name + ".log")))

    def cleanup(self):
        if not self.args.keep:
            for stack in self.stacks:
                try:
                    stack.cleanup()
                except Exception as error:  # noqa: BLE001
                    say("cleanup warning for %s: %s" % (stack.name, error))
            self.stacks = []
            self.remove_run_dir()
        else:
            say("")
            say("Keeping generated resources because --keep was given:")
            for stack in self.stacks:
                say("  project %s: docker compose --project-name %s down -v --rmi local" % (stack.project, stack.project))
            say("  run directory: %s" % self.run_dir)

    def remove_run_dir(self):
        Stack.remove_tree(self.run_dir)

    def sweep_own_resources(self):
        """Last-resort check: remove only resources labelled with our run tag."""
        listing = run_cmd(
            ["docker", "ps", "-a", "--format",
             '{{.Label "com.docker.compose.project"}}|{{.ID}}|{{.Names}}'],
            timeout=120,
        )
        for line in listing.stdout.splitlines():
            project, _, rest = line.partition("|")
            if not project.startswith(self.tag):
                continue
            _, _, name = rest.partition("|")
            say("removing leftover container %s (%s)" % (name, project))
            run_cmd(["docker", "rm", "-f", name], timeout=120)
        for kind in ("volume", "network"):
            listing = run_cmd(
                ["docker", kind, "ls", "--format",
                 '{{.Label "com.docker.compose.project"}}|{{.Name}}'],
                timeout=120,
            )
            for line in listing.stdout.splitlines():
                project, _, name = line.partition("|")
                if not name or not project.startswith(self.tag):
                    continue
                say("removing leftover %s %s (%s)" % (kind, name, project))
                run_cmd(["docker", kind, "rm", "-f", name], timeout=120)


# ---------------------------------------------------------------------------
# shared assertions used by several scenarios
# ---------------------------------------------------------------------------

def assert_no_change_markers(stack, message):
    truth(not stack.pending_operation(), "%s (operation record: %s)" % (message, stack.operation()))
    stack.assert_no_project_resources(message)
    truth(not os.path.isfile(stack.release_path), "%s (release record was written)" % message)


def assert_schema_current(stack, expected_version=None):
    status = stack.schema()
    equal(status.get("database_version"), status.get("required_version"),
          "database schema version should equal the required version: %s" % status)
    required = status.get("required_version")
    truth(required is not None and required.isdigit(), "could not read required version: %s" % status)
    if expected_version is not None:
        equal(status.get("database_version"), str(expected_version), "database schema version")
    return int(required)


def assert_database_version(stack, expected, message="database schema version"):
    """Read migrate status without requiring the checkout's binary to agree.

    Used after a failed/interrupted migration where the checkout intentionally
    requires a newer version than the database has applied.
    """
    status = stack.schema(expect=None)
    equal(status.get("database_version"), str(expected), message)
    return status


def assert_release(stack, revision=None, schema_version=None):
    release = stack.release()
    truth(release, "no release record was written")
    if revision is not None:
        equal(release.get("revision"), revision, "release revision")
    if schema_version is not None:
        equal(release.get("schema_version"), str(schema_version), "recorded release schema version")
    equal(release.get("environment"), "test", "release environment")
    return release


def assert_history_count(stack, count):
    equal(stack.query_int("SELECT count(*) FROM schema_migrations"), count,
          "schema_migrations row count")


# ---------------------------------------------------------------------------
# scenarios
# ---------------------------------------------------------------------------

def test_fresh_deployment(suite):
    """a. Fresh deployment succeeds, services healthy, release + schema recorded."""
    stack = suite.stack("fresh_deployment").deploy()
    assert stack.status() == 0
    required = assert_schema_current(stack)
    assert_release(stack, revision=stack.head(), schema_version=required)
    assert_history_count(stack, 2)
    equal(stack.query_one("SELECT count(*) FROM schema_migrations WHERE version = %d" % required),
          "1", "required migration history row")
    for service in ("db", "backend", "frontend", "pgadmin"):
        truth(stack.container_running(service), "%s container is not running after deploy" % service)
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

    baseline_path = os.path.join(stack.repo, "backend", "internal", "databases", "migrations", "0001_baseline.sql")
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
    adopt = stack.script("migrate.sh", "adopt", "--yes", timeout=OP_TIMEOUT)
    contains(adopt.out, "adopted_version=1", "adopt should stamp the baseline")
    assert_schema_current(stack)
    assert_history_count(stack, 2)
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
            "version=1\nrevision=%s\nenvironment=test\nschema_version=2\noperation=manual\n"
            "recorded_at=%s\n" % (stack.base(), time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())))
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
    pinned = [name for name in os.listdir(stack.pinned_dir)] if os.path.isdir(stack.pinned_dir) else []
    truth(pinned, "update should keep a pinned pre-update backup")


def test_wrong_target_refusal(suite):
    """c. MORSEWELL_EXPECT_ENV mismatch and enrollment repository mismatch."""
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


def test_concurrent_operation_refusal(suite):
    """d. A held operation lock refuses a mutating command without changing state."""
    stack = suite.stack("concurrent_operation_refusal")
    lock_path = os.path.join(stack.repo, ".morsewell-operation.lock")
    handle = open(lock_path, "w+")
    fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    try:
        refused = stack.script("deploy.sh", "--yes", expect=1, timeout=SHORT_TIMEOUT)
        contains(refused.out, "another operation is already running",
                 "concurrent deploy must be refused by the operation lock")
        truth(not os.path.exists(stack.operation_path), "refused operation must not write an operation record")
        stack.assert_no_project_resources("refused operation must not create containers or volumes")
        truth(not os.path.isdir(stack.data_path), "refused operation must not create the data directory")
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


def test_invalid_config_and_low_disk_refusal(suite):
    """e. Invalid .env and insufficient disk are refused before any change."""
    stack = suite.stack("invalid_config_and_low_disk_refusal")
    expect_ok(stack.script("check-env.sh", timeout=SHORT_TIMEOUT), "valid synthetic .env should be accepted")

    lines = []
    for key, _value in stack.env_lines():
        if key == "APP_DB_USER":
            lines.append("APP_DB_USER=%s" % stack.secrets["POSTGRES_USER"])
        elif key == "CLOUDFLARED_TUNNEL_TOKEN":
            lines.append("CLOUDFLARED_TUNNEL_TOKEN=")
        else:
            lines.append("%s=%s" % (key, dict(stack.env_lines())[key]))
    with open(stack.env_path, "w", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")
    os.chmod(stack.env_path, 0o600)

    bad_env = stack.script("check-env.sh", expect=1, timeout=SHORT_TIMEOUT)
    contains(bad_env.out, "APP_DB_USER must differ from POSTGRES_USER", "check-env should reject the admin runtime role")
    deploy = stack.script("deploy.sh", "--yes", expect=1, timeout=SHORT_TIMEOUT)
    contains(deploy.out, "fix the problems above", "deploy should refuse an invalid .env")
    assert_no_change_markers(stack, "invalid .env refusal changed state")

    stack.write_env()
    stub_dir = os.path.join(stack.dir, "stub-bin")
    os.makedirs(stub_dir)
    stub = os.path.join(stub_dir, "df")
    with open(stub, "w", encoding="utf-8") as handle:
        handle.write(
            "#!/usr/bin/env bash\n"
            "case \"$*\" in\n"
            "  *-Pm*) printf 'Filesystem 1048576-blocks Used Available Capacity Mounted on\\nstub 100 88 12 88%% /\\n' ;;\n"
            "  *-Pi*) printf 'Filesystem Inodes IUsed IFree IUse%% Mounted on\\nstub 100 95 5 95%% /\\n' ;;\n"
            "  *) exec /usr/bin/df \"$@\" ;;\n"
            "esac\n")
    os.chmod(stub, 0o755)
    low_disk = stack.script("deploy.sh", "--yes", expect=1, timeout=SHORT_TIMEOUT,
                            extra_env={"PATH": stub_dir + os.pathsep + os.environ.get("PATH", "")})
    contains(low_disk.out, "MiB free; at least", "low disk must be refused before deployment")
    assert_no_change_markers(stack, "low-disk refusal changed state")
    truth(not os.path.isdir(stack.data_path), "low-disk refusal must not create the database data directory")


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
    equal(stack.head(), stack.base(), "failed update must restore the previous checkout")
    stack.wait_ready()
    assert_release(stack, revision=released["revision"], schema_version=released["schema_version"])
    equal(stack.user_count("preserve"), 3, "failed update must preserve database rows")
    equal(len(stack.list_backups()), backup_count, "failed build must not publish a backup")
    equal(stack.operation().get("phase"), "aborted", "failed update operation should be marked aborted")
    truth(not stack.pending_operation(), "aborted operation must not remain pending")
    for service, container in container_ids.items():
        equal(stack.container_id(service), container, "%s container must not be replaced by a failed update" % service)
    equal(stack.status(), 0, 'status.sh should report ready after the failed deployment was aborted')


def test_transactional_migration_failure(suite):
    """g. A malformed migration rolls back; a later valid migration applies."""
    stack = suite.stack("transactional_migration_failure").deploy()
    stack.seed_users(2, "txn")
    base_version = assert_schema_current(stack)

    bad_sha = stack.variant_commit(
        {"backend/internal/databases/migrations/0003_bad_statement.sql":
         "CREATE TABLE it_transaction_partial (id integer);\nSELECT no_such_function_here();\n"},
        "malformed migration", "bad-migration")
    stack.git_ok("checkout", "-q", "--detach", bad_sha)
    stack.build("backend")
    failed = stack.script("migrate.sh", "up", expect=1, timeout=OP_TIMEOUT)
    contains(failed.out, "0003_bad_statement", "the failing migration should be named in the error")
    assert_database_version(stack, base_version, "failed migration must not change the applied schema version")
    equal(stack.query_one("SELECT to_regclass('public.it_transaction_partial') IS NOT NULL"), "f",
          "failed migration must not leave partial objects")
    assert_history_count(stack, base_version)
    equal(stack.user_count("txn"), 2, "failed migration must preserve data")

    stack.reset_to_base()
    good_sha = stack.variant_commit(
        {"backend/internal/databases/migrations/0003_good_schema.sql":
         "CREATE TABLE it_transaction_committed (id integer PRIMARY KEY);\n"},
        "valid migration", "good-migration")
    stack.git_ok("checkout", "-q", "--detach", good_sha)
    stack.build("backend")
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
        {"backend/internal/databases/migrations/0003_slow_step.sql":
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
    contains(recover.out, "aborted", "recover should abort the interrupted update")
    equal(stack.head(), stack.base(), "recover should restore the recorded release checkout")
    equal(stack.operation().get("phase"), "aborted", "recovered operation should be aborted")
    assert_release(stack, revision=released["revision"], schema_version=released["schema_version"])
    equal(stack.user_count("interrupt"), 2, "recover must not touch data")
    equal(stack.status(), 0, 'status.sh should report ready after recovering the interrupted update')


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

    corrupt = os.path.join(variants, "morsewell_corrupt.sql.gz")
    flipped = bytearray(payload)
    flipped[len(flipped) // 2] ^= 0xFF
    with open(corrupt, "wb") as handle:
        handle.write(flipped)
    shutil.copy(good_manifest, corrupt[: -len(".sql.gz")] + ".json")

    truncated = os.path.join(variants, "morsewell_truncated.sql.gz")
    with open(truncated, "wb") as handle:
        handle.write(payload[: len(payload) // 2])
    shutil.copy(good_manifest, truncated[: -len(".sql.gz")] + ".json")

    tampered = os.path.join(variants, "morsewell_tampered.sql.gz")
    shutil.copy(good, tampered)
    with open(good_manifest, "r", encoding="utf-8") as handle:
        manifest_text = handle.read()
    # Keep the production manifest layout; only the recorded checksum is tampered with.
    tampered_text, replaced = re.subn(r'("sha256":")[0-9a-f]{64}"', r'\g<1>' + "0" * 64 + '"', manifest_text)
    truth(replaced == 1, "fixture could not tamper with the manifest checksum")
    with open(tampered[: -len(".sql.gz")] + ".json", "w", encoding="utf-8") as handle:
        handle.write(tampered_text)
    tampered_manifest = tampered[: -len(".sql.gz")] + ".json"

    no_manifest = os.path.join(variants, "morsewell_no_manifest.sql.gz")
    shutil.copy(good, no_manifest)

    for path in (corrupt, truncated, tampered, tampered_manifest, no_manifest):
        if path.endswith(".json") or "no_manifest" in path:
            continue
        os.chmod(path, 0o600)
    for path in (corrupt, truncated, tampered):
        os.chmod(path[: -len(".sql.gz")] + ".json", 0o600)
    os.chmod(no_manifest, 0o600)

    databases_before = stack.query_lines("SELECT datname FROM pg_database ORDER BY datname", db="postgres")
    cases = [
        (corrupt, "checksum mismatch", "corrupted archive"),
        (truncated, "checksum mismatch", "truncated archive"),
        (tampered, "checksum mismatch", "tampered manifest checksum"),
        (no_manifest, "has no manifest", "missing manifest"),
    ]
    for path, needle, label in cases:
        refused = stack.script("restore.sh", "--file", path, "--yes", expect=1, timeout=OP_TIMEOUT)
        contains(refused.out, needle, "%s must be refused" % label)
        truth(not stack.pending_operation(), "%s refusal must not record a pending operation" % label)
        equal(stack.query_lines("SELECT datname FROM pg_database ORDER BY datname", db="postgres"),
              databases_before, "%s refusal must not create or drop databases" % label)
    equal(stack.databases_like("%_restore_%"), [], "no staging database should exist after refusals")
    equal(stack.status(), 0, "the live deployment must remain healthy")
    equal(stack.user_count("corrupt"), 2, "refusals must not modify data")


def test_restore_separate_database_and_update_after(suite):
    """l. Restore into a separate database, cut over, then update and back up."""
    stack = suite.stack("restore_separate_database_and_update_after").deploy()
    stack.seed_users(5, "restore")
    archive = stack.backup()
    stack.seed_users(2, "late")
    equal(stack.user_count("restore"), 5, "seed rows before backup")
    equal(stack.user_count("late"), 2, "rows written after the backup")

    # Rehearsal (--check): restore + verify into a separate database, no cutover.
    rehearsal = stack.script("restore.sh", archive, "--check", "--yes", timeout=DEPLOY_TIMEOUT)
    contains(rehearsal.out, "restore rehearsal passed", "restore --check rehearsal should verify and stop")
    equal(stack.databases_like("%%_restore_%%"), [], "rehearsal should drop its staging database")
    truth(not stack.pending_operation(), "rehearsal should not leave a pending operation")
    equal(stack.user_count("restore"), 5, "rehearsal must not touch the live data")
    equal(stack.user_count("late"), 2, "rehearsal must not touch the live data")
    stack.wait_ready()

    restored = stack.script("restore.sh", archive, "--yes", timeout=DEPLOY_TIMEOUT)
    contains(restored.out, "restore complete", "restore should complete")
    record = stack.operation()
    live_db = record.get("live_db")
    previous_db = record.get("previous_db")
    truth(live_db and previous_db, "restore operation record should name both databases: %s" % record)
    equal(record.get("phase"), "complete", "restore operation phase")
    truth(not stack.pending_operation(), "restore left a pending operation")

    stack.wait_ready()
    assert_schema_current(stack)
    equal(stack.user_count("restore"), 5, "restored live database should contain the backup rows")
    equal(stack.user_count("late"), 0, "restored live database must not contain post-backup writes")
    truth(stack.db_exists(previous_db), "previous database should be retained: %s" % previous_db)
    equal(stack.query_int("SELECT count(*) FROM users WHERE username LIKE 'late-%'", db=previous_db), 2,
          "previous database should keep the pre-restore data")
    equal(sorted(stack.databases_like("%s%%" % live_db)), sorted([live_db, previous_db]),
          "live and previous databases should be the only databases for this installation")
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
    contains(recover.out, "aborted", "recover should abort the pre-cutover restore")
    equal(stack.operation().get("phase"), "aborted", "pre-cutover abort phase")
    truth(not stack.db_exists(staging), "recovery should remove the staging database %s" % staging)
    equal(stack.user_count("mrestore"), 5, "pre-cutover abort must keep the live data")
    equal(stack.user_count("mafter"), 2, "pre-cutover abort must keep post-backup live writes")
    equal(stack.status(), 0, 'status.sh should report ready after the pre-cutover abort')

    # -- m2: kill restore around the cutover renames ---------------------------
    second = stack.script_async("restore.sh", archive, "--yes", label="restore-cutover")
    stack.wait_operation_phase("cutover", timeout=OP_TIMEOUT)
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
    contains(recover.out, "previous database retained", "recover should report the retained previous database")
    truth(not stack.pending_operation(), "recover should finalise the interrupted cutover")
    equal(stack.operation().get("phase"), "complete", "recovered cutover operation phase")
    truth(stack.db_exists(previous_db), "the previous database should be retained after recovery")
    equal(stack.query_int("SELECT count(*) FROM users WHERE username LIKE 'mafter-%'", db=previous_db), 2,
          "the previous database should keep the pre-cutover data")
    stack.wait_ready()
    equal(stack.user_count("mrestore"), 5, "recovered live database should contain the restored rows")
    equal(stack.user_count("mafter"), 0, "recovered live database should be the restored snapshot")
    equal(sorted(stack.databases_like("%s%%" % live_db)), sorted([live_db, previous_db]),
          "recovery should retain exactly the live and previous databases")
    equal(stack.status(), 0, 'status.sh should report ready after recovering the cutover')
    assert_release(stack, revision=stack.base(), schema_version=assert_schema_current(stack))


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


TESTS = [
    ("fresh_deployment", test_fresh_deployment),
    ("existing_installation_adoption_upgrade", test_existing_installation_adoption_upgrade),
    ("wrong_target_refusal", test_wrong_target_refusal),
    ("concurrent_operation_refusal", test_concurrent_operation_refusal),
    ("invalid_config_and_low_disk_refusal", test_invalid_config_and_low_disk_refusal),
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
    global _VERBOSE
    parser = argparse.ArgumentParser(
        description="Disposable real-Docker integration verification for the Morsewell deployment tooling.")
    parser.add_argument("--only", action="append", metavar="PATTERN", default=None,
                        help="run only tests whose name matches this regular expression (repeatable)")
    parser.add_argument("--keep", action="store_true",
                        help="keep the temporary checkout, containers, volumes and logs for inspection")
    parser.add_argument("--verbose", action="store_true", help="stream script output to the console")
    parser.add_argument("--list", action="store_true", help="list test names and exit")
    args = parser.parse_args(argv)
    _VERBOSE = args.verbose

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
