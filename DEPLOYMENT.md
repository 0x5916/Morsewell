# Morsewell production deployment

Deploy the root [Compose stack](docker-compose.yaml) on a Linux host. Use this procedure for installation and recovery, [scripts/README.md](scripts/README.md) for command flags, [example.env](example.env) for configuration defaults, and [db/README.md](db/README.md) for database tuning. Image versions live in Compose.

For a newly created Proxmox LXC, begin with [Fresh LXC setup](#fresh-lxc-setup), then follow [Clone and configure](#clone-and-configure) and [Build and verify](#build-and-verify). A host with Docker already installed can start at cloning.

## Requirements

Use Docker with Compose v2, Bash 4 or newer, Git, Make, gzip, and curl or wget; OpenSSL generates secrets. The scripts require GNU host utilities, so run them on the deployment host. Enable Docker at boot and reserve space for database data, images, and retained backups.

The shipped bindings expose the database at `127.0.0.1:${DB_PORT:-5432}`, backend at `127.0.0.1:8080`, frontend at `127.0.0.1:3000`, and pgAdmin at `127.0.0.1:${PGADMIN_PORT:-5050}`. Cloudflare Tunnel reaches services over the Compose network; a host reverse proxy uses loopback. Direct LAN access requires the explicit application binding changes below. Keep the database and pgAdmin private, and retain local access for health probes.

## Fresh LXC setup

Start with the container you already created from a **Debian LXC image/template** in Proxmox. This walkthrough covers an **unprivileged Debian 12 (Bookworm) or Debian 13 (Trixie) LXC**, the releases supported by [Docker's Debian installer](https://docs.docker.com/engine/install/debian/#os-requirements). The repository setup below reads the release codename from your image automatically.

All shell commands after the Proxmox step run as **root inside the LXC**, using its Console or `pct enter`. Docker builds supply the application's Node and Go runtimes; you do not need to install them in the LXC.

### 1. Prepare the container on Proxmox

For a small initial deployment, an example allocation is **4 CPU cores, 8 GiB RAM, and a 32 GiB root disk**. This is a starting allocation, not a capacity guarantee: image builds need temporary memory and disk space, and data/backups need room to grow. Give the container a stable LAN address, gateway, and working DNS.

With the container stopped, open **Options → Features** in Proxmox and enable **Nesting** and **keyctl**. Enable **Start at boot** in Options. These features allow nested containers and the keyctl system call used by Docker in an unprivileged LXC; see the [Proxmox feature definitions](https://github.com/proxmox/pve-container/blob/master/src/PVE/LXC/Config.pm).

Alternatively, run the following **on the Proxmox host**. Replace `123` with your newly created, stopped container's ID. The `--features` argument sets the feature list; retain any other enabled feature flags if the container already has them.

```bash
CT_ID=123
pct config "$CT_ID"
pct set "$CT_ID" --features nesting=1,keyctl=1 --onboot 1
pct start "$CT_ID"
pct enter "$CT_ID"
```

You are now inside the LXC. Nested Docker compatibility depends on the Proxmox host's kernel and container configuration. The Docker smoke test below is the checkpoint before installing Morsewell. Proxmox recommends a QEMU VM when stronger isolation or live migration is required; see its [container guide](https://github.com/proxmox/pve-docs/blob/master/pct.adoc).

### 2. Install the host tools inside the LXC

```bash
cat /etc/os-release
apt-get update
apt-get upgrade -y
apt-get install -y ca-certificates curl git make openssl nano \
  bash coreutils findutils gzip iproute2
ip -brief address
getent hosts download.docker.com
```

In `/etc/os-release`, confirm `ID=debian` and either `VERSION_ID="12"` / `VERSION_CODENAME=bookworm` or `VERSION_ID="13"` / `VERSION_CODENAME=trixie`. Note the LXC's LAN IP. If your template uses another release, check Docker's supported releases before continuing; do not point an older Debian installation at the Trixie repository. If package downloads or name resolution fail, fix the container's network/DNS settings in Proxmox.

### 3. Install Docker Engine and Compose

Set up the official Docker APT repository for this fresh Debian installation, following [Docker's Debian guide](https://docs.docker.com/engine/install/debian/#install-using-the-apt-repository):

```bash
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/debian/gpg \
  -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc

cat > /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/debian
Suites: $(. /etc/os-release && echo "$VERSION_CODENAME")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF

apt-get update
apt-get install -y docker-ce docker-ce-cli containerd.io \
  docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker
systemctl is-active docker
docker --version
docker compose version
docker run --rm hello-world
```

Continue when the service reports `active`, Compose prints its version, and the test container prints its success message. If Docker fails, inspect `systemctl status docker` and `journalctl -u docker --no-pager -n 100`; check the LXC features and host configuration before building the application.

### 4. Prepare persistent database storage

```bash
install -d -m 0755 /data/postgres
findmnt -T /data/postgres
df -h / /data/postgres
```

On a fresh container, `/data/postgres` is a directory on its persistent root disk. If using a separate disk or Proxmox mount point, attach it before this step and confirm `findmnt` reports the intended filesystem. Set `POSTGRES_DATA_PATH` to the path visible **inside the LXC**. External bind mounts can need ownership mapping for an unprivileged container; resolve write-permission errors before deployment.

The root-owned bind-mount parent must allow the image's PostgreSQL user to traverse it. Keep this parent at `0755`; a root-owned `0700` parent prevents startup. The image creates and protects the actual cluster directory, `/data/postgres/18/docker`, with mode `0700`; do not make that `PGDATA` directory public.

Proxmox backups exclude host bind-mount contents; enable the backup option for additional managed storage mount points and keep the SQL backups described below. See [Proxmox mount-point backup behavior](https://github.com/proxmox/pve-docs/blob/master/pct.adoc#backup-of-container-mount-points).

## Clone and configure

Inside the LXC, clone the complete repository into `/opt/morsewell`; Compose bind-mounts [db/tune.sh](db/tune.sh), so the Compose file alone is insufficient. Run all subsequent commands from the checkout root. If you already have a checkout and `.env`, use those rather than copying over your configuration.

```bash
git clone https://github.com/0x5916/Morsewell.git /opt/morsewell
cd /opt/morsewell
install -m 600 example.env .env
openssl rand -base64 32
nano .env
```

Paste the generated value into `JWT_SECRET` and fill the required values below. In Nano, save with **Ctrl+O**, confirm with **Enter**, then exit with **Ctrl+X**. Keep `.env` out of Git and do not source it as shell code; values such as the sender address contain spaces.

| Configuration  | Required values and meaning                                                                                                                                      |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database       | `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`; select `POSTGRES_DATA_PATH` on persistent storage. An unset path falls back to `./data/postgres`.           |
| Access tokens  | `JWT_SECRET`: base64 bytes; `make check` requires at least 32 decoded bytes.                                                                                     |
| Email          | `RESEND_API_KEY`, `RESEND_FROM_EMAIL`; both are required by backend startup validation.                                                                          |
| Browser API    | `PUBLIC_API_BASE`: browser-reachable V1 URL, for example `https://api.morsewell.com/v1`. It is embedded when the frontend is built.                              |
| CORS           | `CORS_ORIGINS`: comma-separated frontend origins. This is backend runtime configuration.                                                                         |
| Auth source    | `AUTH_TRUSTED_PROXY_CIDRS`: optional comma-separated proxy CIDRs; empty by default. See [authentication source attribution](#authentication-source-attribution). |
| Google sign-in | Optional `GOOGLE_CLIENT_ID` and matching build-time `PUBLIC_GOOGLE_CLIENT_ID`; leave both empty to disable. See [Google sign-in setup](#google-sign-in-setup).   |
| pgAdmin        | `PGADMIN_DEFAULT_EMAIL`, `PGADMIN_DEFAULT_PASSWORD`: separate from database credentials; used to initialize its account.                                         |
| Test notice    | `PUBLIC_TEST_ENVIRONMENT`: build-time opt-in, default `false`; `PUBLIC_OFFICIAL_URL`: official site linked from the notice, default `https://morsewell.com`.     |

### Test-environment notice

Set `PUBLIC_TEST_ENVIRONMENT=true` on a test or staging build only. The static frontend then shows an accessible
first-visit dialog ("You're on the test site"), remembers the acknowledgement in that browser session, and keeps a
small persistent test-site indicator after dismissal. The primary action links to `PUBLIC_OFFICIAL_URL`; it never
redirects on its own. All five locales, themes and palettes use the normal message catalogue and design tokens.

The frontend image writes `add_header X-Robots-Tag "noindex, nofollow" always;` into
`/etc/nginx/morsewell/robots/` only when `PUBLIC_TEST_ENVIRONMENT=true`; a deployment that supplies its own nginx
configuration must add the equivalent header itself. Keep the flag `false` or unset in production, and rebuild the
frontend after changing it because these values are inlined at build time. The isolated acceptance Compose file sets
both values explicitly.

Set the database's RAM budget on a shared or nested host; see [PostgreSQL resource tuning](#postgresql-resource-tuning). The template selects PGTune's web profile; other tuning inputs remain commented until you remove their leading `#`. Review optional ports, HTTP timeouts, connection pool settings, and tunnel values in [example.env](example.env), then run `make check`.

For an initial **LAN installation**, explicitly change the frontend and backend bindings in `docker-compose.yaml` to `"3000:80"` and `"8080:8080"`, respectively, and restrict those ports to your intended LAN clients with the upstream firewall. Keep database and pgAdmin bindings on loopback. These application binding changes enable the host health probes and direct LAN access. Then replace the following values in `.env`. This example assumes the LXC is `192.168.1.50` with the 4-core/8-GiB allocation above; substitute its actual IP. These are settings to edit, not commands to run:

```dotenv
POSTGRES_DATA_PATH=/data/postgres
POSTGRES_TUNE_MODE=pgtune
POSTGRES_MEMORY_LIMIT=2g
PUBLIC_API_BASE=http://192.168.1.50:8080/v1
CORS_ORIGINS=http://192.168.1.50:3000
```

The database budget leaves room for the backend, pgAdmin, and builds; adjust it for your allocation. The local calculator derives PostgreSQL settings without copying values from the PGTune website. CPUs are detected; uncomment `POSTGRES_CPU_LIMIT` if the database needs a smaller share. With `POSTGRES_SHM_SIZE` commented, the deployment scripts calculate `/dev/shm` capacity before creating the container; the 2-GiB budget gives 256 MiB. See [the tuning guide](db/README.md) for this legacy tuning policy and optional overrides.

Fill `POSTGRES_PASSWORD`, `PGADMIN_DEFAULT_EMAIL`, `PGADMIN_DEFAULT_PASSWORD`, `JWT_SECRET`, `RESEND_API_KEY`, and `RESEND_FROM_EMAIL` as well. Use separate database and pgAdmin passwords, your Resend API key, and a sender configured in Resend.

`PUBLIC_API_BASE` must be reachable from the computer opening the website. Browser `localhost` means that computer, not the LXC; `backend` is only a Docker-network hostname. Replace the sample's public API URL before building your own installation. For HTTPS/public access, use the hostnames described in [Public access](#public-access) instead of the LAN URLs.

```bash
make check
make tune
```

Proceed when validation exits successfully and the read-only preview shows the intended database budget and settings. Neither command starts PostgreSQL; Docker container startup and browser connectivity are verified next.

### Google sign-in setup

Create a Google OAuth client of type **Web application**, configure OAuth branding, and add the exact frontend origins under Authorized JavaScript origins, following [Google's setup guide](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid). This integration uses the GIS popup callback, so it needs no Google client secret or redirect endpoint. Set matching `GOOGLE_CLIENT_ID` and `PUBLIC_GOOGLE_CLIENT_ID`; Compose passes the former to the API and the latter as a frontend build argument.

Set `CORS_ORIGINS` to the intended HTTPS frontend origins. Explicit HTTP localhost origins are allowed for development; ordinary HTTP LAN origins cannot enable Google sign-in. Unlike the general development API policy, Google always checks its exact allowlist. Existing reverse-proxy CSP/COOP settings must permit Google's SDK and popup communication; verify the real browser flow before rollout and change headers only when required by Google's guidance. The [backend guide](backend/README.md#google-sign-in) owns runtime configuration and the API and schema acceptance gates.

Rebuild the frontend after changing its client ID. Backend startup adds the `user_identities` table through the existing additive migration path. Validate the migration and existing account preservation against a disposable database before an authorized rollout. Source implementation and mocked browser tests do not establish that a live Google client/origin is configured correctly.

## Build and verify

Complete [deployment enrollment](#deployment-enrollment) before issuing these commands. The example selects production. Use `test` or `private` if that is the enrolled environment.

```bash
MORSEWELL_EXPECT_ENV=production make deploy
MORSEWELL_EXPECT_ENV=production make status
MORSEWELL_EXPECT_ENV=production make backup
```

Deployment requires a prepared, private `.env` and [deployment enrollment](#deployment-enrollment). It can generate a missing JWT secret. It builds the images, waits for database/backend/frontend/pgAdmin container health, and probes backend and frontend HTTP endpoints. Deployment also requires the pgAdmin HTTP probe to pass. `make status` requires healthy critical services and a verified, finalized release. Its pgAdmin HTTP probe and tunnel problems are warnings. See [the status exit contract](scripts/README.md#safety-and-exit-behavior).

The [frontend image](frontend/Dockerfile) installs the locked development dependencies and runs `npm run verify` before building. IndexedDB tests use `fake-indexeddb`, which is declared in [frontend/package.json](frontend/package.json) and pinned by [frontend/package-lock.json](frontend/package-lock.json). A failed verification gate stops the image build; fix the reported failure in the repository before deployment.

The frontend builder uses patched Node 26.13.1. Both the frontend runtime and the [derived pgAdmin image](pgadmin/Dockerfile) require patched system Brotli; pgAdmin also updates its independent Python binding. Both Compose stacks build that pgAdmin image for the web service and its configuration renderer. Rebuild these images when applying the [HTTP2Shell remediation contract](docs/http2shell-remediation.md); pulling the upstream pgAdmin image alone does not apply the Morsewell dependency patch. Runtime checks are documented in the [script guide](scripts/README.md#regression-checks).

Local endpoints are frontend `http://127.0.0.1:3000`, health `http://127.0.0.1:8080/v1/health`, and pgAdmin `http://127.0.0.1:5050` unless its port changed. `pgadmin-config` exits after rendering configuration; exit 0 is expected.

From **inside the LXC**, check the running services and local endpoints:

```bash
docker compose ps -a
curl --fail http://127.0.0.1:8080/v1/health
curl --fail --head http://127.0.0.1:3000/
```

Then open `http://192.168.1.50:3000` from another computer on the LAN, using your LXC's actual IP. Confirm the homepage loads, guided training plays audio, and the browser can reach `http://192.168.1.50:8080/v1/health`. Account/email features also need the configured backend and Resend credentials. Port 5050 is loopback-only, so the LAN IP will not expose pgAdmin; use the protected tunnel described below or an SSH forward to the LXC if SSH is configured.

For LAN-only use with no tunnel token, stop the unused tunnel after deployment:

```bash
docker compose stop cloudflared
```

Deploy/update starts it again with the stack, so repeat this step while using LAN-only access. Protect the published ports with the Proxmox/upstream firewall, allowing 3000 and 8080 only from the intended LAN clients and keeping 5432 private. Docker-published ports can bypass an in-container UFW firewall; see [Docker's firewall limitations](https://docs.docker.com/engine/install/debian/#firewall-limitations).

If this first installation fails, use the matching checkpoint:

| Symptom                                              | Check                                                                                                                      |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `apt-get update` or image pulls cannot resolve hosts | LXC IP, gateway, DNS, and outbound network access.                                                                         |
| Docker cannot start a test container                 | Nesting/keyctl, `journalctl -u docker`, and the Proxmox host's container/kernel configuration.                             |
| A build is killed or reports no space                | LXC memory allocation and free space for image layers/builds; increase resources before retrying.                          |
| Database fails to initialize or write its data       | `docker compose logs --tail=100 db`, the storage mount, permissions, and explicit database limits.                         |
| Backend keeps restarting                             | `docker compose logs --tail=100 backend` and the required values listed above.                                             |
| Homepage loads but account/API requests fail         | Browser-reachable `PUBLIC_API_BASE`, matching `CORS_ORIGINS`, and access to port 8080; rebuild after changing the API URL. |

## Isolated UI acceptance stack

The owner-approved acceptance environment on `pve-104` uses application revision
`ac25e57`, separate from `/opt/opencw`. Its configuration lives in
[`scripts/acceptance-stack/`](scripts/acceptance-stack/compose.yaml). Keep its
Compose file in `/opt/ditpath-ui-acceptance`, with the approved `git archive`
extracted into `source/` and `source/REVISION` containing `ac25e57`. Verify the
archive checksum before extracting; the revision marker alone is not integrity
evidence. Do not run this Compose file inside the repository.

Copy `prepare.py` and `compose.yaml` into that directory, then run:

```sh
cd /opt/ditpath-ui-acceptance
python3 prepare.py /opt/ditpath-ui-acceptance
docker compose -p ditpath-ui-acceptance --env-file runtime/stack.env config --quiet
docker compose -p ditpath-ui-acceptance --env-file runtime/stack.env build
docker compose -p ditpath-ui-acceptance --env-file runtime/stack.env up -d
```

Preparation creates new mode-600 secrets and a same-origin `/v1` proxy derived
from the checked-in nginx configuration. PostgreSQL uses only `runtime/postgres`.
The API, database and test runner share an internal network; only nginx joins an
access bridge and publishes **loopback** ports 3001 and 8081. Docker does not
publish ports on an internal-only network, so both published ports belong to
nginx. External email delivery is blocked and Google sign-in is disabled. The
existing stack, volumes, images and public access are not reconfigured.

After the API has migrated the fresh database, the optional `checks` profile
builds the existing Go builder target and runs database-backed tests. Its DSN
points only to the acceptance database. Record actual pass/skip counts; use
`go vet ./...` as an additional command in that test container.

Forward 3001 and 8081 over SSH, then open `http://127.0.0.1:3001`. Both
`127.0.0.1:3001` and `localhost:3001` are allowed test origins; they have separate
browser storage, which can test restoration without claiming cross-browser
compatibility. Run `python3 scripts/acceptance-stack/check-api.py --output-dir
/private/tmp/ditpath-ui-acceptance-runtime` from the local checkout. This uses only
the forwarded 8081 API and writes reusable disposable A/B credentials privately
outside the repository, plus a separate assertion report. Never print or commit
the credentials. Registration sends no email; verification/Forum tests are outside
this setup. Cloudflare exposure and native-phone access are subsequent steps.

## Public access

For Cloudflare Tunnel, configure `CLOUDFLARED_TUNNEL_TOKEN` and route public hostnames to `http://frontend:80`, `http://backend:8080`, and, if needed, `http://pgadmin:80` on the Compose network. Put a restrictive Cloudflare Access policy in front of pgAdmin. `CLOUDFLARED_PROTOCOL` selects the tunnel transport. The service always starts with the stack; an empty token causes restart loops. Stop it explicitly when using a different proxy.

A reverse proxy must terminate TLS and forward the frontend to port 3000 and API to port 8080. Preserve both `/v1` and `/v2` API paths. If adding a public path prefix, include the V1 path in `PUBLIC_API_BASE` and configure proxy rewriting consistently. Rebuild the frontend after changing that value; recreate the backend after changing CORS. Production uses `GIN_MODE=release`, which disables profiling routes; development registers `/debug/pprof/*`, so keep development profiling private.

### Domain migration

1. Verify ownership and authoritative DNS delegation of the exact target hostname before enabling redirects or device recovery. On the existing host, keep the checkout at `/opt/opencw` with its original Compose project, volume names, database role, database name and JWT secret. Record the current revision, running image IDs, and resolved Compose configuration in a root-only backup directory. Save the images, environment, pgAdmin settings, and database with globals. Run `sha256sum --check` on the backup. Restore both SQL files with `ON_ERROR_STOP=1` in an isolated instance of the same PostgreSQL image and compare each dumped table's row count. Record the applicable DNS, tunnel ingress, redirects, TLS and sending-domain settings before editing them.
2. Add proxied tunnel DNS records for `morsewell.com`, `www.morsewell.com` and `api.morsewell.com`. Add the two web hostnames to the existing frontend ingress and the API hostname to the existing backend ingress before the tunnel's catch-all. Keep the legacy web and API routes, preserve the incoming Host, and retain the existing private pgAdmin Access policy. Verify edge certificates cover the new names and test the HTTPS API health endpoint. [Cloudflare tunnel DNS](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/dns/)
3. Add the sending domain in Resend. In Cloudflare, publish each record Resend assigns using its exact name, type, value, priority where specified, and proxy setting. For the Morsewell domain, Resend assigned a DKIM TXT record and DNS-only CNAME records for `rsend` and `send`. Preserve existing mail routing and DNS policies. Confirm Resend has verified sending for the domain, check the sending key’s domain scope, and verify delivery to a controlled inbox. Keep the previous sender working for queued mail and rollback. [Resend domain verification](https://resend.com/docs/dashboard/domains/introduction)
4. Set `PUBLIC_API_BASE=https://api.morsewell.com/v1` and `PRERENDER_ORIGIN=https://morsewell.com`. Add `https://morsewell.com` to the existing production CORS allowlist. If Google sign-in is enabled, add the new JavaScript origin to its existing OAuth client. Set the verified `RESEND_FROM_EMAIL` and update the unsubscribe URL for new mail if owner email is enabled. Existing mail clients can continue to POST to the old API. Deploy the checked merge revision and probe both API hostnames.
5. The web origin issues permanent redirects preserving paths and queries. Allow two exact HTTPS exceptions on the old apex through any edge redirect rules. `/recover-device.html` lets learners copy browser-local progress through Settings while retaining the original. `/service-worker.js` retires the legacy offline app. Test both exceptions, a localized deep link, an unknown page, canonical and alternate links, login, and a delivered verification email. Existing learners sign in again on the new origin. Keep the old HTTPS redirects for at least one year and retain the old and new Search Console properties. After validating redirects and canonicals, submit the new sitemap and file a Change of Address from each verified legacy web host (`opencw.net` and `www.opencw.net`) to `morsewell.com`. [Google’s site move guide](https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes)
6. For rollback, restore the previous environment and revision, reload saved images if necessary, retag each running image ID under its former Compose image name, and recreate the affected services with `--no-build` in the original project. Restore changed edge rules and ingress settings from the recorded values. Continue serving a compatible frontend at the new HTTPS origin and keep its API accessible. Learners may already have unsynchronized sessions there, and clients can cache permanent redirects. Verify the old web origin and API, authentication, and the original mail sender. This migration preserves the database schema. Use the database restore procedure only for confirmed data damage, after capturing writes made since the backup.

### Cloudflared security update reminder

As of 28 October 2026, Cloudflare's [latest stable release is 2026.10.5](https://github.com/cloudflare/cloudflared/releases/tag/2026.10.5). Upgrade every tunnel connector to the latest stable release when applying the current security update. The Compose service uses `:latest`, but restarting an existing container does not pull a new image. On each deployment host, during an authorized maintenance window:

```bash
docker compose pull cloudflared
docker compose up -d --no-deps cloudflared
docker compose exec cloudflared cloudflared --version
docker compose logs --tail=50 cloudflared
```

Verify the running version and successful tunnel connections, then check the public application URL. Repeat for connectors outside this Compose stack using their installation method. Publishing Git commits does not update running connectors. This reminder does not establish that any deployed connector has been upgraded.

### Authentication source attribution

The root [environment template](example.env) and [Compose stack](docker-compose.yaml) pass `AUTH_TRUSTED_PROXY_CIDRS` to the backend with an empty default. Empty/unset trusts no proxy, so public login and registration use the canonical transport peer. Users behind the same Cloudflare Tunnel/reverse-proxy peer therefore share 10 login and 3 registration admissions per rolling minute, alongside the combined per-process quota. Restarts reset history and additional backend processes multiply limits; [the API contract](backend/API.md#authentication-resource-admission) owns responses and precedence.

Enabling a production allowlist requires separate explicit authorization from the deployment owner. Before activation, verify the actual TCP peer addresses and approve only their required CIDRs, then verify each approved proxy constructs or sanitizes the complete `X-Forwarded-For` chain. CIDR membership alone does not prove header provenance. Do not infer trust from Docker/private address ranges or copy an unverified allowlist. No production CIDRs are supplied by this packet.

The [auth source resolver](backend/internal/authlimits/source.go) accepts forwarding only from approved peers, validates every element across all `X-Forwarded-For` fields, and ignores other forwarding/platform headers. Configuration is validated before database startup or listening; malformed CIDRs, empty list elements, and trust-all prefixes fail startup. This setting controls source attribution and logging for rate-limited authentication requests, including Google linking. Gin proxy behavior and quotas are configured independently. Policy and acceptance requirements are enforced by the [resolver tests](backend/internal/authlimits/source_test.go) and [limiter tests](backend/internal/authlimits/limiter_test.go).

## Deployment enrollment

Before running deploy, update, backup or restore, install Python 3.9+ alongside Bash and Docker Compose. Prepare the root `.env` with mode `0600`, the PostgreSQL bind directory and a private backup directory. Keep the same privileged operator account for these commands. Run on the Linux Docker host with the expected local Docker context selected. The script pins both the local socket and daemon ID. Provision the [shared Linux lock directory](scripts/README.md#safety-and-exit-behavior) before using managed scripts.

Create `.morsewell-deployment.json` in the checkout using mode `0600`. This ignored file contains paths and deployment identifiers. Keep credentials in the environment file. Use `docker context show`, `docker context inspect CONTEXT --format '{{.Endpoints.docker.Host}}'`, and `docker info --format '{{.ID}}'` to verify the expected context, local socket and daemon independently. Inspect only named fields from the existing project to confirm the working directory, config files and PostgreSQL mount before enrollment. The following values illustrate the test deployment layout. Confirm every value against the actual host and supplied override.

```json
{
  "version": 1,
  "environment": "test",
  "repository": "/opt/morsewell",
  "deployment_root": "/opt/morsewell",
  "project": "morsewell",
  "docker_context": "default",
  "docker_endpoint": "unix:///var/run/docker.sock",
  "docker_id": "REPLACE_WITH_VERIFIED_DAEMON_ID",
  "compose_files": ["/opt/morsewell/docker-compose.yaml", "/opt/morsewell/docker-compose.override.yaml"],
  "env_file": "/opt/morsewell/.env",
  "backup_dir": "/opt/morsewell/backups",
  "database": {
    "name": "REPLACE_WITH_ENROLLED_DATABASE",
    "role": "REPLACE_WITH_ENROLLED_ROLE",
    "data_path": "/opt/morsewell/data/postgres",
    "pgdata": "/var/lib/postgresql/18/docker"
  },
  "site_origin": "https://test.morsewell.com",
  "api_base": "https://test-api.morsewell.com/v1",
  "ports": [
    ["db", "127.0.0.1", "5532", "5432", "tcp"],
    ["backend", "127.0.0.1", "8180", "8080", "tcp"],
    ["frontend", "127.0.0.1", "3100", "80", "tcp"],
    ["pgadmin", "127.0.0.1", "5051", "80", "tcp"]
  ]
}
```

Use physical absolute paths for both the effective Compose files and PostgreSQL bind. Each port entry identifies the service, host address, published port, service port and protocol. Record all published TCP and UDP endpoints. An empty host address represents an unspecified bind. Match `site_origin` to `PRERENDER_ORIGIN` and include it in `CORS_ORIGINS`. Match `api_base` to `PUBLIC_API_BASE`. The `test` environment requires the test notice. Use `production` for public production and `private` for a deployment that uses local URLs.

Supply `MORSEWELL_EXPECT_ENV` on every managed invocation, including scheduled jobs and dry runs. For example, `MORSEWELL_EXPECT_ENV=test make update DRY_RUN=1` asserts the test enrollment. Use `make deploy` only for an initial installation with an empty PostgreSQL bind directory and no containers in the enrolled Compose project. On the former test revision `3100eb9`, the loaded updater still uses default ports and one Compose file. Adopting managed scripts requires a deliberate code-only checkout change that retains the original deployment directory, Compose overrides, `.env`, data and backups. Capture the running container IDs and inspect their Compose ownership before changing files. Review bind-mounted scripts before updating the checkout because the existing containers can see those files immediately. A code-only checkout does not certify a new running release. Do not run the legacy update to adopt the new scripts.

### Code-only adoption from the pve-104 test checkout

This procedure is for an authorized maintenance session after review. Its endpoint is the new script checkout with the existing application still running.

1. Confirm the host and physical checkout, then run `uname -s`, `bash --version` and `python3 --version`. Require Linux, Bash 4+ and Python 3.9+. From the same Linux host and mount namespace used by scheduled jobs, provision `/run/morsewell-locks` as a physical directory with mode `0700` owned by the single deployment operator. For a root-operated installation use `sudo install -d -m 0700 -o root -g root /run/morsewell-locks`. Arrange for the directory to exist after reboot before enabling managed jobs. Keep its resource directories and owner files in place while any operation can run.
2. Record the current Git SHA and running container/image IDs. Confirm the expected context with `docker context show` and its Unix endpoint with `docker context inspect CONTEXT --format '{{.Endpoints.docker.Host}}'`. Set the verified `socket` and `project` in the inspection commands below. Start from the intended Docker configuration and unset inherited Docker endpoint, Compose and probe overrides. Inspect only this project. Keep actual environment values and credentials out of logs.

   ```bash
   docker --host "$socket" info --format '{{.ID}}'
   docker --host "$socket" ps -aq --filter "label=com.docker.compose.project=$project" |
     while IFS= read -r id; do
       docker --host "$socket" inspect --format '{{.Id}} {{.Image}} {{json (index .Config.Labels "com.docker.compose.project")}} {{json (index .Config.Labels "com.docker.compose.project.working_dir")}} {{json (index .Config.Labels "com.docker.compose.project.config_files")}} {{range .Mounts}}{{if eq .Destination "/var/lib/postgresql"}}{{.Type}} {{.Source}}{{end}}{{end}}' "$id"
     done
   ```
3. Fetch the reviewed commit directly with Git. Confirm there are no tracked edits using `git status --short --untracked-files=no`. Review `git diff HEAD NEW_SHA -- db/tune.sh db/pgtune.sh scripts/render-pgadmin.py` and any other checkout paths mounted by the running project. Postpone the switch if it would change a live input or collide with local files. Preserve the prior SHA, overrides, the private `.env`, data, old images and protected configuration copies. Leave the other projects alone.
4. Verify a recent backup according to the deployment’s recovery policy, or take a separately authorized backup using the existing procedure before pausing it. Pause scheduled legacy jobs and wait for active operations to finish. Record how backups will resume and the maximum acceptable gap. Prepare the private enrollment with the observed labels, exact file order, database mount and test endpoints. Switch code only with `git checkout --no-overwrite-ignore --detach NEW_SHA`.
5. From the adopted checkout run `MORSEWELL_EXPECT_ENV=test scripts/check-deployment.sh`. This read-only check validates daemon, context, labels, the resolved Compose inputs, the running database mount and database environment, and the expected published ports, site/API origins, CORS and test notice. It also checks lock-directory ownership and mode. Verify the same container and image IDs and the test application's health separately. The check does not create backups, start containers or validate public reachability.
6. If a category fails, stop and compare the relevant source with the independently recorded identity. Correct an enrollment transcription error or unsafe permission only after confirming the actual resources are the intended ones. If live labels or paths differ from the intended configuration, defer for separately approved remediation. If backup coverage cannot resume promptly through an enrolled, separately authorized backup, return to the recorded prior checkout and resume the approved legacy backup process. Keep that process and managed jobs mutually exclusive.
7. Record the adopted script SHA separately from the running release. A detached checkout has no upstream, so an eventual managed update needs an explicit compatible `--ref`, or an attached branch with tracking configured. Require the intended update branch to contain the approved Phase A implementation and matching operational inputs before any managed update. Code-only adoption authorizes neither update nor restore.

## Updates and rollback

```bash
MORSEWELL_EXPECT_ENV=production make update DRY_RUN=1
MORSEWELL_EXPECT_ENV=production make update
```

The updater requires a clean tracked working tree and resolves a branch, tag or commit to one SHA. The compatibility gate rejects changes to managed operational files. The updater renders the target Compose inputs before checkout and checks ports. It records the original checkout and enrolled runtime, retains a pinned database backup, snapshots every observed service image and revalidates the target after checkout. Pulls and builds finish before service replacement. Health and runtime identity must match the prepared target before the branch can advance and the verified release is published. See [Interrupted operations](#interrupted-operations).

Deployment-specific Compose overrides are part of the effective configuration. If `docker-compose.override.yaml` exists beside `docker-compose.yaml`, deploy, update, status and recovery load it automatically, matching Compose's conventional override discovery. For differently named files, set `MORSEWELL_COMPOSE_FILES` to a colon-separated list of the base file and each override; relative paths resolve from the checkout root. Do not use this to hide required application configuration: pass the same list to every operational command and keep the files deployment-owned, not tracked. This is how an installation can remap host ports and bindings without changing the repository.

Before build/up replaces a healthy stack, deploy and update validate the resolved Compose configuration and compare its published host ports with other running Docker containers. A conflict, such as another stack already holding a requested host port, fails before any service is stopped. Health probes during deployment and recovery use the same Compose file list and derive their local ports from the effective configuration. Rehearse with the dry-run invocation above.

Backend startup runs GORM `AutoMigrate`. An image rollback does not undo database changes. Establish compatibility against a disposable database before restarting an older backend. If recovery requires restoring an older database, preserve the current database and reconcile writes made since the selected backup before approving any replacement. Managed updates require a pinned data and globals backup. See [script flags](scripts/README.md#script-reference).

### Interrupted operations

Run `MORSEWELL_EXPECT_ENV=test scripts/recover.sh` from the same physical enrolled checkout. Replace `test` with the actual enrolled environment. The command takes the Phase A resource locks, matches enrollment and Docker ownership, and compares the journal against observed resources. Managed update, deploy, backup and restore refuse entry while a journal remains pending. Leave Docker and Git idle during recovery.

The operator-owned `.morsewell-operations/` directory holds `current.json`, archived terminal journals and configuration snapshots. The directory must have mode `0700` and files mode `0600`. Effective Compose snapshots can contain interpolated credentials. Keep them private and never paste them into a report or log. The journal itself records revisions, image IDs, fingerprints and recovery references. Published `.deploy-state` is a private JSON observed-release record separate from Git HEAD. Status may observe a release while finalization is still pending. Use the journal stage and the separate operational readiness verdict to decide whether the deployment is ready.

- **Planned or prepared.** Recovery requires the original containers, images and runtime states to match. It restores the recorded attached branch or detached commit and verifies the previous effective configuration. It leaves the captured images and backups intact.
- **Replacing.** A daemon request may have been applied even if the client reported failure. Recovery accepts the prepared target only if each expected service's observed image and Compose configuration hash matches and the health checks pass. It can repeat branch finalization and release publication. It does not retry service replacement.
- **Mixed resources, drift or incompatible schema.** Keep the journal, private snapshots, Docker anchors and pinned backups. Record the current container and image IDs through the enrolled context and compare them to the private journal. Review configuration differences without printing secrets. Obtain an approved forward-recovery or database-compatibility decision before modifying the stack. Once the actual runtime matches the approved target again, the locked recovery command can recheck and finalize. Preserve any database writes since the backup. The operation stays fenced until safely resolved.
- **Complete or aborted.** Running recovery again does not change the stack. Retain images, pinned backups and journals according to the approved recovery policy. This phase has no automated snapshot-forgetting or deletion command.

The journal recovers shell and host interruption by reconciling actual state. Filesystem loss, manual Docker actions and incompatible database migrations require separate recovery. Git-only adoption of new tools does not publish a running release.

### Adopt reviewed operational tools under Phase A locks

A host still on pre-enrollment tools must follow the [code-only Phase A adoption](#code-only-adoption-from-the-pve-104-test-checkout) before running this helper. For an enrolled Phase A checkout, pause jobs and verify the existing backup and read-only enrollment. From the physical deployment root, obtain both reviewed commits through the separately approved Git procedure. Use their full SHAs and inspect the exact helper from the reviewed target before running it.

```bash
set -o pipefail
git show "$reviewed_target:scripts/adopt-operations.py" |
  MORSEWELL_EXPECT_ENV=test python3 - "$approved_current" "$reviewed_target"
```

The helper loads the currently installed enrollment and lock code and holds those locks across the checkout. It refuses a dirty tracked checkout, a pending journal, and changes to enrolled Compose files or Git-backed live bind-mount inputs. The switch leaves HEAD detached. Verify the running container and image IDs and restore scheduled backups under the approved procedure before resuming jobs. Record the status diagnostics and adopted SHA separately. A code-only adoption may leave healthy services with no verified release record and a nonzero readiness status. If adoption is interrupted or fails post-checkout verification, keep jobs paused, inspect HEAD and the retained configuration, and perform the reviewed code-only recovery as the deployment operator. The standard update compatibility gate remains unchanged.

## Owner dashboard

Sign in with the existing owner account. To find its permanent ID once, start psql on the deployment host:

```sh
docker compose exec db sh -c 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

At the psql prompt, run `SELECT id, username FROM users WHERE username = 'your_exact_username' AND deleted_at IS NULL;`. Set `ADMIN_USER_ID` in the root `.env` to that UUID, recreate the backend with `docker compose up -d --no-deps backend`, then open **Profile → Admin**. Clear the setting and recreate the backend to revoke access. An empty setting disables the dashboard.

### Custom learner email

`OWNER_EMAIL_ENABLED` defaults to `false`. The account menu, email preferences, and existing message history can be used with sending disabled. Verification codes use their existing sending configuration.

For a future activation, set a monitored `OWNER_EMAIL_REPLY_TO` mailbox, `OWNER_EMAIL_FOOTER` with the sender identity and mailing address, and `OWNER_EMAIL_UNSUBSCRIBE_URL` to the publicly reachable HTTPS URL for `/v1/email/unsubscribe`. The public endpoint must accept the browser confirmation and mail clients’ one-click form POSTs without signing in. Exclude unsubscribe query strings from proxy access logs. The Go service omits that route from its request log. `RESEND_FROM_EMAIL` supplies the verified sender. Enable the feature only when these settings are ready and test the unsubscribe URL and signed mail headers on a controlled mailbox as part of activation.

## pgAdmin administration

pgAdmin's web login uses `PGADMIN_DEFAULT_*`; its database connection uses `POSTGRES_*`. Editing the former after the first initialization does not reset an existing account. Reset through the user interface or the container's `setup.py update-user` command, using the existing login email. Deleting its volume discards saved accounts, servers, and preferences.

The shared [renderer](scripts/render-pgadmin.py) writes `servers.json` and a private per-login `.pgpass` into `pgadmin_data`, escapes all credential fields, and selects that passfile in the connection parameters. It uses host `db`, port 5432, and the configured database role. Startup replaces the configured pgAdmin account's saved server list with this managed Morsewell connection. Bring the stack up after credential changes so the renderer runs; restarting pgAdmin alone does not run it. A password saved separately in pgAdmin must also be updated. The volume holds the database password in plain text; protect it like `.env`. The configured connection uses `sslmode=prefer` and master-password protection is disabled.

## Backups and recovery

```bash
MORSEWELL_EXPECT_ENV=production make backup
MORSEWELL_EXPECT_ENV=production scripts/restore.sh --file backups/morsewell_TIMESTAMP.sql.gz
```

Backups are verified gzip plain-SQL dumps, with companion globals dumps for roles and grants. Default retention is 14 dumps; `--keep 0` disables pruning. Restore stages inputs before any database recreation and pins its recovery dump until verification succeeds. Keep copies off the host and protect configuration and pgAdmin state separately. Backup frequency determines how much recent data can be lost; the scripts do not implement continuous recovery.

Restore replaces the live database by default: it requires a database-name confirmation unless `--yes`, takes a pre-restore backup unless `--no-backup`, drops/recreates the database, and loads the data in one transaction. A failed load rolls back that load; the previous database was already dropped. Globals restoration is separate and best-effort. `--append` writes into the existing live schema without the single-transaction guarantee and can leave partial changes. Restart the backend after a successful restore.

For off-host recovery, keep approved encrypted copies of each selected data dump and its companion globals, plus the matching deployment configuration in separate access-controlled storage. Record the PostgreSQL version, creation time and checksums with the copies. A dump on the database filesystem only covers failures that leave that filesystem accessible. Restrict access to role dumps and retain the means to decrypt independently of the deployment host.

Rehearse with the intended PostgreSQL version in an isolated stack with a new data path, separate credentials and no public ingress. Verify the copied checksums, load required roles and the data, then verify schema, constraints, representative records and application reads. Record the recovery time and the latest recoverable data timestamp. Use synthetic data for ordinary development rehearsals. Real backup transfer or restoration requires explicit approval. The current restore script accepts its own `.sql` and `.sql.gz` formats. pgAdmin custom dumps require `pg_restore`.

The root database is a host bind mount at `/var/lib/postgresql`, with `PGDATA=/var/lib/postgresql/18/docker`. A live filesystem copy can be inconsistent; use a stopped or application-consistent snapshot as an additional backup and retain the matching PostgreSQL version. `docker compose down` preserves data; `down -v` removes pgAdmin's named volume but not the database bind mount. Before any deliberate data deletion, resolve the configured path and confirm the cluster under its versioned PGDATA directory.

## Monitoring and credential changes

```bash
MORSEWELL_EXPECT_ENV=production scripts/status.sh --skip-disk
docker compose logs --tail=100 backend
docker compose logs db
```

Status reports environment validation, containers, endpoints, database readiness, revision, images, backups, and disk usage. It warns when the newest backup is at least seven days old. Schedule backups and status checks using the [cron example](scripts/README.md#scheduled-runs). Compose caps long-running container logs at three 10 MB files. Services use `restart: unless-stopped`; Docker must start at boot, and deliberately stopped services stay stopped.

Rotate the database role password with psql's `\password` prompt, update `.env`, recreate affected services, and update any saved pgAdmin password. Changing `.env` alone does not alter an initialized PostgreSQL role. Changing `JWT_SECRET` invalidates existing access JWTs after backend recreation; opaque refresh tokens remain valid until revoked or expired. Refresh-token invalidation requires separate database handling. Update Resend credentials and recreate the backend; change an existing pgAdmin password through pgAdmin rather than its initialization variables.

## PostgreSQL resource tuning

New installations select `POSTGRES_TUNE_MODE=pgtune` and need only a database RAM budget; the default profile is web. Existing `.env` files without a mode keep the `legacy` calculator. `off` selects the image defaults. Optional lines in [example.env](example.env) use `#`; remove it to override detected CPUs, connection demand, workload, storage assumptions, or shared-memory capacity.

[db/README.md](db/README.md) owns defaults, detection, calculations, compatibility adjustments, and troubleshooting. Preview with `make tune`, then apply changes with `make deploy` or `make update`; these scripts pass calculated shared-memory capacity to Compose. Direct `docker compose` commands do not perform that calculation. Inspect `docker compose logs db` before accepting a deployment; do not edit cluster files to tune it.
