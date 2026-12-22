package databases

import (
	"strings"
	"testing"
	"time"
)

func TestLoadMigrations(t *testing.T) {
	migrations, err := loadMigrations()
	if err != nil {
		t.Fatal(err)
	}
	if len(migrations) != 4 {
		t.Fatalf("embedded migrations = %d, want 4", len(migrations))
	}
	expected := []struct {
		version  int64
		name     string
		checksum string
	}{
		{1, "baseline", "863ca552e836d1da0d6c730663f7e1b8d115e651958aa5839096fab1bbac060e"},
		{2, "normalize_legacy_indexes", "770f3b34d79d9163d10969e12fe56d28a682cfef5a62377f607bdd0b61b7ce48"},
		{3, "learning_reset_metadata", "0f42a0e125171eae9c14c9c8c6ed87cffdcd444f3c94eb74149496bba9c9448c"},
		{4, "email_preferences", "f6626ceae42e11cf3c4f7c8ad41a4cdbe5c0c2552a72d6314654c7115e72ca2c"},
	}
	for index, want := range expected {
		got := migrations[index]
		if got.Version != want.version || got.Name != want.name {
			t.Fatalf("migration %d = %04d_%s, want %04d_%s", index, got.Version, got.Name, want.version, want.name)
		}
		if got.Checksum != want.checksum {
			t.Fatalf("migration %d checksum = %s, want %s (embedded files changed; checksums in schema_migrations will drift)", got.Version, got.Checksum, want.checksum)
		}
		if strings.TrimSpace(got.SQL) == "" {
			t.Fatalf("migration %d has empty SQL", got.Version)
		}
	}
	if required := requiredVersion(migrations); required != 4 {
		t.Fatalf("required version = %d, want 4", required)
	}
}

func TestValidateMigrationsRejectsInvalidSets(t *testing.T) {
	migration := func(version int64, name, sql string) Migration {
		return Migration{Version: version, Name: name, Filename: name + ".sql", SQL: sql}
	}
	for _, tc := range []struct {
		name       string
		migrations []Migration
		want       string
	}{
		{"empty", nil, "no migrations found"},
		{"gap", []Migration{migration(1, "a", "SELECT 1"), migration(3, "c", "SELECT 1")}, "contiguous"},
		{"missing first", []Migration{migration(2, "b", "SELECT 1")}, "contiguous"},
		{"duplicate", []Migration{migration(1, "a", "SELECT 1"), migration(1, "a2", "SELECT 2")}, "duplicate migration version"},
		{"empty sql", []Migration{migration(1, "a", "")}, "has no SQL"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := validateMigrations(tc.migrations); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("validateMigrations error = %v, want containing %q", err, tc.want)
			}
		})
	}
}

