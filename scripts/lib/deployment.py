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

sys.dont_write_bytecode = True
import lifecycle


LOCK_DIRECTORY = Path("/run/morsewell-locks")


class Refused(Exception):
    pass


def require(condition, description):
    if not condition:
        raise Refused(description)


def local_path(value, root):
    path = root / value
    require(path.is_absolute() and path == path.resolve(), "noncanonical or symlinked deployment path")
    return path


def private_file(path, label):
    try:
        mode = path.lstat()
    except OSError:
        raise Refused(f"cannot read {label}; verify its path and owner") from None
    require(stat.S_ISREG(mode.st_mode) and mode.st_uid == os.geteuid()
            and stat.S_IMODE(mode.st_mode) == 0o600, f"{label} must be an operator-owned 0600 regular file")


def read_json(args, env, diagnostic):
    result = subprocess.run(args, env=env, capture_output=True, check=False)
    require(result.returncode == 0, diagnostic)
    try:
        return json.loads(result.stdout)
    except ValueError:
        raise Refused(diagnostic) from None


def docker_env(shm=None):
    env = {key: os.environ[key] for key in ("PATH", "HOME", "DOCKER_CONFIG") if key in os.environ}
    if shm is not None:
        env["POSTGRES_SHM_SIZE"] = shm
    return env


