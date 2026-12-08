package databases

import (
	"fmt"
	"os"
	"strings"

	"morsewell/internal/configs"
)

// connectionString is the libpq keyword-string form shared by the server, the
// migration commands and the verification commands.
func connectionString(host, port, name, user, password string) string {
	return fmt.Sprintf(
		"host=%s user=%s password=%s dbname=%s port=%s sslmode=disable TimeZone=UTC",
		host, user, password, name, port,
	)
}

// dsnFor builds the runtime connection string from loaded application config.
func dsnFor(user, password string) string {
	return connectionString(configs.App.DBHost, configs.App.DBPort, configs.App.DBName, user, password)
}

// DSNFromConfig builds the runtime connection string from the loaded
// application configuration.
func DSNFromConfig() string {
	return dsnFor(configs.App.DBUser, configs.App.DBPassword)
}

// DSNForRuntime returns the runtime connection string used by the server and
// by the runtime schema verification.
func DSNForRuntime() string {
	return DSNFromConfig()
}

// dsnFromEnv builds the same keyword string as dsnFor but from DB_* env.
func dsnFromEnv(user, password string) (string, error) {
	host := os.Getenv("DB_HOST")
	port := os.Getenv("DB_PORT")
	name := os.Getenv("DB_NAME")
	missing := make([]string, 0, 3)
	for _, required := range []struct {
		name  string
		value string
	}{{"DB_HOST", host}, {"DB_PORT", port}, {"DB_NAME", name}} {
		if strings.TrimSpace(required.value) == "" {
			missing = append(missing, required.name)
		}
	}
	if len(missing) > 0 {
		return "", fmt.Errorf("missing required database environment: %s", strings.Join(missing, ", "))
	}
	return connectionString(host, port, name, user, password), nil
}

// MigrationConnection is the resolved migration connection and the role it
// authenticates as.
type MigrationConnection struct {
	DSN  string
	Role string
	// Fallback is true when DB_MIGRATION_USER/DB_MIGRATION_PASSWORD were not
	// both configured and the application credentials were used instead.
	Fallback bool
}

// DSNForMigration builds the migration connection from DB_* and
// DB_MIGRATION_* environment only; the full application configuration is not
// required for migration tooling.
func DSNForMigration() (MigrationConnection, error) {
	user, password, fallback, err := migrationCredentials()
	if err != nil {
		return MigrationConnection{}, err
	}
	dsn, err := dsnFromEnv(user, password)
	if err != nil {
		return MigrationConnection{}, err
	}
	return MigrationConnection{DSN: dsn, Role: user, Fallback: fallback}, nil
}

// DSNForRuntimeFromEnv builds the runtime connection from DB_* environment
// only, for CLI verification outside a fully configured server process.
func DSNForRuntimeFromEnv() (string, error) {
	user, password, err := runtimeEnvCredentials()
	if err != nil {
		return "", err
	}
	return dsnFromEnv(user, password)
}
