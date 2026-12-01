#!/usr/bin/env python3
"""Phase A checks on a certified, empty and disposable Linux Docker host."""

import gzip
import json
import os
from pathlib import Path
import shutil
import signal
import stat
import subprocess
import tempfile
import time

REPO = Path(__file__).resolve().parents[2]
PROJECT = "morsewell_identity_fixture"
SOCKET = "unix:///var/run/docker.sock"
IMAGE = "postgres:18.7-alpine3.24"


def run(*args, check=True, **kwargs):
    return subprocess.run(args, text=True, capture_output=True, check=check, timeout=90, **kwargs)


def checkout_regression(root, compose_file, docker, psql, canary):
    def git(*args):
        return run("git", "-C", str(root), *args).stdout.strip()

    def commit(branch, text):
        git("checkout", "-b", branch)
        compose_file.write_text(text)
        git("commit", "-am", branch)
        git("checkout", "main")

    git("init", "-b", "main")
    git("config", "user.name", "Disposable fixture")
    git("config", "user.email", "fixture@example.invalid")
    validator = root/"scripts/check-env.sh"
    validator.write_text("#!/bin/sh\nexit 0\n")
    helper = root/"scripts/lib/deployment.py"
    content = helper.read_bytes()
    # The legacy commit models the executable file absent from pre-Phase-A history.
    helper.unlink()
    git("add", "--", "scripts", compose_file.name)
    git("commit", "-m", "legacy operational tree")
    git("branch", "legacy")
    git("tag", "legacy-release")
    legacy = git("rev-parse", "HEAD")
    helper.write_bytes(content)
    git("add", "--", str(helper))
    git("commit", "-m", "enrolled operational tree")
    original = git("rev-parse", "HEAD")
    config = compose_file.read_text()
    commit("invalid-compose", config + "\nbroken: [\n")
    commit("wrong-endpoint", config.replace("127.0.0.1:8180/v1", "127.0.0.1:8181/v1"))
    git("checkout", "-b", "changed-tuner")
    (root/"db").mkdir()
    (root/"db/tune.sh").write_text("#!/bin/sh\nexit 1\n")
    git("add", "db/tune.sh")
    git("commit", "-m", "incompatible tuning helper")
    git("checkout", "main")

    def resources():
        return (sorted(run(*docker, "ps", "-aq", "--no-trunc").stdout.splitlines()),
                sorted(run(*docker, "image", "ls", "-a", "--no-trunc", "--format", "{{.ID}} {{.Repository}}:{{.Tag}}").stdout.splitlines()),
                run(*psql, "-c", "SELECT user_id,score FROM progress").stdout,
                tuple(sorted(p.name for p in (root/"backups").iterdir())))

    before = resources()
    for ref, category in (
        ("legacy", "target changes managed operational files"),
        ("legacy-release", "target changes managed operational files"),
        (legacy, "target changes managed operational files"),
        ("changed-tuner", "target changes managed operational files"),
        ("invalid-compose", "effective Compose configuration is invalid"),
        ("wrong-endpoint", "application endpoints or test-environment setting"),
    ):
        attachment = "HEAD" if ref == "wrong-endpoint" else "main"
        if attachment == "HEAD":
            git("checkout", "--detach", original)
        result = run("bash", str(root/"scripts/update.sh"), "--ref", ref, "--auto-rollback", "--yes", check=False)
        assert result.returncode == 1 and category in result.stderr, f"updater should refuse {ref} for {category}"
        assert canary not in result.stdout + result.stderr
        assert git("rev-parse", "HEAD") == original
        assert git("rev-parse", "refs/heads/main") == original
        assert git("rev-parse", "--abbrev-ref", "HEAD") == attachment
        assert helper.read_bytes() == content and git("status", "--porcelain", "-uno") == ""
        after = resources()
        assert after == before, (ref, [label for label, old, new in zip(
            ("containers", "images", "database", "backups"), before, after) if old != new])
        assert not (root/".deploy-state").exists()
        print(f"PASS updater refused {ref} ({category}); original {attachment} checkout, scripts and resources preserved", flush=True)
    git("checkout", "main")
    blocker = run(*docker, "run", "--rm", "-d", "--tmpfs", "/var/lib/postgresql",
                  "-p", "127.0.0.1:8180:8080", IMAGE, "sleep", "60").stdout.strip()
    try:
        before = resources()
        result = run("bash", str(root/"scripts/update.sh"), "--ref", original, "--yes", check=False)
        assert result.returncode == 1 and "published host port 8180" in result.stderr, (
            f"port fixture did not reach the expected refusal (exit {result.returncode})"
        )
        assert canary not in result.stdout + result.stderr
        assert git("rev-parse", "HEAD") == original and git("rev-parse", "--abbrev-ref", "HEAD") == "main"
        assert helper.read_bytes() == content and resources() == before and not (root/".deploy-state").exists()
        print("PASS updater restores original attached checkout on a real published-port conflict", flush=True)
    finally:
        run(*docker, "rm", "-fv", blocker)


