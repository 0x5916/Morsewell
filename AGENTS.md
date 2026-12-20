# Morsewell agent rules

Morsewell is a sound-first Morse trainer. See [README.md](README.md) for document ownership. Read [frontend/AGENTS.md](frontend/AGENTS.md) before frontend work.

## Engineering principles

- Choose the simplest correct implementation.
- Reuse existing configuration, translations, and components.
- Add abstractions, defensive logic, or dependencies only when a concrete requirement calls for them.

## Boundaries

- Keep SvelteKit 3 with Svelte 5, the static adapter, and the Go backend. Do not migrate frameworks or runtimes.
- Keep each session to one focused, reviewable change with explicit acceptance criteria and targeted checks.
- Never force-push, reset across uncommitted work, or clean untracked files without confirmation.
- Only `main` and `dev` are permanent. Never commit directly to `main`.
- Use temporary agent branches (`deepseek/` prefix for DeepSeek Harness). Integrate completed work into `dev`. Remove temporary branches and worktrees only after integration.
- Backend database schemas, endpoints, authentication semantics, and deployment configuration require an approved API specification and explicit authorization before alteration.
- Do not add external dependencies without approval.
- Never declare completion without capturing command exit codes, test counts, and `git status --short`. Report blocked or failing checks accurately.

## Commands

- In `frontend/` with [Node 26 on PATH](frontend/README.md#development), run `npm run verify`, `npm run lint` and `npm run build`. For focused tests use `npm run test -- <test-path>`.
- In `backend/` with the [declared Go version](backend/go.mod), run `go test ./...` and `go vet ./...`.
- For [operations](scripts/README.md), `make check` validates `.env` and `make status` reports health, schema and release state.

Do not run deploy, update, rollback, restore, recovery or database-changing commands as documentation checks.

## Documentation maintenance

Use the owning guide and link to source types, validators and scripts. Separate current behavior, acceptance criteria and future work. Update links when consolidating files. Do not edit generated Paraglide output, dependency docs or bundled skills as project documentation.

## Generated evidence

Keep ad hoc screenshots, comparisons, audits, capture scripts and acceptance evidence in the git-ignored `output/` directory. Existing automated tools retain their configured Git-ignored output directories.

Do not commit generated evidence unless explicitly requested. Keep source code, regression tests, permanent technical documentation and reproducible testing infrastructure tracked in Git.
