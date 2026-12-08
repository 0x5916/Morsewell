"""Reusable harness for the disposable Morsewell deployment integration suite.

This module owns isolation certification, the candidate snapshot, the real
Compose/PostgreSQL application stack fixture, command execution and the shared
assertions. The scenarios and command-line entry point live in integration.py;
keeping the harness here makes both files navigable and lets other disposable
checks reuse the same primitives.

It performs destructive work only inside a unique Compose project and temporary
directories it creates itself, and it removes only its own resources.
"""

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
        self.last_backup_result = None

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

    def lock_path(self):
        """The deployment lock is derived from the enrolled data path, so any
        checkout enrolled for the same deployment shares it."""
        return self.data_path + ".lock"

    def second_checkout(self):
        """Copy this checkout and enroll it for the same data directory.

        Returns (repository, env_file, manifest_path). Used to prove that a
        second checkout cannot bypass the deployment-scoped operation lock.
        """
        destination = self.repo + "-second"
        self.remove_tree(destination)
        shutil.copytree(self.repo, destination, symlinks=True)
        env_path = os.path.join(destination, ENV_BASENAME)
        manifest_path = os.path.join(destination, ".morsewell-deployment.json")
        os.makedirs(os.path.join(destination, "backups"), exist_ok=True)
        manifest = {
            "version": 1,
            "environment": "test",
            "project": self.project,
            "repository": os.path.realpath(destination),
            "env_file": env_path,
            "backup_dir": os.path.join(destination, "backups"),
            "data_path": self.data_path,
        }
        with open(manifest_path, "w", encoding="utf-8") as handle:
            json.dump(manifest, handle, indent=2)
            handle.write("\n")
        os.chmod(manifest_path, 0o600)
        return destination, env_path, manifest_path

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

    def status(self, expect=None):
        result = self.script("status.sh", "--skip-disk", expect=expect, timeout=SHORT_TIMEOUT)
        return result.code

    def db_healthy(self):
        return self.query_one("SELECT 1", db="postgres") == "1"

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

    def container_env(self, service):
        container = self.container_id(service)
        if not container:
            return {}
        result = run_cmd(["docker", "inspect", "-f", "{{range .Config.Env}}{{println .}}{{end}}", container], timeout=60)
        values = {}
        for line in result.stdout.splitlines():
            if "=" in line:
                key, value = line.split("=", 1)
                values[key] = value
        return values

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
        self.last_backup_result = result
        self.validate_backup(archive)
        return archive

    def validate_backup(self, archive):
        manifest_path = archive[: -len(".sql.gz")] + ".json"
        truth(os.path.isfile(manifest_path), "backup manifest missing for %s" % archive)
        with open(manifest_path, "r", encoding="utf-8") as handle:
            manifest = json.load(handle)
        equal(manifest.get("version"), 1, "backup manifest version")
        equal(manifest.get("format"), "pg_dump-plain-gzip", "backup manifest format")
        equal(manifest.get("archive"), os.path.basename(archive), "backup manifest archive")
        equal(manifest.get("database"), self.secrets["POSTGRES_DB"], "backup manifest database")
        equal(manifest.get("environment"), "test", "backup manifest environment")
        equal(manifest.get("project"), self.project, "backup manifest project")
        truth(re.match(r"^[A-Za-z0-9._-]{8,64}$", manifest.get("deployment_id", "")),
              "backup manifest deployment provenance: %r" % manifest.get("deployment_id"))
        truth(re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$", manifest.get("recovery_point", "")),
              "backup manifest recovery point: %r" % manifest.get("recovery_point"))
        truth(re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$", manifest.get("dump_completed", "")),
              "backup manifest completion time: %r" % manifest.get("dump_completed"))
        equal(manifest.get("sha256"), sha256_file(archive), "backup manifest checksum")
        equal(manifest.get("size_bytes"), os.path.getsize(archive), "backup manifest size")
        truth(gzip_complete(archive), "backup archive is not a complete gzip pg_dump: %s" % archive)
        equal(os.stat(archive).st_mode & 0o777, 0o600, "backup archive permissions")
        equal(os.stat(manifest_path).st_mode & 0o777, 0o600, "backup manifest permissions")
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
