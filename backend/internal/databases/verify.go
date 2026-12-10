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
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		return fmt.Errorf("open database: %w", err)
	}
	defer func() { _ = db.Close() }()
	db.SetMaxOpenConns(1)
	if err := db.PingContext(ctx); err != nil {
		return fmt.Errorf("connect to database: %w", err)
	}
	status, err := inspectSchema(ctx, db, migrations)
	if err != nil {
		if strings.Contains(err.Error(), "permission denied") {
			return fmt.Errorf("runtime role cannot read schema_migrations; run scripts/migrate.sh up to grant least privilege: %w", err)
		}
		return err
	}
	if len(status.Problems) > 0 {
		return errors.New(strings.Join(status.Problems, "; "))
	}
	allowAdmin, err := allowAdminRuntime(opts.AllowAdminRuntime)
	if err != nil {
		return err
	}
	return checkRuntimePrivileges(ctx, db, allowAdmin)
}
