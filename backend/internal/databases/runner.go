package databases

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
)

// The migration runner uses database/sql with the pgx stdlib driver. Every
// migration runs in its own transaction, so PostgreSQL's transactional DDL
// makes an interrupted migration retryable with no partial schema and no
// history row. Migrations must therefore not contain statements that cannot
// run inside a transaction (for example CREATE INDEX CONCURRENTLY).
const (
	schemaMigrationsTable = "schema_migrations"

	// migrationAdvisoryLockID is the session advisory lock that serialises
	// migration runners. It is a fixed application constant ("MORSEWEL").
	migrationAdvisoryLockID int64 = 0x4D4F52534557454C
)

const createHistoryTableSQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
    version bigint PRIMARY KEY,
    name text NOT NULL,
    checksum text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now(),
    applied_by text NOT NULL,
    execution_ms integer NOT NULL
)`

var errAnotherMigrationRunning = errors.New("another migration is running; could not acquire the migration advisory lock within the lock timeout")

// appliedMigration is one row of applied migration history.
type appliedMigration struct {
	Version  int64
	Name     string
	Checksum string
}

// Status is the read-only migration status of a database, as reported by
// `migrate status`. Zero DatabaseVersion means no migrations have been applied.
type Status struct {
	DatabaseVersion int64
	RequiredVersion int64
	Pending         []int64
	Problems        []string
}

// Lines returns the machine-readable status lines in the required order.
func (s Status) Lines() [3]string {
	databaseVersion := "none"
	if s.DatabaseVersion > 0 {
		databaseVersion = fmt.Sprintf("%d", s.DatabaseVersion)
	}
	pending := "none"
	if len(s.Pending) > 0 {
		parts := make([]string, 0, len(s.Pending))
		for _, version := range s.Pending {
			parts = append(parts, fmt.Sprintf("%d", version))
		}
		pending = strings.Join(parts, ",")
	}
	return [3]string{
		"database_version=" + databaseVersion,
		"required_version=" + fmt.Sprintf("%d", s.RequiredVersion),
		"pending=" + pending,
	}
}

// Err reports why the database is not ready to serve, or nil when it is.
func (s Status) Err() error {
	if len(s.Problems) == 0 {
		return nil
	}
	return errors.New(strings.Join(s.Problems, "; "))
}

type migrationRunner struct {
	db          *sql.DB
	conn        *sql.Conn
	migrations  []Migration
	lockTimeout time.Duration
	stmtTimeout time.Duration
	lockMillis  int64
	stmtMillis  int64
	appliedBy   string
	output      io.Writer
	locked      bool
}

func newMigrationRunner(ctx context.Context, dsn string, migrations []Migration, lockTimeout, statementTimeout time.Duration, output io.Writer) (*migrationRunner, error) {
	if output == nil {
		output = os.Stdout
	}
	validated, err := validateMigrations(migrations)
	if err != nil {
		return nil, err
	}
	if lockTimeout <= 0 || statementTimeout <= 0 {
		return nil, fmt.Errorf("migration timeouts must be greater than zero")
	}
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	db.SetConnMaxLifetime(0)
	conn, err := db.Conn(ctx)
	if err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("connect to database: %w", err)
	}
	runner := &migrationRunner{
		db:          db,
		conn:        conn,
		migrations:  validated,
		lockTimeout: lockTimeout,
		stmtTimeout: statementTimeout,
		lockMillis:  durationMillis(lockTimeout),
		stmtMillis:  durationMillis(statementTimeout),
		output:      output,
	}
	if _, err := conn.ExecContext(ctx, fmt.Sprintf("SET lock_timeout = %d", runner.lockMillis)); err != nil {
		runner.close()
		return nil, fmt.Errorf("set lock_timeout: %w", err)
	}
	if _, err := conn.ExecContext(ctx, fmt.Sprintf("SET statement_timeout = %d", runner.stmtMillis)); err != nil {
		runner.close()
		return nil, fmt.Errorf("set statement_timeout: %w", err)
	}
	if err := conn.QueryRowContext(ctx, "SELECT current_user").Scan(&runner.appliedBy); err != nil {
		runner.close()
		return nil, fmt.Errorf("read migration role: %w", err)
	}
	return runner, nil
}

func durationMillis(duration time.Duration) int64 {
	millis := int64(duration / time.Millisecond)
	if millis < 1 {
		return 1
	}
	return millis
}

func (r *migrationRunner) close() {
	releaseCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if r.locked {
		_, _ = r.conn.ExecContext(releaseCtx, "SELECT pg_advisory_unlock($1)", migrationAdvisoryLockID)
	}
	if r.conn != nil {
		_ = r.conn.Close()
	}
	if r.db != nil {
		_ = r.db.Close()
	}
}

// acquireLock takes the session advisory lock with a bounded retry loop so a
// second migration run fails quickly with a clear message instead of blocking
// indefinitely.
func (r *migrationRunner) acquireLock(ctx context.Context) error {
	deadline := time.Now().Add(r.lockTimeout)
	for {
		var acquired bool
		if err := r.conn.QueryRowContext(ctx, "SELECT pg_try_advisory_lock($1)", migrationAdvisoryLockID).Scan(&acquired); err != nil {
			return fmt.Errorf("check migration advisory lock: %w", err)
		}
		if acquired {
			r.locked = true
			return nil
		}
		if time.Now().After(deadline) {
			return errAnotherMigrationRunning
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(50 * time.Millisecond):
		}
	}
}

func (r *migrationRunner) historyExists(ctx context.Context) (bool, error) {
	var exists bool
	if err := r.conn.QueryRowContext(ctx, "SELECT to_regclass($1) IS NOT NULL", "public."+schemaMigrationsTable).Scan(&exists); err != nil {
		return false, fmt.Errorf("check migration history table: %w", err)
	}
	return exists, nil
}

func (r *migrationRunner) ensureHistory(ctx context.Context) error {
	if _, err := r.conn.ExecContext(ctx, createHistoryTableSQL); err != nil {
		return fmt.Errorf("create migration history table: %w", err)
	}
	return nil
}

func (r *migrationRunner) readApplied(ctx context.Context) ([]appliedMigration, error) {
	rows, err := r.conn.QueryContext(ctx, `
		SELECT version, name, checksum
		FROM schema_migrations
		ORDER BY version`)
	if err != nil {
		return nil, fmt.Errorf("read applied migrations: %w", err)
	}
	defer func() { _ = rows.Close() }()
	applied := make([]appliedMigration, 0)
	for rows.Next() {
		var row appliedMigration
		if err := rows.Scan(&row.Version, &row.Name, &row.Checksum); err != nil {
			return nil, fmt.Errorf("scan applied migration: %w", err)
		}
		applied = append(applied, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read applied migrations: %w", err)
	}
	return applied, nil
}

// applyOne runs one migration and its history row in a single transaction.
func (r *migrationRunner) applyOne(ctx context.Context, migration Migration) error {
	tx, err := r.conn.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin migration %d (%s): %w", migration.Version, migration.Name, err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, fmt.Sprintf("SET LOCAL statement_timeout = %d", r.stmtMillis)); err != nil {
		return fmt.Errorf("set migration statement_timeout for version %d: %w", migration.Version, err)
	}
	start := time.Now()
	if _, err := tx.ExecContext(ctx, migration.SQL); err != nil {
		return fmt.Errorf("apply migration %04d_%s: %w", migration.Version, migration.Name, err)
	}
	executionMS := int(time.Since(start).Milliseconds())
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO schema_migrations (version, name, checksum, applied_by, execution_ms)
		VALUES ($1, $2, $3, $4, $5)`,
		migration.Version, migration.Name, migration.Checksum, r.appliedBy, executionMS); err != nil {
		return fmt.Errorf("record migration %04d_%s: %w", migration.Version, migration.Name, err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit migration %04d_%s: %w", migration.Version, migration.Name, err)
	}
	return nil
}

