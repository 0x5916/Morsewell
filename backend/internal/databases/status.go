package databases

import (
	"context"
	"database/sql"
	"fmt"
)

// SchemaStatus reads the migration status without creating or modifying
// anything. Validation problems (version, checksum, invariants) are returned in
// Status.Problems rather than as an error, so the CLI can always print the
// machine-readable lines; an error means the database could not be inspected.
func SchemaStatus(ctx context.Context, dsn string) (Status, error) {
	migrations, err := loadMigrations()
	if err != nil {
		return Status{}, err
	}
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		return Status{}, fmt.Errorf("open database: %w", err)
	}
	defer func() { _ = db.Close() }()
	db.SetMaxOpenConns(1)
	if err := db.PingContext(ctx); err != nil {
		return Status{}, fmt.Errorf("connect to database: %w", err)
	}
	return inspectSchema(ctx, db, migrations)
}

// inspectSchema reads and validates the migration history and baseline
// invariants on an open connection. It never writes. `migrate status` reports
// its result as Status.Problems, while the startup/verify path turns the same
// problems into errors, so the diagnostics cannot drift between the two.
func inspectSchema(ctx context.Context, db *sql.DB, migrations []Migration) (Status, error) {
	required := requiredVersion(migrations)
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