func TestValidateMigrationsComputesChecksumFromSQL(t *testing.T) {
	migrations, err := validateMigrations([]Migration{
		{Version: 1, Name: "one", Filename: "0001_one.sql", SQL: "CREATE TABLE one (id bigint);"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if got, want := migrations[0].Checksum, checksumSQL([]byte("CREATE TABLE one (id bigint);")); got != want {
		t.Fatalf("checksum = %s, want %s", got, want)
	}
	if migrations[0].Checksum == checksumSQL([]byte("CREATE TABLE one (id bigint);\n")) {
		t.Fatal("checksum must cover the exact bytes; a trailing newline changed it")
	}
}

func TestDurationEnv(t *testing.T) {
	for _, tc := range []struct {
		name     string
		value    string
		fallback time.Duration
		want     time.Duration
		wantErr  bool
	}{
		{"default", "", defaultMigrationLockTimeout, defaultMigrationLockTimeout, false},
		{"custom", "250ms", defaultMigrationLockTimeout, 250 * time.Millisecond, false},
		{"invalid", "banana", defaultMigrationLockTimeout, 0, true},
		{"zero", "0s", defaultMigrationLockTimeout, 0, true},
		{"negative", "-5s", defaultMigrationLockTimeout, 0, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("MIGRATION_LOCK_TIMEOUT", tc.value)
			got, err := durationEnv("MIGRATION_LOCK_TIMEOUT", tc.fallback)
			if (err != nil) != tc.wantErr {
				t.Fatalf("durationEnv error = %v, want error %v", err, tc.wantErr)
			}
			if !tc.wantErr && got != tc.want {
				t.Fatalf("durationEnv = %s, want %s", got, tc.want)
			}
		})
	}
	t.Run("statement default", func(t *testing.T) {
		t.Setenv("MIGRATION_STATEMENT_TIMEOUT", "")
		_, got, err := migrationTimeouts(0, 0)
		if err != nil || got != 120*time.Second {
			t.Fatalf("statement timeout = %s, %v; want 2m", got, err)
		}
	})
	t.Run("overrides win", func(t *testing.T) {
		lock, statement, err := migrationTimeouts(3*time.Second, 4*time.Second)
		if err != nil || lock != 3*time.Second || statement != 4*time.Second {
			t.Fatalf("overrides = %s/%s, %v; want 4s/4s", lock, statement, err)
		}
	})
}

func TestAllowAdminRuntime(t *testing.T) {
	for _, tc := range []struct {
		name    string
		value   string
		want    bool
		wantErr bool
	}{
		{"unset", "", false, false},
		{"one", "1", true, false},
		{"true", "true", true, false},
		{"zero", "0", false, false},
		{"false", "false", false, false},
		{"invalid", "yes", false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("DB_ALLOW_ADMIN_RUNTIME", tc.value)
			got, err := allowAdminRuntime(nil)
			if (err != nil) != tc.wantErr {
				t.Fatalf("allowAdminRuntime error = %v, want error %v", err, tc.wantErr)
			}
			if !tc.wantErr && got != tc.want {
				t.Fatalf("allowAdminRuntime = %v, want %v", got, tc.want)
			}
		})
	}
	override := true
	got, err := allowAdminRuntime(&override)
	if err != nil || !got {
		t.Fatalf("explicit override = %v, %v; want true, nil", got, err)
	}
}

func TestMigrationCredentials(t *testing.T) {
	t.Run("explicit migration pair", func(t *testing.T) {
		t.Setenv("DB_MIGRATION_USER", "migrator")
		t.Setenv("DB_MIGRATION_PASSWORD", "secret")
		t.Setenv("DB_USER", "app")
		t.Setenv("DB_PASSWORD", "appsecret")
		user, password, fallback, err := migrationCredentials()
		if err != nil || user != "migrator" || password != "secret" || fallback {
			t.Fatalf("credentials = %q/%q fallback=%v err=%v", user, password, fallback, err)
		}
	})
	t.Run("falls back when password missing", func(t *testing.T) {
		t.Setenv("DB_MIGRATION_USER", "migrator")
		t.Setenv("DB_MIGRATION_PASSWORD", "")
		t.Setenv("DB_USER", "app")
		t.Setenv("DB_PASSWORD", "appsecret")
		user, password, fallback, err := migrationCredentials()
		if err != nil || user != "app" || password != "appsecret" || !fallback {
			t.Fatalf("credentials = %q/%q fallback=%v err=%v", user, password, fallback, err)
		}
	})
	t.Run("no credentials", func(t *testing.T) {
		t.Setenv("DB_MIGRATION_USER", "")
		t.Setenv("DB_MIGRATION_PASSWORD", "")
		t.Setenv("DB_USER", "")
		t.Setenv("DB_PASSWORD", "")
		if _, _, _, err := migrationCredentials(); err == nil {
			t.Fatal("expected an error without any credentials")
		}
	})
}

func TestStatusLines(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status Status
		want   [3]string
	}{
		{
			name:   "no history",
			status: Status{RequiredVersion: 2, Pending: []int64{1, 2}},
			want:   [3]string{"database_version=none", "required_version=2", "pending=1,2"},
		},
		{
			name:   "up to date",
			status: Status{DatabaseVersion: 2, RequiredVersion: 2},
			want:   [3]string{"database_version=2", "required_version=2", "pending=none"},
		},
		{
			name:   "pending",
			status: Status{DatabaseVersion: 1, RequiredVersion: 2, Pending: []int64{2}},
			want:   [3]string{"database_version=1", "required_version=2", "pending=2"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.status.Lines(); got != tc.want {
				t.Fatalf("Lines() = %v, want %v", got, tc.want)
			}
		})
	}
	if err := (Status{}).Err(); err != nil {
		t.Fatalf("clean status Err() = %v, want nil", err)
	}
	status := Status{Problems: []string{"problem one", "problem two"}}
	if err := status.Err(); err == nil || !strings.Contains(err.Error(), "problem one") || !strings.Contains(err.Error(), "problem two") {
		t.Fatalf("status Err() = %v, want both problems", err)
	}
}

