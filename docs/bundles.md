# Install and operate a release bundle

Use a trusted Linux amd64 host with local Docker Engine, Compose v2, Bash 4+, GNU coreutils and findutils, flock, gzip, OpenSSL and curl. The host needs access to public GHCR and Docker Hub. Git, Python, compilers and source checkouts are unnecessary. Run as a trusted Docker operator with access to the deployment files.

## Stage a version

Select a reviewed GitHub Release, including prereleases explicitly. Verify the release commit and checksum through a trusted channel. A checksum downloaded alongside an archive detects corruption but cannot authenticate its publisher. Stop on any failure.

```bash
set -euo pipefail
umask 077
mkdir -p /opt/morsewell/releases
cd /opt/morsewell
read -r -p "Approved release tag (including v): " tag
[[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || exit 1
asset=morsewell-$tag.tar.gz
base=https://github.com/0x5916/Morsewell/releases/download/$tag
test ! -e "releases/$tag"
curl -fsSLO "$base/$asset"
curl -fsSLO "$base/$asset.sha256"
sha256sum --check --strict "$asset.sha256"
tar --keep-old-files -xzf "$asset" -C releases
(cd "releases/$tag" && sha256sum --check --strict SHA256SUMS)
cat "releases/$tag/REVISION" "releases/$tag/images.lock"
cli="$PWD/releases/$tag/scripts/bundle.sh"
```

Compare the revision and image references to the approved release. Keep extracted directories intact and retain every version needed for rollback. Each invocation rechecks the file manifest. Use the same bundle on test and production with separate enrollments and secrets.

## First installation

In the stable root, create the data parent, copy the template once and set private permissions. For the example below use `POSTGRES_DATA_PATH=/opt/morsewell/data/postgres`. Fill in credentials, runtime URLs, origins and tunnel settings in `.env`. Use distinct admin, app and migration roles. Enable `PUBLIC_TEST_ENVIRONMENT=true` on test. Keep configuration, backups and data outside the release tree.

```bash
mkdir -p data
test ! -e .env && test ! -e .morsewell-deployment.json || exit 1
install -m 600 "releases/$tag/example.env" .env
cat > .morsewell-deployment.json <<'JSON'
{"version":1,"environment":"test","project":"morsewell-test",
 "repository":"/opt/morsewell","env_file":"/opt/morsewell/.env",
 "backup_dir":"/opt/morsewell/backups","data_path":"/opt/morsewell/data/postgres"}
JSON
chmod 600 .morsewell-deployment.json
```

Use canonical absolute paths and a unique project. Export the matching environment in every session (`test`, `production` or `private`). Export `ENV_FILE` and `BACKUP_DIR` if using non-default enrolled paths. After editing the configuration, run the following.

```bash
export MORSEWELL_EXPECT_ENV=test
"$cli" install
"$cli" status
```

Install requires an empty project and storage. If you leave `JWT_SECRET` blank, confirm generation during the first install or use `install --yes`. Keep the generated secret for subsequent operations. Standalone configuration checks require a populated value. It pulls missing pins, provisions roles, runs explicit migrations and checks readiness. Status compares the selected version, revision, manifest and local image IDs with the release record and containers. Check tunnel connectivity separately.

## Change versions

Stage the target release as above. Keep the same root, environment, project, lock, PostgreSQL data path and volumes. Reserve a maintenance window and keep an off-host backup.

- For an enrolled source installation with verified migration history and a recorded revision, stage under its existing root and use **update**. Keep the original checkout for recovery. Retire old source-based jobs. For legacy databases, follow [Adoption of an existing installation](../DEPLOYMENT.md#adoption-of-an-existing-installation) in a source checkout first. Finish the source update and verify its release record before switching to the bundle.
- Run `"$cli" update --dry-run` to validate enrollment and configuration. Run `"$cli" update` to fetch pins, create a pinned backup, stop writers, migrate and activate. Follow with `"$cli" status`. The last verified release remains recorded until readiness succeeds.
- To roll back, point `cli` at the retained older bundle and run `"$cli" rollback`, then `"$cli" status`. This requires an exact schema match. It never reverses migrations or restores data. Use a forward fix or plan explicit data recovery when schemas differ. PostgreSQL major upgrades require a separate data migration.

## Recovery

Use the affected bundle's `"$cli" recover` to inspect the operation, then examine `"$cli" status`, the sibling `migrate.sh status`, logs and backup paths. A failing status is expected during interruption. Run diagnostic commands separately if your shell uses `set -e`. Preserve the operation record and all databases.

- For an interrupted first install, verify the storage belongs to this attempt. Use the exact same bundle's `"$cli" resume` while the record is pending. This retries role provisioning and forward migrations.
- After an interrupted update or rollback, record the actual schema and writer state. Once safe, use `"$cli" recover --abort` to mark the attempt aborted. This changes only the operation record. Retry the target update or select a compatible rollback. Writers can remain stopped until activation.
- Schedule `"$cli" backup` with the running version. Retain each dump and adjacent JSON manifest together. Rehearse with `"$cli" restore --check /absolute/path/to/dump.sql.gz` using the bundle compatible with that backup. A real `restore` without `--check` switches databases after verification, saves a pinned pre-cutover backup and retains the previous database. Confirm acceptable data loss first.
- If restore stops, inspect the recorded live, staging and previous database names before any rename. Follow the phase-specific recovery instructions. Keep writers stopped until the live database is unambiguous and schema-compatible. Use the enrolled Compose arguments below for any suggested Compose command. Verify status before resuming traffic.

```bash
docker compose --project-directory "$PWD" --project-name morsewell-test \
  --env-file "${ENV_FILE:-$PWD/.env}" -f "releases/$tag/docker-compose.yaml" ps -a
```