// applyPending applies every embedded migration that is not in history yet.
func (r *migrationRunner) applyPending(ctx context.Context) ([]Migration, error) {
	applied, err := r.readApplied(ctx)
	if err != nil {
		return nil, err
	}
	// A fresh database has no history rows yet; only validate the rows that
	// exist. Version compatibility is the job of verify/status, not of up.
	if problems := appliedRowProblems(applied, r.migrations); len(problems) > 0 {
		return nil, errors.New(strings.Join(problems, "; "))
	}
	appliedVersions := make(map[int64]bool, len(applied))
	for _, row := range applied {
		appliedVersions[row.Version] = true
	}
	appliedNow := make([]Migration, 0)
	for _, migration := range r.migrations {
		if appliedVersions[migration.Version] {
			continue
		}
		if err := r.applyOne(ctx, migration); err != nil {
			return appliedNow, err
		}
		appliedNow = append(appliedNow, migration)
		if _, err := fmt.Fprintf(r.output, "applied_version=%d name=%s\n", migration.Version, migration.Name); err != nil {
			return appliedNow, fmt.Errorf("write migration output: %w", err)
		}
	}
	return appliedNow, nil
}

// appliedRowProblems verifies the rows that are already recorded: every
// version must exist in this binary and its checksum must match the embedded
// file. It deliberately says nothing about pending versions so it is safe for
// a fresh (empty) history before the first `migrate up`.
func appliedRowProblems(applied []appliedMigration, migrations []Migration) []string {
	required := requiredVersion(migrations)
	embedded := make(map[int64]Migration, len(migrations))
	for _, migration := range migrations {
		embedded[migration.Version] = migration
	}
	problems := make([]string, 0)
	for _, row := range applied {
		migration, known := embedded[row.Version]
		if !known {
			if row.Version > required {
				problems = append(problems, fmt.Sprintf("database schema version %d is newer than this build supports (%d)", row.Version, required))
			} else {
				problems = append(problems, fmt.Sprintf("database has migration version %d which this build does not contain", row.Version))
			}
			continue
		}
		if row.Checksum != migration.Checksum {
			problems = append(problems, fmt.Sprintf("migration %d (%s) checksum mismatch: database was migrated with a different revision of the file", migration.Version, migration.Name))
		}
	}
	return problems
}

