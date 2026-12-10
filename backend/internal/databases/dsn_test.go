package databases

import (
	"strings"
	"testing"
)

func TestDSNForMigrationFromEnvironment(t *testing.T) {
	t.Setenv("DB_HOST", "db.internal")
	t.Setenv("DB_PORT", "5432")
	t.Setenv("DB_NAME", "morsewell")
	t.Setenv("DB_USER", "app_runtime")
	t.Setenv("DB_PASSWORD", "app-secret")
	t.Setenv("DB_MIGRATION_USER", "migrator")
	t.Setenv("DB_MIGRATION_PASSWORD", "migration-secret")

	connection, err := DSNForMigration()
	if err != nil {
		t.Fatal(err)
	}
	if connection.Role != "migrator" || connection.Fallback {
		t.Fatalf("migration connection = %+v, want role migrator without fallback", connection)
	}
	for _, want := range []string{"host=db.internal", "port=5432", "dbname=morsewell", "user=migrator", "password=migration-secret"} {
		if !strings.Contains(connection.DSN, want) {
			t.Fatalf("migration DSN %q missing %q", connection.DSN, want)
		}
	}

	runtimeDSN, err := DSNForRuntimeFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(runtimeDSN, "user=app_runtime") || !strings.Contains(runtimeDSN, "password=app-secret") {
		t.Fatalf("runtime DSN %q did not use the application role", runtimeDSN)
	}

	// The fallback uses the application credentials when no migration pair is set.
	t.Setenv("DB_MIGRATION_USER", "")
	t.Setenv("DB_MIGRATION_PASSWORD", "")
	connection, err = DSNForMigration()
	if err != nil {
		t.Fatal(err)
	}
	if connection.Role != "app_runtime" || !connection.Fallback {
		t.Fatalf("fallback connection = %+v, want role app_runtime with fallback", connection)
	}
}

func TestDSNFromEnvironmentRequiresConnectionSettings(t *testing.T) {
	t.Setenv("DB_HOST", "")
	t.Setenv("DB_NAME", "morsewell")
	t.Setenv("DB_PORT", "5432")
	t.Setenv("DB_USER", "app")
	t.Setenv("DB_PASSWORD", "secret")
	if _, err := DSNForRuntimeFromEnv(); err == nil || !strings.Contains(err.Error(), "DB_HOST") {
		t.Fatalf("runtime DSN error = %v, want missing DB_HOST", err)
	}
	t.Setenv("DB_MIGRATION_USER", "migrator")
	t.Setenv("DB_MIGRATION_PASSWORD", "migration-secret")
	if _, err := DSNForMigration(); err == nil || !strings.Contains(err.Error(), "DB_HOST") {
		t.Fatalf("migration DSN error = %v, want missing DB_HOST", err)
	}
}
