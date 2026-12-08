package databases

import (
	"context"
	"errors"
	"fmt"
	"io"
	"time"
)

// AdoptOptions configures Adopt.
type AdoptOptions struct {
	// Confirmed must be true; the CLI sets it from --yes after an operator
	// explicitly confirms the database predates migration history.
	Confirmed bool
	// Migrations overrides the embedded migrations (tests only).
	Migrations []Migration
	// LockTimeout and StatementTimeout override the environment timeouts.
	LockTimeout      time.Duration
	StatementTimeout time.Duration
	// RuntimeRole receives least-privilege grants after a successful adopt.
	RuntimeRole string
	// Output receives applied-version lines; nil means os.Stdout.
	Output io.Writer
}

// Adopt registers an existing database that predates migration history but
// already has the current baseline schema. It verifies the baseline invariants
// before writing anything, stamps version 1, then applies remaining pending
// migrations. It refuses unknown databases, databases with history rows and
// calls without explicit confirmation.
func Adopt(ctx context.Context, dsn string, opts AdoptOptions) error {
	if !opts.Confirmed {
		return errors.New("refusing to adopt without explicit confirmation: rerun with --yes")
	}
	lockTimeout, statementTimeout, err := (ApplyOptions{
		LockTimeout:      opts.LockTimeout,
		StatementTimeout: opts.StatementTimeout,
	}).timeouts()
	if err != nil {
		return err
	}
	migrations := opts.Migrations
	if migrations == nil {
		if migrations, err = loadMigrations(); err != nil {
			return err
		}
	}
	runner, err := newMigrationRunner(ctx, dsn, migrations, lockTimeout, statementTimeout, opts.Output)
	if err != nil {
		return err
	}
	defer runner.close()
	if err := runner.acquireLock(ctx); err != nil {
		return err
	}
	exists, err := runner.historyExists(ctx)
	if err != nil {
		return err
	}
	if exists {
		applied, err := runner.readApplied(ctx)
		if err != nil {
			return err
		}
		if len(applied) > 0 {
			return fmt.Errorf("refusing to adopt: schema_migrations already has %d row(s) (database schema version %d)", len(applied), applied[len(applied)-1].Version)
		}
	}
	baseline := migrations[0]
	expected, err := parseBaselineSQL(baseline.SQL)
	if err != nil {
		return fmt.Errorf("parse baseline migration: %w", err)
	}
	if err := checkSchemaInvariants(ctx, runner.conn, expected); err != nil {
		return fmt.Errorf("refusing to adopt: database schema does not match the %04d_%s baseline: %w", baseline.Version, baseline.Name, err)
	}
	if err := runner.stampBaseline(ctx, baseline); err != nil {
		return err
	}
	if _, err := fmt.Fprintf(runner.output, "adopted_version=%d name=%s\n", baseline.Version, baseline.Name); err != nil {
		return fmt.Errorf("write adopt output: %w", err)
	}
	if _, err := runner.applyPending(ctx); err != nil {
		return err
	}
	if err := grantRuntimePrivileges(ctx, runner.conn, opts.RuntimeRole); err != nil {
		return err
	}
	return nil
}

// stampBaseline creates history if needed and records the baseline version in
// one transaction.
func (r *migrationRunner) stampBaseline(ctx context.Context, baseline Migration) error {
	tx, err := r.conn.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin adopt transaction: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, fmt.Sprintf("SET LOCAL statement_timeout = %d", r.stmtMillis)); err != nil {
		return fmt.Errorf("set adopt statement_timeout: %w", err)
	}
	if _, err := tx.ExecContext(ctx, createHistoryTableSQL); err != nil {
		return fmt.Errorf("create migration history table: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO schema_migrations (version, name, checksum, applied_by, execution_ms)
		VALUES ($1, $2, $3, $4, $5)`,
		baseline.Version, baseline.Name, baseline.Checksum, r.appliedBy, 0); err != nil {
		return fmt.Errorf("record adopted baseline %04d_%s: %w", baseline.Version, baseline.Name, err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit adopt baseline: %w", err)
	}
	return nil
}