def release_regression(root, compose_file, docker, compose, psql, manifest, canary):
    run(*compose, "down", "--volumes")
    (root/"lifecycle-data").mkdir(mode=0o755)
    manifest["database"]["data_path"] = str(root/"lifecycle-data")
    nginx = "nginx:1.31.8-alpine"
    manifest["ports"].append(["pgadmin", "127.0.0.1", "5050", "80", "tcp"])
    (root/".morsewell-deployment.json").write_text(json.dumps(manifest))
    backend = ["sh", "-c", 'sed -i "s/listen *80;/listen 8080;/" /etc/nginx/conf.d/default.conf; '
               'mkdir -p /usr/share/nginx/html/v1; echo ready >/usr/share/nginx/html/v1/health; exec nginx -g "daemon off;"']
    admin = ["sh", "-c", 'mkdir -p /usr/share/nginx/html/misc; echo ready >/usr/share/nginx/html/misc/ping; exec nginx -g "daemon off;"']
    original_config = compose_file.read_text().replace(f"backend:\n    image: {IMAGE}", f"backend:\n    image: {nginx}\n    command: {json.dumps(backend)}")
    original_config = original_config.replace(
        "- ./data:/var/lib/postgresql",
        "- ./lifecycle-data:/var/lib/postgresql\n    healthcheck:\n      test: [CMD, pg_isready, -U, fixture, -d, fixture]\n      interval: 1s\n      retries: 20",
    )
    original_config += f'  pgadmin:\n    image: {nginx}\n    command: {json.dumps(admin)}\n    ports: ["127.0.0.1:5050:80"]\n'
    compose_file.write_text(original_config)

    def git(*args):
        return run("git", "-C", str(root), *args).stdout.strip()

    dockerfile = root/"frontend/Dockerfile"
    good_build = f"FROM {nginx}\n"
    dockerfile.write_text(good_build)
    git("add", "docker-compose.yaml", "frontend/Dockerfile")
    git("commit", "-m", "full release fixture")
    initial = git("rev-parse", "HEAD")
    with (root/".env").open("a") as env_file:
        env_file.write("JWT_SECRET=synthetic-fixture-only\n")
    deploy = run("bash", str(root/"scripts/deploy.sh"), "--yes", check=False)
    assert deploy.returncode == 0 and "initial deployment verified" in deploy.stdout, deploy.stderr
    assert canary not in deploy.stdout + deploy.stderr
    state = root/".deploy-state"
    original_release = state.read_bytes()
    assert json.loads(original_release)["revision"] == initial
    run(*psql, "-c", "CREATE TABLE progress (user_id int PRIMARY KEY, score int CHECK (score >= 0));"
                    "INSERT INTO progress VALUES (1, 42)")
    print("PASS Phase B initial deployment published an observed release", flush=True)
    original_db = run(*compose, "ps", "-q", "db").stdout.strip()
    original_containers = run(*compose, "ps", "-aq", "--no-trunc").stdout
    git("checkout", "-b", "failed-build")
    dockerfile.write_text(good_build + "RUN exit 19\n")
    git("commit", "-am", "broken image fixture")
    git("checkout", "main")
    git("checkout", "-b", "target")
    dockerfile.write_text(good_build + 'RUN printf "target\\n" >/usr/share/nginx/html/index.html\n')
    git("commit", "-am", "target image fixture")
    target = git("rev-parse", "HEAD")
    git("checkout", "main")

    shim = root/"fault-bin"
    shim.mkdir()
    fault = shim/"fault"
    fault.write_text("")
    wrapper = shim/"docker"
    wrapper.write_text(f'''#!/usr/bin/python3
import os, pathlib, signal, subprocess, sys
args = sys.argv[1:]
real = {shutil.which("docker")!r}
fault = pathlib.Path(__file__).with_name("fault").read_text().strip()
if fault == "globals" and "exec" in args and "pg_dumpall" in args[-1]:
    sys.exit(71)
if fault == "inspect" and "image" in args and "inspect" in args:
    sys.exit(72)
if fault == "snapshot" and "tag" in args:
    sys.exit(73)
if fault == "discover" and "config" in args and "--hash" in args:
    sys.exit(74)
if "compose" in args and "build" in args and fault in ["SIGINT", "SIGTERM", "SIGKILL"]:
    os.killpg(os.getpgrp(), getattr(signal, fault))
    sys.exit(75)
if "up" in args and fault == "partial":
    subprocess.run([real, *args, "frontend"], check=True)
    sys.exit(76)
os.execv(real, [real, *args])
''')
    wrapper.chmod(0o755)
    git_wrapper = shim/"git"
    git_wrapper.write_text(f'''#!/usr/bin/python3
import os, pathlib, signal, subprocess, sys
args = sys.argv[1:]
real = {shutil.which("git")!r}
fault = pathlib.Path(__file__).with_name("fault").read_text().strip()
if fault == "checkout-kill" and args[:1] == ["checkout"] and args[-1] == {target!r}:
    subprocess.run([real, *args], check=True)
    os.killpg(os.getpgrp(), signal.SIGKILL)
os.execv(real, [real, *args])
''')
    git_wrapper.chmod(0o755)
    curl = shim/"curl"
    curl.write_text(f'#!/bin/sh\n[ "$(cat "{fault}")" != health ] || exit 22\nexec "{shutil.which("curl")}" "$@"\n')
    curl.chmod(0o755)
    (shim/"sitecustomize.py").write_text('''import os
import signal
from pathlib import Path
original_replace = os.replace
def replace(source, target, *args, **kwargs):
    fault = Path(__file__).with_name("fault").read_text().strip()
    if (Path(target).name, fault) in ((".deploy-state", "publication"), ("current.json", "journal")):
        raise OSError("fixture publication fault")
    original_replace(source, target, *args, **kwargs)
    if Path(target).name == ".deploy-state" and fault == "publication-kill":
        os.killpg(os.getpgrp(), signal.SIGKILL)
os.replace = replace
''')
    env = os.environ | {"PATH": str(shim)+":"+os.environ["PATH"], "PYTHONPATH": str(shim),
                        "PYTHONDONTWRITEBYTECODE": "1"}
    current = root/".morsewell-operations/current.json"

    def managed(name, *args, category=None, code=None):
        result = run("bash", str(root/"scripts"/name), *args, env=env, check=False, start_new_session=True)
        message = result.stdout + result.stderr
        assert canary not in message
        if code is not None:
            assert result.returncode == code, (name, result.returncode, code)
        if category is not None:
            assert category in message, (name, category, message)
        return result

    def database_intact():
        assert run(*compose, "ps", "-q", "db").stdout.strip() == original_db
        assert run(*psql, "-c", "SELECT score FROM progress WHERE user_id=1").stdout.strip() == "42"
        assert run(*psql, "-c", "INSERT INTO progress VALUES (9,-1)", check=False).returncode != 0

    def recovery_resources_present():
        record = json.loads(current.read_text())
        assert current.stat().st_mode & 0o777 == 0o600 and current.parent.stat().st_mode & 0o777 == 0o700
        backup = Path(record["backup"])
        assert backup.exists() and Path(str(backup)+".restore-pin").is_file()
        assert canary not in current.read_text()
        for tag in record.get("anchors", {}).values():
            assert run(*docker, "image", "inspect", tag, check=False).returncode == 0
        database_intact()

    def check_status(label, code, *expected):
        before = (current.read_bytes(), state.read_bytes() if state.exists() else None)
        result = managed("status.sh", "--skip-disk", code=code)
        output = result.stdout + result.stderr
        assert "health and environment checks passed" in result.stdout, output
        for text in expected:
            assert text in output, (label, text, output)
        verdict = "ready" if code == 0 else "not ready"
        assert f"operational readiness: {verdict}" in output, output
        assert (current.read_bytes(), state.read_bytes() if state.exists() else None) == before
        print(f"PASS status {label}: exit={code}, health checks passed, readiness={verdict}", flush=True)

    check_status("initial finalized", 0, "stage complete", f"Observed release: {initial}")
    state.unlink()
    try:
        check_status("terminal with missing release record", 1, "stage complete", "Running revision unknown")
    finally:
        state.write_bytes(original_release)
        state.chmod(0o600)

    prior_journal = current.read_bytes()
    fault.write_text("journal")
    managed("update.sh", "--ref", target, category="could not publish a durable update plan", code=1)
    assert current.read_bytes() == prior_journal and git("rev-parse", "HEAD") == initial
    assert run(*compose, "ps", "-aq", "--no-trunc").stdout == original_containers
    fault.write_text("")
    print("PASS Phase B failed journal publication preserved existing state and prevented mutation", flush=True)

    for name, category in (("globals", "required pre-update globals backup failed"),
                           ("inspect", "required image inspection failed"),
                           ("snapshot", "required recovery image snapshot failed"),
                           ("discover", "cannot resolve service configuration hashes")):
        fault.write_text(name)
        managed("update.sh", "--ref", target, category=category, code=1)
        assert state.read_bytes() == original_release
        assert run(*compose, "ps", "-aq", "--no-trunc").stdout == original_containers
        if name == "globals":
            assert not Path(json.loads(current.read_text())["backup"]).exists()
            assert git("rev-parse", "HEAD") == initial
        fault.write_text("")
        managed("recover.sh", category="previous runtime identity verified", code=0)
        assert git("rev-parse", "HEAD") == initial
        database_intact()
        print(f"PASS Phase B {name} failure prevented replacement", flush=True)

    managed("update.sh", "--ref", "failed-build", category="image preparation failed", code=1)
    assert git("rev-parse", "HEAD") == initial and state.read_bytes() == original_release
    recovery_resources_present()
    print("PASS Phase B real failed build preserved checkout, database and snapshots", flush=True)

    for sig, exit_code in (("SIGINT", 130), ("SIGTERM", 143), ("SIGKILL", -signal.SIGKILL),
                           ("checkout-kill", -signal.SIGKILL)):
        fault.write_text(sig)
        managed("update.sh", "--ref", target, code=exit_code)
        assert state.read_bytes() == original_release and git("rev-parse", "HEAD") == target
        recovery_resources_present()
        managed("backup.sh", category="interrupted operation requires", code=1)
        fault.write_text("")
        if sig == "SIGKILL":
            check_status("prepared", 1, "stage prepared", f"Observed release: {initial}",
                         "release finalization is pending; run scripts/recover.sh")
        managed("recover.sh", category="original checkout restored", code=0)
        managed("recover.sh", category="no pending release recovery", code=0)
        assert git("rev-parse", "HEAD") == initial and git("rev-parse", "--abbrev-ref", "HEAD") == "main"
        print(f"PASS Phase B {sig} recovered without replacing services", flush=True)

    fault.write_text("health")
    managed("update.sh", "--ref", target, "--timeout", "0", category="health check failed", code=1)
    assert state.read_bytes() == original_release
    fault.write_text("publication")
    managed("recover.sh", category="publication did not finalize", code=1)
    assert state.read_bytes() == original_release and json.loads(current.read_text())["phase"] == "replacing"
    fault.write_text("publication-kill")
    managed("recover.sh", code=-signal.SIGKILL)
    assert json.loads(state.read_text())["revision"] == target
    assert json.loads(current.read_text())["phase"] == "replacing"
    fault.write_text("")
    check_status("target published but pending", 1, "stage replacing", f"Observed release: {target}",
                 "release finalization is pending; run scripts/recover.sh")
    managed("recover.sh", category="observed release", code=0)
    check_status("target finalized", 0, "stage complete", f"Observed release: {target}")
    assert json.loads(state.read_text())["revision"] == target
    recovery_resources_present()
    managed("recover.sh", category="no pending release recovery", code=0)
    print("PASS Phase B failed health and publication recovered a verified complete target", flush=True)

    git("checkout", "-b", "tools")
    status_script = root/"scripts/status.sh"
    status_script.write_text(status_script.read_text() + "\n# Reviewed tool revision fixture\n")
    git("commit", "-am", "code-only tools fixture")
    tools_revision = git("rev-parse", "HEAD")
    git("checkout", "--detach", target)
    managed("update.sh", "--ref", tools_revision, category="target changes managed operational files", code=1)
    unchanged = run(*compose, "ps", "-aq", "--no-trunc").stdout
    repaired = run("python3", str(root/"scripts/adopt-operations.py"), target, tools_revision,
                   cwd=root, check=False, env=env)
    assert repaired.returncode == 0 and "operating tools adopted" in repaired.stdout, repaired.stderr
    assert git("rev-parse", "HEAD") == tools_revision
    assert run(*compose, "ps", "-aq", "--no-trunc").stdout == unchanged
    database_intact()
    print("PASS Phase B code-only adoption retained runtime and compatibility gate", flush=True)

    dockerfile.write_text(good_build + 'RUN printf "partial\\n" >/usr/share/nginx/html/index.html\n')
    compose_file.write_text(original_config.replace("DB_HOST: db", "DB_HOST: db\n      RELEASE_MARK: partial"))
    git("commit", "-am", "partially replaced release fixture")
    partial = git("rev-parse", "HEAD")
    fault.write_text("partial")
    managed("update.sh", "--ref", partial, "--auto-rollback", category="schema compatibility is unknown", code=1)
    fault.write_text("")
    mixed = run(*compose, "ps", "-aq", "--no-trunc").stdout
    for _ in range(2):
        managed("recover.sh", category="schema compatibility unknown", code=1)
        assert run(*compose, "ps", "-aq", "--no-trunc").stdout == mixed
        assert json.loads(state.read_text())["revision"] == target
        assert json.loads(current.read_text())["phase"] == "replacing"
        recovery_resources_present()
    check_status("partial replacement", 1, "stage replacing", "Running revision unknown",
                 "release finalization is pending; run scripts/recover.sh")
    print("PASS Phase B partial replacement fenced without unsafe database rollback", flush=True)


