package databases

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
)

// VerifyOptions configures VerifySchema.
type VerifyOptions struct {
	// AllowAdminRuntime overrides DB_ALLOW_ADMIN_RUNTIME for this call; nil
	// means read the environment.
	AllowAdminRuntime *bool
}

// VerifySchema runs the same compatibility checks the server performs before
// serving: migration history exists, versions and checksums match the binary,
// the baseline schema invariants are present, and the runtime role is least
// privilege. Errors are actionable one-line messages.
func VerifySchema(ctx context.Context, dsn string, opts VerifyOptions) error {
	migrations, err := loadMigrations()
	if err != nil {
		return err
	}
	required := requiredVersion(migrations)
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		return fmt.Errorf("open database: %w", err)
	}
	defer func() { _ = db.Close() }()
	db.SetMaxOpenConns(1)
	if err := db.PingContext(ctx); err != nil {
		return fmt.Errorf("connect to database: %w", err)
	}

	var historyExists bool
	if err := db.QueryRowContext(ctx, "SELECT to_regclass($1) IS NOT NULL", "public."+schemaMigrationsTable).Scan(&historyExists); err != nil {
		return fmt.Errorf("check migration history table: %w", err)
	}
	if !historyExists {
		return errors.New("schema_migrations table is missing; run scripts/migrate.sh adopt for an existing installation or scripts/migrate.sh up for a new one")
	}

	rows, err := db.QueryContext(ctx, "SELECT version, name, checksum FROM schema_migrations ORDER BY version")
	if err != nil {
		if strings.Contains(err.Error(), "permission denied") {
			return fmt.Errorf("runtime role cannot read schema_migrations; run scripts/migrate.sh up to grant least privilege: %w", err)
		}
		return fmt.Errorf("read applied migrations: %w", err)
	}
	applied := make([]appliedMigration, 0)
	for rows.Next() {
		var row appliedMigration
		if err := rows.Scan(&row.Version, &row.Name, &row.Checksum); err != nil {
			_ = rows.Close()
			return fmt.Errorf("scan applied migration: %w", err)
		}
		applied = append(applied, row)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return fmt.Errorf("read applied migrations: %w", err)
	}
	_ = rows.Close()
	if problems := historyProblems(applied, migrations); len(problems) > 0 {
		return errors.New(strings.Join(problems, "; "))
	}
	if len(applied) == 0 || applied[len(applied)-1].Version != required {
		// historyProblems already covers this; keep the check defensive because
		// the privileges step must not run against an unverified schema.
		return fmt.Errorf("database schema version is not the required version %d", required)
	}

	expected, err := parseBaselineSQL(migrations[0].SQL)
	if err != nil {
		return fmt.Errorf("parse baseline migration: %w", err)
	}
	if err := checkSchemaInvariants(ctx, db, expected); err != nil {
		return err
	}

	allowAdmin, err := allowAdminRuntime(opts.AllowAdminRuntime)
	if err != nil {
		return err
	}
	return checkRuntimePrivileges(ctx, db, allowAdmin)
}