// historyProblems validates applied history against the binary's migrations.
// It returns actionable one-line problems in a deterministic order.
func historyProblems(applied []appliedMigration, migrations []Migration) []string {
	required := requiredVersion(migrations)
	appliedVersions := make(map[int64]bool, len(applied))
	problems := appliedRowProblems(applied, migrations)
	var maxApplied int64
	for _, row := range applied {
		appliedVersions[row.Version] = true
		if row.Version > maxApplied {
			maxApplied = row.Version
		}
	}
	if len(applied) == 0 {
		problems = append(problems, fmt.Sprintf("database schema version 0 is older than required %d; run scripts/migrate.sh up", required))
		return problems
	}
	if maxApplied < required {
		problems = append(problems, fmt.Sprintf("database schema version %d is older than required %d; run scripts/migrate.sh up", maxApplied, required))
	}
	// Intermediate gaps only matter when the database is not ahead of the
	// binary; a newer database is explained by the newer-version problem above.
	if maxApplied <= required {
		for _, migration := range migrations {
			if migration.Version <= maxApplied && !appliedVersions[migration.Version] {
				problems = append(problems, fmt.Sprintf("migration %d (%s) is missing from schema_migrations; run scripts/migrate.sh up", migration.Version, migration.Name))
			}
		}
	}
	return problems
}

// ApplyOptions configures ApplyMigrations.
type ApplyOptions struct {
	// Migrations overrides the embedded migrations. It exists for tests of the
	// runner (including injected failures) and defaults to the embedded set.
	Migrations []Migration
	// LockTimeout and StatementTimeout override MIGRATION_LOCK_TIMEOUT and
	// MIGRATION_STATEMENT_TIMEOUT; zero means read the environment.
	LockTimeout      time.Duration
	StatementTimeout time.Duration
	// RuntimeRole, when non-empty, receives least-privilege grants after a
	// successful run. Callers pass the application role when it differs from
	// the migration role.
	RuntimeRole string
	// Output receives applied-version lines; nil means os.Stdout.
	Output io.Writer
}

