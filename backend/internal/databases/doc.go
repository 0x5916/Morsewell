// Package databases owns the PostgreSQL connection, the embedded versioned
// schema migrations and the runtime schema compatibility verification.
//
// The application never mutates its schema at startup: migrations are applied
// explicitly by the `migrate` CLI subcommands in cmd/api-server. The package is
// split by concern so a change stays local:
//
//	migrations.go  embedded migration files, parsing, checksums and versions
//	runner.go      transactional migration runner and advisory lock
//	history.go     migration history model, status lines and history validation
//	adopt.go       one-time adoption of a database created by the old AutoMigrate path
//	status.go      read-only schema status for `migrate status`
//	schema.go      baseline SQL parser and catalog invariant checks
//	grants.go      least-privilege runtime grants and effective-privilege checks
//	verify.go      startup/`verify` compatibility pipeline
//	db.go          application connection and pool setup
//	dsn.go, env.go connection strings and runner environment
//
// Migrations are immutable and transaction-safe; PostgreSQL's transactional DDL
// makes an interrupted run leave no partial schema and no history row.
package databases
