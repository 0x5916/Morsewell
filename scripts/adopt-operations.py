#!/usr/bin/env python3
"""Adopt a reviewed code-only revision using the current enrolled version's locks."""

import json
import os
from pathlib import Path
import re
import subprocess
import sys

sys.dont_write_bytecode = True


def captured(args, cwd, env=None):
    return subprocess.check_output(args, cwd=cwd, env=env, stderr=subprocess.DEVNULL)


def main():
    old, target = sys.argv[1:]
    if not all(re.fullmatch(r"[0-9a-f]{40}", sha) for sha in (old, target)):
        raise ValueError("expected exact old and reviewed target commits")
    root = Path.cwd().resolve()
    sys.path.insert(0, str(root / "scripts/lib"))
    import deployment as active

    active.require_runtime()
    paths = captured(["bash", "-c", r'''. scripts/lib/common.sh
shm="$(compose_shm)" || exit 1
printf '%s\0' "$ENV_FILE" "$BACKUP_DIR" "$STATE_FILE" "$shm" "${COMPOSE_FILES[@]}"'''], root)
    env_file, backup, state, shm, *files = paths.decode().rstrip("\0").split("\0")
    files = tuple(active.local_path(file, root) for file in files)
    args = (root, active.local_path(env_file, root), active.local_path(backup, root),
            active.local_path(state, root), shm, files)
    data, _, storage, *_ = active.identity(*args)
    locks = active.open_locks((f'project:{data["docker_id"]}:{data["project"]}',
                               f"database:{storage}", f"backup:{args[2]}"), "update")
    try:
        ref = ("git", "-C", str(root))
        active.require(captured([*ref, "rev-parse", "HEAD"], root).decode().strip() == old,
                       "the current checkout does not match the approved starting commit")
        active.require(captured([*ref, "rev-parse", "--verify", f"{target}^{{commit}}"], root).decode().strip() == target,
                       "the approved target commit is unavailable")
        active.require(not captured([*ref, "status", "--porcelain", "--untracked-files=no"], root),
                       "code-only adoption requires a clean tracked checkout")
        active.require(not (root/".morsewell-operations").is_symlink(), "invalid operation journal path")
        current = root/".morsewell-operations/current.json"
        if os.path.lexists(current):
            active.private_file(current, "operation journal")
            phase = json.loads(current.read_bytes())["phase"]
            active.require(phase in ("complete", "aborted"), "resolve the pending operation before adoption")
        verified = active.identity(*args)
        data, docker, storage, config = verified[:4]
        services = config["services"] if len(verified) == 5 else config
        containers = active.verify_containers(data, docker, storage, services, root, files, "update")
        if containers is None:  # Phase A validates ownership but does not return the inventory.
            ids = captured(docker + ["ps", "-aq", "--no-trunc", "--filter",
                                     f'label=com.docker.compose.project={data["project"]}'], root, active.docker_env()).decode().split()
            active.require(ids, "cannot confirm enrolled container inventory")
            containers = json.loads(captured(docker + ["inspect", *ids], root, active.docker_env()))
        known = [str(path.relative_to(root)) for path in files if path.is_relative_to(root)] + ["db", "scripts/render-pgadmin.py"]
        sources = {Path(mount["Source"]).resolve() for container in containers for mount in container["Mounts"]
                   if mount["Type"] == "bind"}
        mounts = {str(source.relative_to(root)) for source in sources if source.is_relative_to(root)}
        captured([*ref, "diff", "--quiet", "--no-ext-diff", old, target, "--", *known, *sorted(mounts)], root)
        subprocess.run([*ref, "checkout", "--detach", "--no-overwrite-ignore", target],
                       cwd=root, pass_fds=tuple(locks), check=True, capture_output=True)
        captured(["bash", "scripts/check-deployment.sh"], root)
        print("Reviewed operating tools adopted. Verify the running release independently.")
    finally:
        for fd in locks:
            os.close(fd)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("code-only adoption refused or incomplete; inspect Git HEAD and enrollment while jobs remain paused")
