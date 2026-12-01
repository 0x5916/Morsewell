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
        return (run(*docker, "ps", "-aq", "--no-trunc").stdout,
                run(*docker, "image", "ls", "-a", "--no-trunc", "--format", "{{.ID}} {{.Repository}}:{{.Tag}}").stdout,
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
        assert resources() == before and not (root/".deploy-state").exists()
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
