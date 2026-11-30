"""Verify an enrolled deployment and hold host-wide locks across shell commands."""

import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
from urllib.parse import urlsplit


class Refused(Exception):
    pass


def require(condition, description):
    if not condition:
        raise Refused(description)


def local_path(value, root):
    path = root / value
    require(path.is_absolute() and path == path.resolve(), "noncanonical or symlinked deployment path")
    return path


def private_file(path):
    mode = path.lstat()
    require(stat.S_ISREG(mode.st_mode) and mode.st_uid == os.geteuid()
            and stat.S_IMODE(mode.st_mode) == 0o600, f"{path.name} must be an operator-owned 0600 file")


def read_json(args, env=None):
    result = subprocess.run(args, env=env, capture_output=True, check=False)
    require(result.returncode == 0, "Docker inspection or effective Compose configuration is invalid")
    return json.loads(result.stdout)


def docker_env(shm=None):
    env = {key: os.environ[key] for key in ("PATH", "HOME", "DOCKER_CONFIG") if key in os.environ}
    if shm is not None:
        env["POSTGRES_SHM_SIZE"] = shm
    return env


def identity(root, env_file, backup, state_file, shm, files):
    manifest = root / ".morsewell-deployment.json"
    require(manifest.exists(), "enroll this checkout with .morsewell-deployment.json before operating it")
    private_file(manifest)
    data = json.loads(manifest.read_text())
    require(data["version"] == 1 and data["environment"] in ("test", "production", "private"),
            "unknown deployment manifest version or environment")
    require(data["environment"] == os.environ.get("MORSEWELL_EXPECT_ENV"),
            "MORSEWELL_EXPECT_ENV must explicitly match the enrolled environment")
    require(data["repository"] == str(root) and data["deployment_root"] == str(root),
            "repository or deployment root does not match enrollment")
    require(local_path(data["env_file"], root) == env_file, "environment file does not match enrollment")
    private_file(env_file)
    require(local_path(data["backup_dir"], root) == backup and backup.is_dir(),
            "backup directory does not match enrollment or does not exist")
    require(state_file == root / ".deploy-state" and not state_file.is_symlink(), "unexpected release-state path")
    require(data["compose_files"] == list(map(str, files)) and root / "docker-compose.yaml" in files,
            "effective Compose file list does not match enrollment")
    require(all(path.is_file() for path in files), "enrolled Compose file is missing")
    project, context, endpoint = (data[key] for key in ("project", "docker_context", "docker_endpoint"))
    require(isinstance(project, str) and re.fullmatch(r"[a-z0-9][a-z0-9_-]*", project), "invalid Compose project")
    require(isinstance(context, str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", context), "invalid Docker context")
    require(isinstance(endpoint, str) and endpoint.startswith("unix:///"), "a local Docker Unix socket is required")
    require(not any(key.startswith("COMPOSE_") or key in ("DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_TLS_VERIFY",
                    "DOCKER_CERT_PATH", "API_PORT", "FRONTEND_PORT", "PGADMIN_PORT") for key in os.environ),
            "unset inherited Docker, Compose and host probe overrides")
    inspected, = read_json(["docker", "context", "inspect", context], docker_env())
    require(inspected["Name"] == context and inspected["Endpoints"]["docker"]["Host"] == endpoint,
            "Docker context endpoint does not match enrollment")
    selected = subprocess.run(["docker", "context", "show"], env=docker_env(), capture_output=True, check=False)
    require(selected.returncode == 0 and selected.stdout.decode().strip() == context,
            "selected Docker context does not match enrollment")
    docker = ["docker", "--host", endpoint]
    daemon_id = read_json(docker + ["info", "--format", "{{json .ID}}"], docker_env())
    require(isinstance(daemon_id, str) and daemon_id and daemon_id == data["docker_id"],
            "Docker daemon identity does not match enrollment")
    compose = docker + ["compose", "--project-name", project, "--project-directory", str(root),
                       "--env-file", str(env_file)]
    for path in files:
        compose.extend(["-f", str(path)])
    config = read_json(compose + ["config", "--format", "json"], docker_env(shm))
    require(config["name"] == project, "effective Compose project does not match enrollment")
    services = config["services"]
    db, backend, frontend = (services[name] for name in ("db", "backend", "frontend"))
    database = data["database"]
    storage = local_path(database["data_path"], root)
    db_env, backend_env = db["environment"], backend["environment"]
    require(storage.is_dir() and db_env["POSTGRES_DB"] == backend_env["DB_NAME"] == database["name"]
            and db_env["POSTGRES_USER"] == backend_env["DB_USER"] == database["role"]
            and backend_env["DB_HOST"] == "db" and str(backend_env["DB_PORT"]) == "5432"
            and db_env["PGDATA"] == database["pgdata"], "database configuration does not match enrollment")
    mounts = [mount for mount in db["volumes"] if mount["target"] == "/var/lib/postgresql"]
    require(len(mounts) == 1 and mounts[0]["type"] == "bind" and mounts[0]["source"] == str(storage),
            "database bind mount does not match enrollment")
    ports = sorted([service, port.get("host_ip", ""), str(port["published"]), str(port["target"]),
                    port.get("protocol", "tcp")] for service, spec in services.items() for port in spec.get("ports", []))
    require(ports == sorted(data["ports"]), "published endpoints do not match enrollment")
    args = frontend["build"]["args"]
    site, api = data["site_origin"], data["api_base"]
    require(all(urlsplit(value).scheme in ("http", "https") and urlsplit(value).hostname
                and not urlsplit(value).username and not urlsplit(value).query
                and not urlsplit(value).fragment for value in (site, api))
            and not urlsplit(site).path and urlsplit(api).path == "/v1"
            and args["PRERENDER_ORIGIN"] == site and args["PUBLIC_API_BASE"] == api
            and site in [origin.strip() for origin in backend_env["CORS_ORIGINS"].split(",")]
            and str(args["PUBLIC_TEST_ENVIRONMENT"]).lower() == ("true" if data["environment"] == "test" else "false")
            and (data["environment"] == "private" or (site.startswith("https://") and api.startswith("https://"))),
            "application endpoints or test-environment setting do not match enrollment")
    return data, docker, storage, services


def verify_containers(data, docker, storage, services, root, files, operation):
    listed = subprocess.run(docker + ["ps", "-aq", "--no-trunc", "--filter",
                           f'label=com.docker.compose.project={data["project"]}'],
                           env=docker_env(), capture_output=True, check=False)
    require(listed.returncode == 0, "cannot enumerate deployed containers")
    ids = listed.stdout.decode().split()
    if operation == "deploy":
        require(not ids and not any(storage.iterdir()), "initial deploy requires no containers and empty database storage")
    else:
        require(ids, "an existing enrolled database container is required")
        containers = read_json(docker + ["inspect", *ids], docker_env())
        require(isinstance(containers, list) and sorted(c["Id"] for c in containers) == sorted(ids),
                "incomplete container inspection")
        database_containers = 0
        for container in containers:
            config = container["Config"]
            labels = config["Labels"]
            service = labels.get("com.docker.compose.service")
            require(labels.get("com.docker.compose.project") == data["project"]
                    and labels.get("com.docker.compose.project.working_dir") == str(root)
                    and labels.get("com.docker.compose.project.config_files") == ",".join(map(str, files))
                    and service in services, "container ownership does not match enrollment")
            if service == "db":
                database_containers += 1
                mounts = [mount for mount in container["Mounts"] if mount["Destination"] == "/var/lib/postgresql"]
                require(len(mounts) == 1 and mounts[0]["Type"] == "bind" and mounts[0]["Source"] == str(storage),
                        "running database storage does not match enrollment")
                variables = dict(value.split("=", 1) for value in config["Env"])
                db = data["database"]
                require(variables.get("POSTGRES_DB") == db["name"] and variables.get("POSTGRES_USER") == db["role"]
                        and variables.get("PGDATA") == db["pgdata"], "running database identity does not match enrollment")
        require(database_containers == 1, "exactly one enrolled database container is required")


def open_locks(keys, operation, inherited=()):
    # A kernel lock belongs to the open file description. Never unlink a lock.
    # Children inherit these descriptions, including a backup invoked by update/restore.
    directory = Path("/run/lock" if sys.platform == "linux" else "/tmp")
    paths = sorted(directory / ("morsewell-operation-" + hashlib.sha256(key.encode()).hexdigest()) for key in set(keys))
    require(not inherited or len(inherited) == len(paths), "incomplete inherited operation lock")
    descriptors = []
    try:
        for index, path in enumerate(paths):
            fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
            descriptors.append(fd)
            metadata = os.fstat(fd)
            require(stat.S_ISREG(metadata.st_mode) and metadata.st_uid == os.geteuid()
                    and stat.S_IMODE(metadata.st_mode) == 0o600 and metadata.st_nlink == 1,
                    "unsafe operation lock file")
            if inherited:
                previous = os.fstat(inherited[index])
                require((previous.st_dev, previous.st_ino) == (metadata.st_dev, metadata.st_ino),
                        "inherited lock targets a different deployment")
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    # This succeeds only for the description that holds the active lock.
                    fcntl.flock(inherited[index], fcntl.LOCK_EX | fcntl.LOCK_NB)
                    continue
                raise Refused("inherited operation lock is not active")
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                owner = os.pread(fd, 200, 0).decode("ascii", errors="replace").strip()
                require(re.fullmatch(r"pid=[0-9]+ operation=(deploy|update|backup|restore)", owner),
                        "another deployment operation holds the lock")
                raise Refused(f"another deployment operation holds the lock ({owner})") from None
        if not inherited:
            for fd in descriptors:
                os.ftruncate(fd, 0)
                os.pwrite(fd, f"pid={os.getpid()} operation={operation}\n".encode(), 0)
                os.set_inheritable(fd, True)
            return descriptors
    except BaseException:
        for fd in descriptors:
            os.close(fd)
        raise
    for fd in descriptors:
        os.close(fd)
    return inherited


def main():
    action, operation, dry_run, shm, root, env_file, backup, state, *args = sys.argv[1:]
    root = Path(root)
    split = args.index("--")
    files = tuple(local_path(value, root) for value in args[:split])
    env_file, backup, state = (local_path(value, root) for value in (env_file, backup, state))
    data, docker, storage, services = identity(root, env_file, backup, state, shm, files)
    keys = (f'project:{data["docker_id"]}:{data["project"]}', f"database:{storage}", f"backup:{backup}")
    inherited = tuple(map(int, os.environ.get("_MORSEWELL_LOCK_FDS", "").split()))
    descriptors = () if dry_run == "1" else open_locks(keys, operation, inherited)
    verify_containers(data, docker, storage, services, root, files, operation)
    if action == "enter":
        env = os.environ | {"_MORSEWELL_LOCK_FDS": " ".join(map(str, descriptors)),
                            "_MORSEWELL_OPERATION_ENTERED": "1"}
        script = root / "scripts" / f"{operation}.sh"
        os.execvpe("bash", ["bash", str(script), *args[split + 1:]], env)
    print(data["project"])
    print(data["docker_endpoint"])


if __name__ == "__main__":
    try:
        main()
    except Refused as error:
        sys.exit(f"deployment refused: {error}")
    except (OSError, ValueError, KeyError, TypeError, AttributeError, IndexError):
        sys.exit("deployment refused: malformed identity or inaccessible deployment path")
