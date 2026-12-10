package databases

import (
	"fmt"
	"os"
	"strings"
	"time"
)

// Runner-related environment. These are operator concerns for the migration
// and verification commands, not application runtime configuration, so they
// are read here instead of in internal/configs.

const (
	defaultMigrationLockTimeout      = 10 * time.Second
	defaultMigrationStatementTimeout = 120 * time.Second
)

func migrationTimeouts(lockOverride, statementOverride time.Duration) (lock, statement time.Duration, err error) {
	if lock, err = durationEnv("MIGRATION_LOCK_TIMEOUT", defaultMigrationLockTimeout); err != nil {
		return 0, 0, err
	}
	if statement, err = durationEnv("MIGRATION_STATEMENT_TIMEOUT", defaultMigrationStatementTimeout); err != nil {
		return 0, 0, err
	}
	if lockOverride > 0 {
		lock = lockOverride
	}
	if statementOverride > 0 {
		statement = statementOverride
	}
	return lock, statement, nil
}

func durationEnv(name string, fallback time.Duration) (time.Duration, error) {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return fallback, nil
	}
	value, err := time.ParseDuration(raw)
	if err != nil {
		return 0, fmt.Errorf("invalid %s %q: %w", name, raw, err)
	}
	if value <= 0 {
		return 0, fmt.Errorf("invalid %s %q: must be greater than zero", name, raw)
	}
	return value, nil
}

// allowAdminRuntime reports whether the development escape hatch that permits
// an admin runtime role is enabled. A nil override means "read the environment".
func allowAdminRuntime(override *bool) (bool, error) {
	if override != nil {
		return *override, nil
	}
	raw := strings.TrimSpace(os.Getenv("DB_ALLOW_ADMIN_RUNTIME"))
	switch raw {
	case "":
		return false, nil
	case "1", "true":
		return true, nil
	case "0", "false":
		return false, nil
	default:
		return false, fmt.Errorf("invalid DB_ALLOW_ADMIN_RUNTIME %q: use 1/true or 0/false", raw)
	}
}

// migrationCredentials resolves the role used to apply migrations. Prefer an
// explicit pair so production can run migrations as the schema owner; fall
// back to the application credentials for development and existing installs.
func migrationCredentials() (user, password string, fallback bool, err error) {
	runtimeUser := strings.TrimSpace(os.Getenv("DB_USER"))
	migrationUser := strings.TrimSpace(os.Getenv("DB_MIGRATION_USER"))
	migrationPassword := os.Getenv("DB_MIGRATION_PASSWORD")
	if migrationUser != "" && migrationPassword != "" {
		if runtimeUser != "" && migrationUser == runtimeUser {
			return "", "", false, fmt.Errorf("DB_MIGRATION_USER must differ from the application runtime role DB_USER")
		}
		return migrationUser, migrationPassword, false, nil
	}
	if runtimeUser == "" || os.Getenv("DB_PASSWORD") == "" {
		return "", "", false, fmt.Errorf("no migration credentials: set DB_MIGRATION_USER and DB_MIGRATION_PASSWORD, or DB_USER and DB_PASSWORD")
	}
	return runtimeUser, os.Getenv("DB_PASSWORD"), true, nil
}

// runtimeEnvCredentials reads the runtime connection settings from the
// environment without loading the full application configuration, so the
// migration and verification commands work in tooling contexts.
func runtimeEnvCredentials() (user, password string, err error) {
	user = strings.TrimSpace(os.Getenv("DB_USER"))
	password = os.Getenv("DB_PASSWORD")
	if user == "" || password == "" {
		return "", "", fmt.Errorf("DB_USER and DB_PASSWORD are required to build the runtime database connection")
	}
	return user, password, nil
}
