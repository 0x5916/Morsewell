package main

import (
	"strings"
	"testing"
)

func TestParseDSNFlags(t *testing.T) {
	for _, tc := range []struct {
		name    string
		args    []string
		wantDSN string
		wantSet bool
		wantErr bool
	}{
		{"no flags", nil, "", false, false},
		{"separate value", []string{"--dsn", "host=db dbname=x"}, "host=db dbname=x", true, false},
		{"equals value", []string{"--dsn=host=db dbname=x"}, "host=db dbname=x", true, false},
		{"missing value", []string{"--dsn"}, "", false, true},
		{"empty value", []string{"--dsn="}, "", true, true},
		{"unknown flag", []string{"--force"}, "", false, true},
		{"positional", []string{"extra"}, "", false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			flags, err := parseDSNFlags(tc.args)
			if (err != nil) != tc.wantErr {
				t.Fatalf("parseDSNFlags error = %v, want error %v", err, tc.wantErr)
			}
			if tc.wantErr {
				return
			}
			if flags.dsn != tc.wantDSN || flags.dsnSet != tc.wantSet {
				t.Fatalf("flags = %+v, want dsn=%q set=%v", flags, tc.wantDSN, tc.wantSet)
			}
		})
	}
}

func TestParseAdoptFlags(t *testing.T) {
	flags, err := parseAdoptFlags([]string{"--yes", "--dsn", "host=db"})
	if err != nil {
		t.Fatal(err)
	}
	if !flags.yes || flags.commonFlags.dsn != "host=db" || !flags.commonFlags.dsnSet {
		t.Fatalf("adopt flags = %+v", flags)
	}
	if flags, err := parseAdoptFlags([]string{"--dsn", "host=db"}); err != nil || flags.yes {
		t.Fatalf("adopt without --yes = %+v, %v; want yes=false, nil", flags, err)
	}
	if _, err := parseAdoptFlags([]string{"--yes", "--unknown"}); err == nil || !strings.Contains(err.Error(), "--unknown") {
		t.Fatalf("unknown adopt argument error = %v", err)
	}
}

func TestRunMigrateRejectsUnknownSubcommand(t *testing.T) {
	if code := runMigrate(nil); code != 2 {
		t.Fatalf("runMigrate(nil) = %d, want 2", code)
	}
	if code := runMigrate([]string{"frobnicate"}); code != 2 {
		t.Fatalf("runMigrate(frobnicate) = %d, want 2", code)
	}
}

func TestMigrateAdoptRequiresYesBeforeConnecting(t *testing.T) {
	// No --yes: refuse with exit 1 before any DSN resolution or connection.
	if code := runMigrate([]string{"adopt", "--dsn", "host=127.0.0.1 port=1 user=x password=y dbname=z sslmode=disable"}); code != 1 {
		t.Fatalf("migrate adopt without --yes = %d, want 1", code)
	}
}

func TestResolveMigrationDSNUsesConfiguredRoles(t *testing.T) {
	t.Setenv("GIN_MODE", "release")
	t.Setenv("DB_HOST", "db.internal")
	t.Setenv("DB_PORT", "5432")
	t.Setenv("DB_NAME", "morsewell")
	t.Setenv("DB_USER", "app_runtime")
	t.Setenv("DB_PASSWORD", "app-secret")
	t.Setenv("DB_MIGRATION_USER", "migrator")
	t.Setenv("DB_MIGRATION_PASSWORD", "migration-secret")
	resolved, err := resolveMigrationDSN(dsnFlags{})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(resolved.dsn, "user=migrator") {
		t.Fatalf("migration DSN %q did not use the migration role", resolved.dsn)
	}
	if resolved.runtimeRole != "app_runtime" {
		t.Fatalf("runtime role = %q, want app_runtime for least-privilege grants", resolved.runtimeRole)
	}
	if strings.Contains(resolved.dsn, "app-secret") {
		t.Fatal("migration DSN must not contain the runtime password")
	}

	// An explicit --dsn override skips environment resolution and role grants.
	override, err := resolveMigrationDSN(dsnFlags{dsn: "host=other dbname=z", dsnSet: true})
	if err != nil {
		t.Fatal(err)
	}
	if override.dsn != "host=other dbname=z" || override.runtimeRole != "" {
		t.Fatalf("override = %+v", override)
	}
}

func TestResolveRuntimeDSN(t *testing.T) {
	t.Setenv("GIN_MODE", "release")
	t.Setenv("DB_HOST", "db.internal")
	t.Setenv("DB_PORT", "5432")
	t.Setenv("DB_NAME", "morsewell")
	t.Setenv("DB_USER", "app_runtime")
	t.Setenv("DB_PASSWORD", "app-secret")
	dsn, err := resolveRuntimeDSN(dsnFlags{})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(dsn, "user=app_runtime") {
		t.Fatalf("runtime DSN %q did not use DB_USER", dsn)
	}
	if dsn, err := resolveRuntimeDSN(dsnFlags{dsn: "host=override", dsnSet: true}); err != nil || dsn != "host=override" {
		t.Fatalf("override DSN = %q, %v", dsn, err)
	}
}