func (o ApplyOptions) timeouts() (lock, statement time.Duration, err error) {
	lock, statement = o.LockTimeout, o.StatementTimeout
	if lock <= 0 {
		if lock, err = migrationLockTimeout(); err != nil {
			return 0, 0, err
		}
	}
	if statement <= 0 {
		if statement, err = migrationStatementTimeout(); err != nil {
			return 0, 0, err
		}
	}
	return lock, statement, nil
}

// ApplyMigrations applies all pending embedded migrations transactionally. It
// is a no-op (and still succeeds) when the database is already up to date.
func ApplyMigrations(ctx context.Context, dsn string, opts ApplyOptions) error {
	lockTimeout, statementTimeout, err := opts.timeouts()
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
	if err := runner.ensureHistory(ctx); err != nil {
		return err
	}
	if _, err := runner.applyPending(ctx); err != nil {
		return err
	}
	if err := grantRuntimePrivileges(ctx, runner.conn, opts.RuntimeRole); err != nil {
		return err
	}
	return nil
}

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

// SchemaStatus reads the migration status without creating or modifying
// anything. Validation problems (version, checksum, invariants) are returned in
// Status.Problems rather than as an error, so the CLI can always print the
// machine-readable lines; an error means the database could not be inspected.
func SchemaStatus(ctx context.Context, dsn string) (Status, error) {
	migrations, err := loadMigrations()
	if err != nil {
		return Status{}, err
	}
	required := requiredVersion(migrations)
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		return Status{}, fmt.Errorf("open database: %w", err)
	}
	defer func() { _ = db.Close() }()
	db.SetMaxOpenConns(1)
	if err := db.PingContext(ctx); err != nil {
		return Status{}, fmt.Errorf("connect to database: %w", err)
	}
	var exists bool
	if err := db.QueryRowContext(ctx, "SELECT to_regclass($1) IS NOT NULL", "public."+schemaMigrationsTable).Scan(&exists); err != nil {
		return Status{}, fmt.Errorf("check migration history table: %w", err)
	}
	status := Status{RequiredVersion: required}
	if !exists {
		status.Pending = allVersions(migrations)
		status.Problems = append(status.Problems, "schema_migrations table is missing; run scripts/migrate.sh adopt for an existing database or scripts/migrate.sh up for a new one")
		return status, nil
	}
	rows, err := db.QueryContext(ctx, "SELECT version, name, checksum FROM schema_migrations ORDER BY version")
	if err != nil {
		return Status{}, fmt.Errorf("read applied migrations: %w", err)
	}
	applied := make([]appliedMigration, 0)
	for rows.Next() {
		var row appliedMigration
		if err := rows.Scan(&row.Version, &row.Name, &row.Checksum); err != nil {
			_ = rows.Close()
			return Status{}, fmt.Errorf("scan applied migration: %w", err)
		}
		applied = append(applied, row)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return Status{}, fmt.Errorf("read applied migrations: %w", err)
	}
	_ = rows.Close()
	status.DatabaseVersion = 0
	if len(applied) > 0 {
		status.DatabaseVersion = applied[len(applied)-1].Version
	}
	appliedVersions := make(map[int64]bool, len(applied))
	for _, row := range applied {
		appliedVersions[row.Version] = true
	}
	for _, migration := range migrations {
		if !appliedVersions[migration.Version] {
			status.Pending = append(status.Pending, migration.Version)
		}
	}
	status.Problems = append(status.Problems, historyProblems(applied, migrations)...)
	if len(status.Problems) > 0 {
		return status, nil
	}
	expected, err := parseBaselineSQL(migrations[0].SQL)
	if err != nil {
		return Status{}, fmt.Errorf("parse baseline migration: %w", err)
	}
	if err := checkSchemaInvariants(ctx, db, expected); err != nil {
		status.Problems = append(status.Problems, err.Error())
	}
	return status, nil
}

func allVersions(migrations []Migration) []int64 {
	versions := make([]int64, 0, len(migrations))
	for _, migration := range migrations {
		versions = append(versions, migration.Version)
	}
	return versions
}
