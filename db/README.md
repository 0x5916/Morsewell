# PostgreSQL

The root Compose stack runs the upstream `postgres:18.7-alpine3.24` image with its
normal entrypoint and `postgres` command. The database uses PostgreSQL's own
configuration defaults; Morsewell does not ship a custom tuner or startup script.

## Configuration

| Variable | Purpose |
| --- | --- |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | Bootstrap administrator and application database. |
| `POSTGRES_DATA_PATH` | Host directory bind-mounted at `/var/lib/postgresql`; the cluster lives in `/var/lib/postgresql/18/docker`. Set this to the external disk mount used by the deployment. |
| `POSTGRES_MEMORY_LIMIT`, `POSTGRES_CPU_LIMIT` | Optional standard Docker/Compose resource limits. `0` means no limit. |
| `POSTGRES_SHM_SIZE` | Optional Docker `/dev/shm` size (default `2gb`). |

Changing the image, `PGDATA`, entrypoint, command or storage mount in Compose is
outside the managed workflow. The operational scripts only verify that the
running database's storage and `PGDATA` match the deployment enrollment. For
non-default PostgreSQL settings, use a reviewed repository change rather than
editing files inside `PGDATA`.

## Roles and migrations

[roles.sql](roles.sql) defines the least-privilege runtime role and the separate
migration role. `scripts/migrate.sh roles` provisions them; `scripts/migrate.sh
up` applies explicit transactional migrations; application startup only verifies
schema compatibility and never migrates.

## Operations

Use `make backup` for a consistent logical backup and `scripts/restore.sh` to
restore into a separate database before cutover. Inspect data with:

```bash
docker compose exec db psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"
docker compose logs db
```

If PostgreSQL does not start, read the container log first. Incorrect permissions
on `POSTGRES_DATA_PATH`, a changed storage mount, or an edited `PGDATA` are the
usual causes; the scripts stop and report the mismatch rather than repairing it.