def identity(root, env_file, backup, state_file, shm, files, config=None):
    manifest = root / ".morsewell-deployment.json"
    require(manifest.exists(), "enroll this checkout with .morsewell-deployment.json before operating it")
    private_file(manifest, "deployment enrollment")
    data = json.loads(manifest.read_text())
    require(data["version"] == 1 and data["environment"] in ("test", "production", "private"),
            "unknown deployment manifest version or environment")
    require(data["environment"] == os.environ.get("MORSEWELL_EXPECT_ENV"),
            "MORSEWELL_EXPECT_ENV must explicitly match the enrolled environment")
    require(data["repository"] == str(root) and data["deployment_root"] == str(root),
            "repository or deployment root does not match enrollment")
    require(local_path(data["env_file"], root) == env_file, "environment file does not match enrollment")
    private_file(env_file, "environment file")
    require(local_path(data["backup_dir"], root) == backup and backup.is_dir(),
            "backup directory does not match enrollment or does not exist")
    require(state_file == root / ".deploy-state" and not state_file.is_symlink(), "unexpected release-state path")
    require(data["compose_files"] == list(map(str, files)) and root / "docker-compose.yaml" in files,
            "effective Compose file list does not match enrollment")
    if config is None:
        require(all(path.is_file() for path in files), "enrolled Compose file is missing")
    project, context, endpoint = (data[key] for key in ("project", "docker_context", "docker_endpoint"))
    require(isinstance(project, str) and re.fullmatch(r"[a-z0-9][a-z0-9_-]*", project), "invalid Compose project")
    require(isinstance(context, str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", context), "invalid Docker context")
    require(isinstance(endpoint, str) and endpoint.startswith("unix:///"), "a local Docker Unix socket is required")
    require(not any(key.startswith("COMPOSE_") or key in ("DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_TLS_VERIFY",
                    "DOCKER_CERT_PATH", "API_PORT", "FRONTEND_PORT", "PGADMIN_PORT") for key in os.environ),
            "unset inherited Docker, Compose and host probe overrides")
    inspected, = read_json(["docker", "context", "inspect", context], docker_env(), "cannot inspect the enrolled Docker context")
    require(inspected["Name"] == context and inspected["Endpoints"]["docker"]["Host"] == endpoint,
            "Docker context endpoint does not match enrollment")
    selected = subprocess.run(["docker", "context", "show"], env=docker_env(), capture_output=True, check=False)
    require(selected.returncode == 0 and selected.stdout.decode().strip() == context,
            "selected Docker context does not match enrollment")
    docker = ["docker", "--host", endpoint]
    daemon_id = read_json(docker + ["info", "--format", "{{json .ID}}"], docker_env(), "cannot inspect the enrolled Docker daemon")
    require(isinstance(daemon_id, str) and daemon_id and daemon_id == data["docker_id"],
            "Docker daemon identity does not match enrollment")
    compose = docker + ["compose", "--project-name", project, "--project-directory", str(root),
                       "--env-file", str(env_file)]
    for path in files:
        compose.extend(["-f", str(path)])
    if config is None:
        config = read_json(compose + ["config", "--format", "json"], docker_env(shm), "effective Compose configuration is invalid")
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
    return data, docker, storage, config, compose


def verify_containers(data, docker, storage, services, root, files, operation):
    listed = subprocess.run(docker + ["ps", "-aq", "--no-trunc", "--filter",
                           f'label=com.docker.compose.project={data["project"]}'],
                           env=docker_env(), capture_output=True, check=False)
    require(listed.returncode == 0, "cannot enumerate deployed containers")
    ids = listed.stdout.decode().split()
    if operation == "deploy":
        require(not ids and not any(storage.iterdir()), "initial deploy requires no containers and empty database storage")
        return []
    else:
        if not ids and operation == "recover":
            return []
        require(ids, "an existing enrolled database container is required")
        containers = read_json(docker + ["inspect", *ids], docker_env(), "cannot inspect the enrolled containers")
        require(isinstance(containers, list) and sorted(c["Id"] for c in containers) == sorted(ids),
                "incomplete container inspection")
        database_containers = 0
        for container in containers:
            config = container["Config"]
            labels = config["Labels"]
            service = labels.get("com.docker.compose.service")
            expected = {"project": (data["project"], "project label"),
                        "project.working_dir": (str(root), "working-directory label"),
                        "project.config_files": (",".join(map(str, files)), "config-file label")}
            for suffix, (value, label) in expected.items():
                require(labels.get(f"com.docker.compose.{suffix}") == value,
                        f"container {label} does not match enrollment")
            require(service in services, "container service label is absent from enrolled Compose configuration")
            if service == "db":
                database_containers += 1
                mounts = [mount for mount in container["Mounts"] if mount["Destination"] == "/var/lib/postgresql"]
                require(len(mounts) == 1 and mounts[0]["Type"] == "bind" and mounts[0]["Source"] == str(storage),
                        "running database storage does not match enrollment")
                variables = dict(value.split("=", 1) for value in config["Env"])
                db = data["database"]
                require(variables.get("POSTGRES_DB") == db["name"] and variables.get("POSTGRES_USER") == db["role"]
                        and variables.get("PGDATA") == db["pgdata"], "running database identity does not match enrollment")
        require(database_containers <= 1 if operation == "recover" else database_containers == 1,
                "exactly one enrolled database container is required")
        return containers


def open_lock_directory():
    path = LOCK_DIRECTORY
    try:
        parent = path.parent.lstat()
        require(path.parent == path.parent.resolve() and stat.S_ISDIR(parent.st_mode)
                and parent.st_uid in (0, os.geteuid()) and not parent.st_mode & 0o022,
                "operation lock parent must be trusted and non-writable by others")
        fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    except OSError:
        raise Refused("cannot open operation lock directory; provision /run/morsewell-locks as documented") from None
    try:
        info = os.fstat(fd)
        require(info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700,
                "operation lock directory must be owned by the deployment operator with mode 0700")
        require(inode(info) == inode(path.lstat()), "operation lock directory changed while opening it")
        return fd
    except BaseException:
        os.close(fd)
        raise


def inode(info):
    return info.st_dev, info.st_ino


def open_locks(keys, operation, inherited=()):
    # The resource directory is the kernel lock anchor. Replacing the owner
    # metadata file cannot create a second lock on the same directory.
    names = sorted({hashlib.sha256(key.encode()).hexdigest() for key in keys})
    require(not inherited or len(inherited) == len(names), "incomplete inherited operation lock")
    directory = open_lock_directory()
    descriptors = []
    try:
        for index, name in enumerate(names):
            if not inherited:
                try:
                    os.mkdir(name, 0o700, dir_fd=directory)
                except FileExistsError:
                    pass
            fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
            descriptors.append(fd)
            info = os.fstat(fd)
            require(info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700,
                    "unsafe operation lock resource directory permissions")
            if inherited:
                try:
                    previous = os.fstat(inherited[index])
                except OSError:
                    raise Refused("invalid inherited operation lock descriptor") from None
                require(inode(previous) == inode(info), "inherited lock targets a different resource directory")
            with os.fdopen(os.open("owner", os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK
                                   | (0 if inherited else os.O_CREAT), 0o600, dir_fd=fd), "r+b") as owner_file:
                metadata = os.fstat(owner_file.fileno())
                require(stat.S_ISREG(metadata.st_mode) and metadata.st_uid == os.geteuid()
                        and stat.S_IMODE(metadata.st_mode) == 0o600 and metadata.st_nlink == 1,
                        "unsafe operation lock owner file permissions")
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    if inherited:
                        try:
                            fcntl.flock(inherited[index], fcntl.LOCK_EX | fcntl.LOCK_NB)
                        except BlockingIOError:
                            raise Refused("invalid inherited operation lock ownership") from None
                    else:
                        owner = owner_file.read(200).decode("ascii", errors="replace").strip()
                        detail = f" ({owner})" if re.fullmatch(r"pid=[0-9]+ operation=(deploy|update|backup|restore|recover)", owner) else ""
                        raise Refused(f"another deployment operation holds the lock{detail}") from None
                else:
                    require(not inherited, "inherited operation lock is not active")
                    owner_file.truncate()
                    owner_file.write(f"pid={os.getpid()} operation={operation}\n".encode())
                    os.set_inheritable(fd, True)
                require(inode(os.stat(name, dir_fd=directory, follow_symlinks=False)) == inode(info)
                        and inode(os.stat("owner", dir_fd=fd, follow_symlinks=False)) == inode(metadata),
                        "operation lock changed during acquisition")
        require(inode(LOCK_DIRECTORY.lstat()) == inode(os.fstat(directory)),
                "operation lock directory changed during acquisition")
        if not inherited:
            result, descriptors = descriptors, []
            return result
        return inherited
    except OSError:
        raise Refused("cannot access operation lock files; inspect lock ownership, modes and symlinks") from None
    finally:
        for fd in descriptors:
            os.close(fd)
        os.close(directory)


def require_runtime():
    require(sys.platform == "linux" and sys.version_info >= (3, 9),
            "managed deployment requires Linux and Python 3.9 or newer")


def main():
    require_runtime()
    action, operation, dry_run, shm, root, env_file, backup, state, *args = sys.argv[1:]
    root = Path(root)
    split = args.index("--")
    files = tuple(local_path(value, root) for value in args[:split])
    env_file, backup, state = (local_path(value, root) for value in (env_file, backup, state))
    # Enrollment-only checks can diagnose identity separately from journal status.
    record = lifecycle.read(root) if action not in ("verify", "status") else None
    saved = (lifecycle.saved_config(root, record)
             if operation == "recover" and lifecycle.pending(record) and action in ("enter", "check", "fields", "reconcile") else None)
    data, docker, storage, config, compose = identity(root, env_file, backup, state, shm, files, saved)
    if saved is not None:
        require(lifecycle.digest(data) == record["enrollment"], "operation enrollment changed")
    keys = (f'project:{data["docker_id"]}:{data["project"]}', f"database:{storage}", f"backup:{backup}")
    if action in ("verify", "status") or dry_run == "1":
        os.close(open_lock_directory())
        descriptors = ()
    else:
        try:
            inherited = tuple(map(int, os.environ.get("_MORSEWELL_LOCK_FDS", "").split()))
        except ValueError:
            raise Refused("invalid inherited operation lock descriptor") from None
        descriptors = open_locks(keys, operation, inherited)
    if action == "enter" and operation != "recover":
        require(not lifecycle.pending(lifecycle.read(root)), "interrupted operation requires scripts/recover.sh")
    containers = verify_containers(data, docker, storage, config["services"], root, files,
                                   "recover" if action in ("reconcile", "publish") else operation)
    if action == "preview":
        revision = args[split + 1]
        lifecycle.unchanged_live_binds(root, revision, containers)
        preview = lifecycle.preview_config(root, revision, files, compose, docker_env(shm))
        identity(root, env_file, backup, state, shm, files, preview)
        verify_containers(data, docker, storage, preview["services"], root, files, operation)
        return
    if action not in ("enter", "check", "verify"):
        if saved is not None and action == "reconcile" and record["phase"] == "replacing":
            _, _, _, config, _ = identity(root, env_file, backup, state, shm, files)
        lifecycle.run(action, args[split + 1:], root, config, data, docker, compose, docker_env(shm), containers)
        return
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
    except (Refused, lifecycle.Refused) as error:
        sys.exit(f"deployment refused: {error}")
    except (OSError, ValueError, KeyError, TypeError, AttributeError, IndexError):
        sys.exit("deployment refused: invalid enrollment fields or inaccessible paths; check the enrollment guide")
