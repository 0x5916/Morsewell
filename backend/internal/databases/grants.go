package databases

import (
	"context"
	"database/sql"
	"fmt"
	"log/slog"
	"regexp"
)

var roleNamePattern = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

// grantRuntimePrivileges gives the runtime role the least privilege it needs to
// serve requests from a schema owned and migrated by the migration role. Every
// statement is idempotent. The migration history stays read-only for the
// runtime: it may read the current version but never rewrite it.
func grantRuntimePrivileges(ctx context.Context, conn *sql.Conn, runtimeRole string) error {
	if runtimeRole == "" {
		slog.Info("No runtime role configured; skipping least-privilege grants")
		return nil
	}
	if !roleNamePattern.MatchString(runtimeRole) {
		return fmt.Errorf("invalid runtime role name %q: must match %s", runtimeRole, roleNamePattern.String())
	}
	quoted := `"` + runtimeRole + `"`
	statements := []string{
		"GRANT USAGE ON SCHEMA public TO " + quoted,
		"GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO " + quoted,
		"GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO " + quoted,
		"ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO " + quoted,
		"ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO " + quoted,
		"GRANT SELECT ON " + schemaMigrationsTable + " TO " + quoted,
		"REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON " + schemaMigrationsTable + " FROM " + quoted,
	}
	for _, statement := range statements {
		if _, err := conn.ExecContext(ctx, statement); err != nil {
			return fmt.Errorf("grant least privilege to runtime role %q: %w", runtimeRole, err)
		}
	}
	slog.Info("Granted least privilege to runtime role", "role", runtimeRole)
	return nil
}

// checkRuntimePrivileges refuses an over-privileged runtime role and verifies
// that a least-privilege role can read the tables the application serves.
func checkRuntimePrivileges(ctx context.Context, db *sql.DB, allowAdmin bool) error {
	var (
		role        string
		superuser   bool
		createOnPub bool
	)
	if err := db.QueryRowContext(ctx, `
		SELECT current_user,
		       COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), false),
		       has_schema_privilege(current_user, 'public', 'CREATE')`).Scan(&role, &superuser, &createOnPub); err != nil {
		return fmt.Errorf("read runtime role privileges: %w", err)
	}
	if superuser || createOnPub {
		if allowAdmin {
			slog.Warn("Runtime role is privileged; skipping privilege verification because DB_ALLOW_ADMIN_RUNTIME is enabled (development only)", "role", role)
			return nil
		}
		if superuser {
			return fmt.Errorf("runtime role %q is a superuser; use a least-privilege runtime role or set DB_ALLOW_ADMIN_RUNTIME=1 for local development only", role)
		}
		return fmt.Errorf("runtime role %q can CREATE in schema public; use a least-privilege runtime role or set DB_ALLOW_ADMIN_RUNTIME=1 for local development only", role)
	}
	for _, table := range baselineTableNames() {
		var canSelect bool
		if err := db.QueryRowContext(ctx, "SELECT has_table_privilege(current_user, $1, 'SELECT')", "public."+table).Scan(&canSelect); err != nil {
			return fmt.Errorf("check runtime SELECT privilege on table %q: %w", table, err)
		}
		if !canSelect {
			return fmt.Errorf("runtime role %q cannot SELECT from table %q; grant least privilege by running scripts/migrate.sh up", role, "public."+table)
		}
	}
	return nil
}

// baselineTableNames returns the expected application tables parsed from the
// embedded baseline. Parsing failure is reported by the invariant step before
// this check runs, so an empty list here is safe.
func baselineTableNames() []string {
	migrations, err := loadMigrations()
	if err != nil || len(migrations) == 0 {
		return nil
	}
	expected, err := parseBaselineSQL(migrations[0].SQL)
	if err != nil {
		return nil
	}
	return expected.Tables
}