func TestHistoryProblems(t *testing.T) {
	migrations := []Migration{
		{Version: 1, Name: "baseline", Checksum: "aaa"},
		{Version: 2, Name: "normalize", Checksum: "bbb"},
	}
	for _, tc := range []struct {
		name    string
		applied []appliedMigration
		want    []string
	}{
		{"clean", []appliedMigration{{Version: 1, Name: "baseline", Checksum: "aaa"}, {Version: 2, Name: "normalize", Checksum: "bbb"}}, nil},
		{"older", []appliedMigration{{Version: 1, Name: "baseline", Checksum: "aaa"}}, []string{"older than required 2"}},
		{"newer", []appliedMigration{{Version: 1, Name: "baseline", Checksum: "aaa"}, {Version: 3, Name: "future", Checksum: "ccc"}}, []string{"newer than this build supports (2)"}},
		{"checksum drift", []appliedMigration{{Version: 1, Name: "baseline", Checksum: "aaa"}, {Version: 2, Name: "normalize", Checksum: "tampered"}}, []string{"migration 2 (normalize) checksum mismatch"}},
		{"empty history", nil, []string{"older than required 2"}},
		{"history gap", []appliedMigration{{Version: 1, Name: "baseline", Checksum: "aaa"}, {Version: 3, Name: "future", Checksum: "ccc"}}, []string{"newer than this build supports"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			problems := historyProblems(tc.applied, migrations)
			if len(problems) != len(tc.want) {
				t.Fatalf("problems = %v, want %d problem(s)", problems, len(tc.want))
			}
			for index, want := range tc.want {
				if !strings.Contains(problems[index], want) {
					t.Fatalf("problem %d = %q, want containing %q", index, problems[index], want)
				}
			}
		})
	}
}

func TestApplyOptionsTimeoutsValidateEnvironment(t *testing.T) {
	t.Setenv("MIGRATION_LOCK_TIMEOUT", "not-a-duration")
	if err := ApplyMigrations(t.Context(), "host=127.0.0.1 port=1 user=x password=y dbname=z sslmode=disable", ApplyOptions{}); err == nil || !strings.Contains(err.Error(), "MIGRATION_LOCK_TIMEOUT") {
		t.Fatalf("ApplyMigrations error = %v, want timeout validation error before connecting", err)
	}
	// Explicit options bypass the invalid environment.
	t.Setenv("MIGRATION_LOCK_TIMEOUT", "")
	if _, _, err := (ApplyOptions{LockTimeout: time.Second, StatementTimeout: time.Second}).timeouts(); err != nil {
		t.Fatalf("timeouts with explicit values = %v", err)
	}
}

func TestAdoptRefusesWithoutConfirmation(t *testing.T) {
	// A non-confirmed adopt must refuse before opening any connection.
	err := Adopt(t.Context(), "host=127.0.0.1 port=1 user=x password=y dbname=z sslmode=disable", AdoptOptions{})
	if err == nil || !strings.Contains(err.Error(), "--yes") {
		t.Fatalf("Adopt error = %v, want refusal mentioning --yes", err)
	}
}
