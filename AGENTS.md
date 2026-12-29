# Morsewell agent rules

Morsewell is a sound-first Morse trainer; never show visual Morse dots or dashes outside the Morse Table. See [README.md](README.md) for document ownership and read [frontend/AGENTS.md](frontend/AGENTS.md) before frontend work.

## Boundaries

- Keep SvelteKit 3 with Svelte 5, the static adapter, and the Go backend. Do not migrate frameworks or runtimes.
- Only `main` and `dev` are permanent. Never commit directly to `main`.
- Use temporary branches for isolated work, integrate completed work into `dev`, and remove temporary branches and worktrees only after integration.
- Never force-push, reset across uncommitted work, or clean untracked files without confirmation.
- Never edit already-applied SQL migrations (`backend/internal/databases/migrations/`). Confirm before changing authentication semantics, public API contracts, or deployment configuration unless explicitly requested in the current task.
- Do not add new third-party dependencies without approval.
- Always confirm before irreversible or external actions: pushing remotes, merging to `main`, tagging releases, publishing GHCR images, or touching `test.morsewell.com` or `morsewell.com`.
- Never declare completion without capturing command exit codes, test counts, and `git status --short`. Report blocked or failing checks accurately.

## Commands

- In `frontend/` with [Node 26 on PATH](frontend/README.md#development), run `npm run verify`, `npm run lint`, and `npm run build` (focused Vitest: `npm run test -- <test-path>`). See [frontend/AGENTS.md](frontend/AGENTS.md#verification) for Playwright and audio checks.
- In `backend/` with the [declared Go version](backend/go.mod), run `test -z "$(gofmt -l .)" && go vet ./... && go test -count=1 ./...`. For database, migration, auth, or sync changes, also run `backend/scripts/test-postgres.sh --verbose` (add `--race` for concurrency-sensitive paths).
- For [operations](scripts/README.md), `make check` validates `.env` and `make status` reports health, schema, and release state. When editing `scripts/`, run `for s in scripts/*.sh scripts/lib/*.sh; do bash -n "$s"; done && python3 scripts/tests/test-scripts.py && bash scripts/tests/test-publish-images.sh`.
- Never run deploy, update, rollback, restore, recovery, or database-changing commands as documentation checks.

## Generated evidence

- Keep ad hoc screenshots, comparisons, audits, capture scripts, and acceptance evidence in git-ignored `output/`; existing automated tools retain their configured git-ignored directories.
- Do not commit generated evidence unless explicitly requested. Keep source code, regression tests, permanent technical documentation, and reproducible testing infrastructure tracked in Git.
