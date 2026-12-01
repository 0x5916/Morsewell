"""Durable Phase B deployment state. Called through the enrollment and lock guard."""

from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import uuid


class Refused(Exception):
    pass


def require(ok, message):
    if not ok:
        raise Refused(message)


def encode(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode() + b"\n"


def digest(value):
    return hashlib.sha256(encode(value)).hexdigest()


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def atomic_write(path, value):
    fd, temporary = tempfile.mkstemp(prefix=".pending-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as output:
            output.write(encode(value))
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
        sync_dir(path.parent)
    finally:
        Path(temporary).unlink(missing_ok=True)


def private(path, mode, kind):
    info = path.lstat()
    require(kind(info.st_mode) and info.st_uid == os.geteuid()
            and stat.S_IMODE(info.st_mode) == mode, "unsafe deployment journal path or permissions")


def read_private(path):
    private(path, 0o600, stat.S_ISREG)
    return json.loads(path.read_bytes())


def journal_path(root):
    return root / ".morsewell-operations" / "current.json"


def read(root):
    path = journal_path(root)
    try:
        private(path.parent, 0o700, stat.S_ISDIR)
        record = read_private(path)
    except FileNotFoundError:
        return None
    except ValueError:
        raise Refused("invalid deployment journal JSON; preserve the file for recovery") from None
    require(isinstance(record, dict) and record.get("version") == 1
            and record.get("phase") in ("planned", "prepared", "replacing", "complete", "aborted"),
            "unsupported deployment journal version or stage")
    require(re.fullmatch(r"[0-9a-f]{32}", str(record.get("id")))
            and re.fullmatch(r"[0-9a-f]{64}", str(record.get("enrollment"))),
            "invalid deployment journal identity; preserve the file for recovery")
    return record


def pending(record):
    return record is not None and record["phase"] not in ("aborted", "complete")


def saved_config(root, record):
    token = record.get("target_config") or record["prior_config"]
    require(re.fullmatch(r"[0-9a-f]{64}", token), "invalid configuration snapshot reference")
    config = read_private(journal_path(root).parent / f"{token}.json")
    require(digest(config) == token, "deployment configuration snapshot integrity check failed")
    return config


def command(args, env, failure):
    result = subprocess.run(args, env=env, capture_output=True, check=False)
    require(result.returncode == 0, failure)
    return result.stdout


def unchanged_live_binds(root, revision, containers):
    sources = {Path(mount["Source"]).resolve() for container in containers for mount in container["Mounts"]
               if mount["Type"] == "bind"}
    paths = sorted(str(source.relative_to(root)) for source in sources if source.is_relative_to(root))
    if paths:
        command(["git", "-C", str(root), "diff", "--quiet", "--no-ext-diff", "HEAD", revision, "--", *paths], None,
                "target changes a checkout path mounted by the current runtime")


def preview_config(root, revision, files, compose, env):
    # Keep the enrolled project directory. Only the ordered -f inputs change.
    # The same checks repeat with the actual target checkout before replacement.
    with tempfile.TemporaryDirectory(prefix="morsewell-config-") as temporary:
        args = compose[:len(compose) - 2 * len(files)]
        for index, source in enumerate(files):
            candidate = source
            if source.is_relative_to(root):
                name = str(source.relative_to(root))
                entry = command(["git", "-C", str(root), "ls-tree", revision, "--", name], None,
                                "cannot inspect the target Compose input")
                if entry:
                    require(entry.startswith((b"100644 blob ", b"100755 blob ")), "target Compose input is not a regular file")
                    candidate = Path(temporary) / f"{index}.yaml"
                    candidate.write_bytes(command(["git", "-C", str(root), "show", f"{revision}:{name}"], None,
                                                  "cannot read target Compose input"))
                else:
                    previous = command(["git", "-C", str(root), "ls-tree", "HEAD", "--", name], None,
                                       "cannot inspect the original Compose input")
                    require(not previous, "required Compose input is absent from the target")
            args.extend(["-f", str(candidate)])
        return json.loads(command(args + ["config", "--format", "json"], env,
                                  "effective Compose configuration is invalid at the target"))


def image_id(docker, env, ref):
    output = command(docker + ["image", "inspect", "--format", "{{json .Id}}", ref], env,
                     "required image inspection failed")
    identifier = json.loads(output)
    require(re.fullmatch(r"sha256:[0-9a-f]{64}", identifier), "invalid Docker image identity")
    return identifier


def observed(containers):
    result = {}
    for container in containers:
        labels = container["Config"]["Labels"]
        service = labels["com.docker.compose.service"]
        require(service not in result and labels.get("com.docker.compose.oneoff", "False").lower() != "true",
                "scaled or one-off containers require separate recovery")
        result[service] = [container["Id"], container["Image"], labels.get("com.docker.compose.config-hash"), container["State"]["Status"]]
    return result


def healthy_target(record, containers, config):
    runtime = observed(containers)
    return (digest(config) == record["target_config"]
            and {name: value[1:3] for name, value in runtime.items()} == record["target"]
            and all((c["State"]["Status"], c["State"]["ExitCode"]) == ("exited", 0)
                    if c["Config"]["Labels"]["com.docker.compose.service"] == "pgadmin-config"
                    else c["State"]["Status"] == "running" for c in containers))


def begin(root, config, enrollment, containers, operation, args):
    previous_record = read(root)
    require(not pending(previous_record), "an interrupted operation requires scripts/recover.sh")
    path = journal_path(root)
    for directory in (root, root / enrollment["backup_dir"], root / enrollment["database"]["data_path"]):
        space = os.statvfs(directory)
        require(space.f_bavail > 0 and space.f_favail > 0, "deployment filesystem has no available space or inodes")
    path.parent.mkdir(mode=0o700, exist_ok=True)
    private(path.parent, 0o700, stat.S_ISDIR)
    sync_dir(root)
    if previous_record is not None:
        identifier = previous_record["id"]
        require(re.fullmatch(r"[0-9a-f]{32}", identifier), "invalid archived operation identifier")
        atomic_write(path.parent / f"{identifier}.operation.json", previous_record)
    before, branch, target, target_branch, branch_old, tracking, timeout = args
    previous = observed(containers)
    record = dict(version=1, id=uuid.uuid4().hex, phase="planned", operation=operation,
                  enrollment=digest(enrollment), project=enrollment["project"], daemon=enrollment["docker_id"],
                  before=before, branch=branch, revision=target, target_branch=target_branch,
                  branch_old=branch_old, tracking=tracking, timeout=timeout, previous=previous,
                  prior_config=digest(config))
    if operation == "update":
        record["backup"] = str(root / enrollment["backup_dir"] / f"morsewell_recovery_{record['id']}.sql.gz")
    record["anchors"] = {service: f"morsewell-recovery/{record['id']}:{service}" for service in previous}
    snapshot(path, config)
    atomic_write(path, record)
    print(record["id"])


def snapshot(path, config):
    target = path.parent / f"{digest(config)}.json"
    if os.path.lexists(target):
        require(read_private(target) == config, "deployment configuration snapshot changed")
    else:
        atomic_write(target, config)


def release_revision(root, record, config, containers):
    try:
        release = read_private(root / ".deploy-state")
        revision = release["revision"]
        if (not re.fullmatch(r"[0-9a-f]{40}", revision)
                or not re.fullmatch(r"[0-9a-f]{32}", release["id"])
                or datetime.fromisoformat(release["verified_at"]).tzinfo is None
                or release["enrollment"] != record["enrollment"]
                or set(release["target"]) != set(config["services"])):
            return None
        if record["phase"] == "complete" and any(
                release[key] != record[key] for key in ("id", "revision", "target_config", "target")):
            return None
        if healthy_target(release, containers, config):
            return revision
    except (OSError, ValueError, KeyError, TypeError, Refused):
        pass
    return None


def run(action, args, root, config, enrollment, docker, compose, env, containers):
    path = journal_path(root)
    if action == "plan":
        begin(root, config, enrollment, containers, args[0], args[1:])
        return
    record = read(root)
    if record is None:
        if action == "reconcile":
            print("done")
            return
        if action == "status":
            print("Operation: no managed journal")
            raise Refused("Running revision unknown; no managed release record can be verified")
    require(record is not None and record["enrollment"] == digest(enrollment), "operation enrollment changed")
    phase = record["phase"]
    if action == "status":
        print(f"Operation {record['id']} stage {phase}")
        revision = release_revision(root, record, config, containers)
        if revision is None:
            print("Running revision unknown; no matching verified release record")
        else:
            print("Observed release:", revision)
        require(not pending(record), "release finalization is pending; run scripts/recover.sh")
        require(revision is not None, "running release identity could not be verified")
        require(read(root) == record, "operation journal changed during status; recheck deployment readiness")
        return
    if action == "reconcile":
        if not pending(record):
            print("done")
        elif phase == "replacing":
            require(healthy_target(record, containers, config),
                    "replacement incomplete or runtime drifted; preserve the journal and backups for approved recovery (schema compatibility unknown)")
            print("target")
        else:
            require(observed(containers) == record["previous"],
                    "previous runtime changed; preserve the journal for approved recovery")
            print("previous")
        return
    if action == "fields":
        for name in ("before", "branch", "revision", "target_branch", "branch_old", "tracking", "timeout"):
            print(record[name])
        return
    if action == "abort":
        require(phase in ("planned", "prepared") and observed(containers) == record["previous"]
                and digest(config) == record["prior_config"], "cannot settle original release; identity or resources changed")
        record["phase"] = "aborted"
    elif action == "retain":
        require(phase == "planned" and digest(config) == record["prior_config"]
                and observed(containers) == record["previous"], "previous configuration or runtime changed before backup")
        if record["operation"] == "update":
            require(set(record["previous"]) == set(config["services"]), "running deployment service inventory is incomplete")
        backup = Path(args[0])
        if record["operation"] == "update":
            globals_path = backup.parent / "globals" / (backup.name.removesuffix(".sql.gz") + ".globals.sql.gz")
            require(backup == Path(record["backup"]), "backup path does not match the recovery plan")
            for file in (backup, globals_path, Path(str(backup) + ".restore-pin")):
                private(file, 0o600, stat.S_ISREG)
                with file.open("rb") as stream:
                    os.fsync(stream.fileno())
                sync_dir(file.parent)
        for service, (_, identifier, _, _) in record["previous"].items():
            require(image_id(docker, env, identifier) == identifier, "previous image changed")
            tag = record["anchors"][service]
            command(docker + ["tag", identifier, tag], env, "required recovery image snapshot failed")
            require(image_id(docker, env, tag) == identifier, "recovery image snapshot identity mismatch")
        record["phase"] = "prepared"
    elif action == "seal":
        require(phase == "prepared", "recovery prerequisites were not prepared")
        snapshot(path, config)
        record["target_config"] = digest(config)
    elif action == "replace":
        require(phase == "prepared" and observed(containers) == record["previous"]
                and digest(config) == record["target_config"], "previous runtime or sealed configuration changed before replacement")
        for service, tag in record["anchors"].items():
            require(image_id(docker, env, tag) == record["previous"][service][1], "required recovery image was lost")
        hashes = dict(line.split() for line in command(compose + ["config", "--hash", "*"], env,
                                                        "cannot resolve service configuration hashes").decode().splitlines())
        require(set(hashes) == set(config["services"]), "incomplete target service configuration")
        record["target"] = {name: [image_id(docker, env, spec.get("image") or f"{enrollment['project']}-{name}"), hashes[name]]
                            for name, spec in config["services"].items()}
        record["phase"] = "replacing"
    elif action == "publish":
        head = command(["git", "-C", str(root), "rev-parse", "HEAD"], None, "cannot inspect release checkout").decode().strip()
        require(head == record["revision"], "release checkout changed before publication")
        require(phase == "replacing" and healthy_target(record, containers, config),
                "target image, configuration or container state does not match the prepared release")
        release = {key: record[key] for key in ("revision", "enrollment", "target_config", "target", "id")}
        release["verified_at"] = datetime.now(timezone.utc).isoformat()
        atomic_write(root / ".deploy-state", release)
        record["phase"] = "complete"
    else:
        raise Refused("unknown deployment lifecycle action")
    atomic_write(path, record)
