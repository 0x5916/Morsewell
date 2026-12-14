"""Package only the server-side tools and a build-free, immutable Compose file."""
import hashlib
from pathlib import Path
import re
import shutil
import sys
import tarfile


def version():
    value = Path("VERSION").read_text().removesuffix("\n")
    number = r"(?:0|[1-9][0-9]*)"
    ident = rf"(?:{number}|[0-9]*[A-Za-z-][A-Za-z0-9-]*)"
    if len(value) > 127 or not re.fullmatch(rf"{number}\.{number}\.{number}(-{ident}(\.{ident})*)?", value):
        raise ValueError("VERSION must be Docker-compatible SemVer without build metadata")
    return value


def package(output, revision, *refs):
    tag = "v" + version()
    if not re.fullmatch("[a-f0-9]{40}", revision) or len(refs) != 5:
        raise ValueError("expected full revision and five image references")
    images = dict(zip(("frontend", "backend", "pgadmin", "db", "cloudflared"), refs))
    for name, ref in images.items():
        if not re.fullmatch(r"[a-z0-9./_-]+@sha256:[0-9a-f]{64}", ref):
            raise ValueError(f"unverified digest format for {name}")
    images["pgadmin-config"] = images["pgadmin"]
    compose = Path("docker-compose.yaml").read_text()
    for service, image in images.items():
        compose, count = re.subn(
            rf"^  {service}:\n(?:    image: .*\n)?(?:    build:\n(?:      .*\n)+)?",
            f"  {service}:\n    image: {image}\n", compose, flags=re.M)
        if count != 1:
            raise ValueError(f"unexpected Compose service {service}")
    if re.search(r"^ +build:", compose, re.M) or compose.count("    image: ") != len(images):
        raise ValueError("unexpected Compose build or image")
    compose = compose.replace("./scripts/render-pgadmin.py", f"./releases/{tag}/scripts/render-pgadmin.py")
    root = output / tag
    root.mkdir()
    files = ["VERSION", "LICENSE.md", "NOTICE", "example.env", "db/roles.sql",
             "frontend/runtime-config.sh", "scripts/render-pgadmin.py", "docs/bundles.md", "DEPLOYMENT.md"]
    files += [f"scripts/{s}.sh" for s in ("deploy", "bundle", "backup", "restore", "recover",
              "migrate", "status", "check-env", "lib/common", "lib/backups", "lib/deployment", "lib/records", "lib/bundle")]
    for item in files:
        (root / item).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(item, root / item)
    (root / "REVISION").write_text(revision + "\n")
    (root / "docker-compose.yaml").write_text(compose)
    (root / "images.lock").write_text("".join(f"{k}={v}\n" for k, v in images.items()))
    def checksum(path):
        return hashlib.sha256(path.read_bytes()).hexdigest()

    (root / "SHA256SUMS").write_text("".join(
        f"{checksum(root / item)}  {item}\n" for item in files + ["REVISION", "docker-compose.yaml", "images.lock"]))
    archive = output / f"morsewell-{tag}.tar.gz"
    with tarfile.open(archive, "w:gz") as tar:
        tar.add(root, arcname=tag)
    Path(str(archive) + ".sha256").write_text(f"{checksum(archive)}  {archive.name}\n")


if __name__ == "__main__":
    if sys.argv[1:] == ["--version"]:
        print(version())
    else:
        package(Path(sys.argv[1]), *sys.argv[2:])