def main():
    if not __debug__:
        raise SystemExit("run the integration checks without Python optimization")
    assert os.uname().sysname == "Linux" and os.geteuid() == 0, "requires root inside a disposable Linux VM"
    assert not any(k in os.environ for k in ("DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG"))
    marker = Path("/run/morsewell-disposable-test")
    info = marker.lstat()
    assert info.st_uid == 0 and stat.S_ISREG(info.st_mode) and not info.st_mode & 0o022
    docker = ("docker", "--host", SOCKET)
    daemon_id = run(*docker, "info", "--format", "{{.ID}}").stdout.strip()
    assert daemon_id and marker.read_text().strip() == daemon_id
    assert run(*docker, "context", "show").stdout.strip() == "default"
    assert not run(*docker, "ps", "-aq").stdout and not run(*docker, "volume", "ls", "-q").stdout
    os.environ["MORSEWELL_EXPECT_ENV"] = "private"
    print("Verified disposable Linux Docker daemon and empty container/volume inventory", flush=True)

    with tempfile.TemporaryDirectory(prefix="morsewell-identity-") as directory:
        root = Path(directory).resolve()
        shutil.copytree(REPO/"scripts", root/"scripts", ignore=shutil.ignore_patterns("tests"))
        for subdir in ("data", "backups", "frontend"):
            (root/subdir).mkdir(mode=0o755 if subdir == "data" else 0o700)
        # A synthetic isolated database. The app service configs exist for the
        # identity check but the fixture never starts those services.
        canary = "synthetic-secret-canary-" + os.urandom(12).hex()
        env_file = root/".env"
        env_file.write_text(f"POSTGRES_PASSWORD={canary}\nPOSTGRES_DB=fixture\n")
        env_file.chmod(0o600)
        compose_file = root/"docker-compose.yaml"
        compose_file.write_text(f"""
services:
  db:
    image: {IMAGE}
    environment:
      POSTGRES_USER: fixture
      POSTGRES_DB: fixture
      POSTGRES_PASSWORD: ${{POSTGRES_PASSWORD}}
      PGDATA: /var/lib/postgresql/18/docker
    volumes:
      - ./data:/var/lib/postgresql
  backend:
    image: {IMAGE}
    ports:
      - "127.0.0.1:8180:8080"
    environment:
      DB_HOST: db
      DB_NAME: fixture
      DB_USER: fixture
      DB_PORT: "5432"
      CORS_ORIGINS: http://127.0.0.1:3100
  frontend:
    ports:
      - "127.0.0.1:3100:80"
    build:
      context: ./frontend
      args:
        PRERENDER_ORIGIN: http://127.0.0.1:3100
        PUBLIC_API_BASE: http://127.0.0.1:8180/v1
        PUBLIC_TEST_ENVIRONMENT: "false"
""")
        manifest_file = root/".morsewell-deployment.json"
        manifest = {
            "version": 1, "environment": "private", "project": PROJECT, "repository": str(root),
            "deployment_root": str(root), "compose_files": [str(compose_file)], "env_file": str(env_file),
            "backup_dir": str(root/"backups"), "docker_context": "default", "docker_endpoint": SOCKET,
            "docker_id": daemon_id, "database": {"name": "fixture", "role": "fixture",
                "data_path": str(root/"data"), "pgdata": "/var/lib/postgresql/18/docker"},
            "site_origin": "http://127.0.0.1:3100", "api_base": "http://127.0.0.1:8180/v1",
            "ports": [["backend", "127.0.0.1", "8180", "8080", "tcp"],
                      ["frontend", "127.0.0.1", "3100", "80", "tcp"]],
        }
        manifest_file.write_text(json.dumps(manifest))
        manifest_file.chmod(0o600)
        compose = (*docker, "compose", "-p", PROJECT, "--project-directory", str(root),
                   "--env-file", str(env_file), "-f", str(compose_file))
        psql = (*compose, "exec", "-T", "db", "psql", "-XAt", "-v", "ON_ERROR_STOP=1", "-U", "fixture", "-d", "fixture")
        backup = ("bash", str(root/"scripts/backup.sh"), "--keep", "0", "--no-globals", "--print-path")
        try:
            run(*compose, "up", "-d", "--no-build", "db")
            for _ in range(45):
                ready = run(*psql, "-c", "SELECT 1 FROM pg_control_system()", check=False)
                if ready.returncode == 0:
                    break
                time.sleep(1)
            else:
                state = run(*compose, "ps", "-a", "--format", "{{.State}}", "db").stdout.strip()
                raise AssertionError(f"synthetic PostgreSQL did not become ready (container state {state!r})")
            run(*psql, "-c", "CREATE TABLE progress (user_id int PRIMARY KEY, score int CHECK (score >= 0));"
                            "INSERT INTO progress VALUES (1, 42)")
            container = run(*compose, "ps", "-q", "db").stdout.strip()
            original_image = run(*docker, "inspect", "--format", "{{.Image}}", container).stdout.strip()
            print(f"PostgreSQL image ID {original_image}", flush=True)
            enrollment_check = run("bash", str(root/"scripts/check-deployment.sh"))
            assert "enrollment matches" in enrollment_check.stdout and canary not in enrollment_check.stdout
            checkout_regression(root, compose_file, docker, psql, canary)
            for field, value, category in (
                ("docker_id", "wrong-daemon", "Docker daemon identity"),
                ("project", "wrong-project", "existing enrolled database container"),
                ("api_base", "http://127.0.0.1:1111/v1", "application endpoints"),
                ("ports", [], "published endpoints"),
            ):
                manifest_file.write_text(json.dumps(manifest | {field: value}))
                result = run(*backup, check=False)
                assert result.returncode != 0 and category in result.stderr and canary not in result.stdout + result.stderr
                assert not list((root/"backups").iterdir())
            manifest_file.write_text(json.dumps(manifest))
            print("PASS daemon, project and endpoint identity rejection", flush=True)
            result = run(*backup, check=False, env=os.environ | {"MORSEWELL_EXPECT_ENV": "production"})
            assert result.returncode != 0 and "MORSEWELL_EXPECT_ENV" in result.stderr
            assert canary not in result.stdout + result.stderr and not list((root/"backups").iterdir())
            deploy = run("bash", str(root/"scripts/deploy.sh"), "--yes", check=False)
            assert deploy.returncode != 0 and "initial deploy requires" in deploy.stderr
            assert canary not in deploy.stdout + deploy.stderr
            print("PASS initial deploy refuses the existing database and container", flush=True)
            config = compose_file.read_text()
            compose_file.write_text(config + "\nbroken: [\n")
            result = run(*backup, check=False)
            assert result.returncode != 0 and "effective Compose configuration is invalid" in result.stderr
            assert canary not in result.stdout + result.stderr
            assert not list((root/"backups").iterdir())
            compose_file.write_text(config)
            print("PASS invalid effective Compose rejection", flush=True)

            locker = subprocess.Popen((*psql, "-c", "BEGIN; LOCK TABLE progress IN ACCESS EXCLUSIVE MODE;"
                                     "SELECT pg_sleep(30); COMMIT"), start_new_session=True,
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            blocked = None
            try:
                for _ in range(15):
                    count = run(*psql, "-c", "SELECT count(*) FROM pg_locks WHERE relation='progress'::regclass "
                                "AND mode='AccessExclusiveLock' AND granted").stdout.strip()
                    if count == "1":
                        break
                    time.sleep(1)
                else:
                    raise AssertionError("exclusive lock fixture did not establish")
                blocked = subprocess.Popen(backup, start_new_session=True, text=True,
                                           stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                for _ in range(15):
                    count = run(*psql, "-c", "SELECT count(*) FROM pg_stat_activity WHERE application_name='pg_dump' "
                                "AND wait_event_type='Lock'").stdout.strip()
                    if count == "1":
                        break
                    time.sleep(1)
                else:
                    raise AssertionError("backup fixture did not reach PostgreSQL lock wait")
                for command in (backup, ("bash", str(root/"scripts/restore.sh"), "--yes"),
                                ("bash", str(root/"scripts/update.sh"), "--yes")):
                    result = run(*command, check=False)
                    assert result.returncode != 0 and "operation holds the lock" in result.stderr
                    assert canary not in result.stdout + result.stderr
                other = root/"other-checkout"
                other.mkdir()
                shutil.copytree(root/"scripts", other/"scripts")
                shutil.copy2(env_file, other/".env")
                (other/"frontend").mkdir()
                other_config = other/compose_file.name
                other_config.write_text(config.replace("./data:", f"{root}/data:"))
                other_manifest = other/manifest_file.name
                other_manifest.write_text(json.dumps(manifest | {
                    "repository": str(other), "deployment_root": str(other), "project": "different_project",
                    "env_file": str(other/".env"), "compose_files": [str(other_config)],
                }))
                other_manifest.chmod(0o600)
                result = run("bash", str(other/"scripts/backup.sh"), "--no-globals", check=False,
                             env=os.environ | {"BACKUP_DIR": str(root/"backups")})
                assert result.returncode != 0 and "operation holds the lock" in result.stderr
                assert canary not in result.stdout + result.stderr
                print("PASS two physical checkouts, different projects and shared storage contend", flush=True)
                assert not list((root/"backups").glob("*.sql.gz"))
                os.killpg(blocked.pid, signal.SIGKILL)
                stdout, stderr = blocked.communicate(timeout=10)
                assert blocked.returncode == -signal.SIGKILL and canary not in stdout + stderr
            finally:
                if blocked is not None and blocked.poll() is None:
                    os.killpg(blocked.pid, signal.SIGKILL)
                    blocked.communicate(timeout=10)
                locker.wait(timeout=40)

            result = run(*backup)
            assert canary not in result.stdout + result.stderr
            dump = Path(result.stdout.strip())
            with gzip.open(dump, "rt") as source:
                sql = source.read()
            assert "1\t42\n" in sql and canary not in sql
            assert run(*compose, "ps", "-q", "db").stdout.strip() == container
            assert run(*docker, "inspect", "--format", "{{.Image}}", container).stdout.strip() == original_image
            assert run(*psql, "-c", "SELECT score FROM progress WHERE user_id=1").stdout.strip() == "42"
            assert run(*psql, "-c", "SELECT string_agg(contype::text, ',' ORDER BY contype) FROM pg_constraint "
                       "WHERE conrelid='progress'::regclass AND contype IN ('c','p') AND convalidated").stdout.strip() == "c,p"
            for values in ("(1,21)", "(2,-1)"):
                assert run(*psql, "-c", f"INSERT INTO progress VALUES {values}", check=False).returncode != 0
            assert run(*psql, "-c", "SELECT count(*) FROM progress").stdout.strip() == "1"
            print("PASS backup/update/restore contention, SIGKILL lock recovery and synthetic dump integrity", flush=True)
            release_regression(root, compose_file, docker, compose, psql, manifest, canary)
        finally:
            run(*compose, "down", "--volumes", "--remove-orphans")
        assert not run(*docker, "ps", "-aq").stdout and not run(*docker, "volume", "ls", "-q").stdout
        print("PASS container and volume cleanup", flush=True)


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        # Compose/SQL output can include environment data, so report only
        # the failing tool and exit code and keep all captured output private.
        raise SystemExit(f"fixture command failed ({Path(error.cmd[0]).name}, exit {error.returncode})") from None
