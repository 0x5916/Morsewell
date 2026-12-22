package databases

import (
	"context"
	"database/sql"
	"io"
	"net/url"
	"strings"
	"testing"
	"time"

	"morsewell/internal/ownermail"
	"morsewell/internal/testdb"

	"github.com/google/uuid"
)

// These integration tests run against a disposable PostgreSQL server named by
// MORSEWELL_TEST_DATABASE_DSN and create/drop their own uniquely named
// databases. They never touch a shared application database.

func boolPointer(value bool) *bool { return &value }

func openTestDB(t *testing.T, dsn string) *sql.DB {
	t.Helper()
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatalf("open disposable database: %v", err)
	}
	db.SetMaxOpenConns(4)
	if err := db.PingContext(t.Context()); err != nil {
		_ = db.Close()
		t.Fatalf("connect to disposable database: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func mustExec(t *testing.T, db *sql.DB, statement string, args ...any) {
	t.Helper()
	if _, err := db.ExecContext(t.Context(), statement, args...); err != nil {
		t.Fatalf("exec %q: %v", statement, err)
	}
}

func querySingle[T any](t *testing.T, db *sql.DB, statement string, args ...any) T {
	t.Helper()
	var value T
	if err := db.QueryRowContext(t.Context(), statement, args...).Scan(&value); err != nil {
		t.Fatalf("query %q: %v", statement, err)
	}
	return value
}

// dsnWithDatabase rewrites the database name of a keyword-string or URL DSN.
func dsnWithDatabase(t *testing.T, dsn, database string) string {
	t.Helper()
	if strings.HasPrefix(dsn, "postgres://") || strings.HasPrefix(dsn, "postgresql://") {
		parsed, err := url.Parse(dsn)
		if err != nil {
			t.Fatalf("parse test DSN: %v", err)
		}
		parsed.Path = "/" + database
		return parsed.String()
	}
	fields := strings.Fields(dsn)
	replaced := false
	for index, field := range fields {
		if strings.HasPrefix(field, "dbname=") {
			fields[index] = "dbname=" + database
			replaced = true
		}
	}
	if !replaced {
		fields = append(fields, "dbname="+database)
	}
	return strings.Join(fields, " ")
}

// dsnWithCredentials rewrites the role and password of a keyword-string or URL
// DSN for least-privilege runtime verification.
func dsnWithCredentials(t *testing.T, dsn, user, password string) string {
	t.Helper()
	if strings.HasPrefix(dsn, "postgres://") || strings.HasPrefix(dsn, "postgresql://") {
		parsed, err := url.Parse(dsn)
		if err != nil {
			t.Fatalf("parse test DSN: %v", err)
		}
		parsed.User = url.UserPassword(user, password)
		return parsed.String()
	}
	fields := strings.Fields(dsn)
	var filtered []string
	for _, field := range fields {
		if strings.HasPrefix(field, "user=") || strings.HasPrefix(field, "password=") {
			continue
		}
		filtered = append(filtered, field)
	}
	filtered = append(filtered, "user="+user, "password="+password)
	return strings.Join(filtered, " ")
}

// newTestDatabase creates an isolated database on the disposable server and
// removes it (and all of its data) when the test finishes.
func newTestDatabase(t *testing.T) string {
	t.Helper()
	adminDSN := testdb.DSN(t)
	admin := openTestDB(t, dsnWithDatabase(t, adminDSN, "postgres"))
	database := "morsewell_mig_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	mustExec(t, admin, `CREATE DATABASE "`+database+`"`)
	t.Cleanup(func() {
		cleanup, err := sql.Open("pgx", dsnWithDatabase(t, adminDSN, "postgres"))
		if err != nil {
			t.Logf("open cleanup connection: %v", err)
			return
		}
		defer func() { _ = cleanup.Close() }()
		if _, err := cleanup.Exec(`DROP DATABASE IF EXISTS "` + database + `" WITH (FORCE)`); err != nil {
			t.Logf("drop disposable database %q: %v", database, err)
		}
	})
	return dsnWithDatabase(t, adminDSN, database)
}

func embeddedMigrations(t *testing.T) []Migration {
	t.Helper()
	migrations, err := loadMigrations()
	if err != nil {
		t.Fatal(err)
	}
	return migrations
}

func applyEmbedded(t *testing.T, dsn string, options ApplyOptions) {
	t.Helper()
	if options.Output == nil {
		options.Output = io.Discard
	}
	if err := ApplyMigrations(t.Context(), dsn, options); err != nil {
		t.Fatalf("apply embedded migrations: %v", err)
	}
}

func TestApplyMigrationsAppliesEmbeddedMigrations(t *testing.T) {
	dsn := newTestDatabase(t)
	ctx := t.Context()
	var output strings.Builder
	applyEmbedded(t, dsn, ApplyOptions{Output: &output})
	for _, want := range []string{"applied_version=1 name=baseline", "applied_version=2 name=normalize_legacy_indexes", "applied_version=3 name=learning_reset_metadata", "applied_version=4 name=email_preferences"} {
		if !strings.Contains(output.String(), want) {
			t.Fatalf("migrate output %q missing %q", output.String(), want)
		}
	}

	status, err := SchemaStatus(ctx, dsn)
	if err != nil {
		t.Fatalf("status: %v", err)
	}
	if want := [3]string{"database_version=4", "required_version=4", "pending=none"}; status.Lines() != want {
		t.Fatalf("status lines = %v, want %v", status.Lines(), want)
	}
	if err := status.Err(); err != nil {
		t.Fatalf("status problems: %v", err)
	}
	if err := VerifySchema(ctx, dsn, VerifyOptions{AllowAdminRuntime: boolPointer(true)}); err != nil {
		t.Fatalf("verify: %v", err)
	}

	db := openTestDB(t, dsn)
	applicationTables := querySingle[int](t, db, `
		SELECT count(*) FROM information_schema.tables
		WHERE table_schema = 'public' AND table_name <> 'schema_migrations'`)
	if applicationTables != 21 {
		t.Fatalf("application tables = %d, want 21", applicationTables)
	}
	historyTable := querySingle[bool](t, db, "SELECT to_regclass('public.schema_migrations') IS NOT NULL")
	if !historyTable {
		t.Fatal("schema_migrations table missing")
	}
	rows, err := db.QueryContext(ctx, "SELECT version, name, checksum, applied_by, execution_ms FROM schema_migrations ORDER BY version")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	migrations := embeddedMigrations(t)
	index := 0
	for rows.Next() {
		var version int64
		var name, checksum, appliedBy string
		var executionMS int
		if err := rows.Scan(&version, &name, &checksum, &appliedBy, &executionMS); err != nil {
			t.Fatal(err)
		}
		if index >= len(migrations) {
			t.Fatalf("unexpected extra history row version %d", version)
		}
		want := migrations[index]
		if version != want.Version || name != want.Name || checksum != want.Checksum {
			t.Fatalf("history row %d = %d/%s/%s, want %d/%s/%s", index, version, name, checksum, want.Version, want.Name, want.Checksum)
		}
		if strings.TrimSpace(appliedBy) == "" {
			t.Fatalf("history row %d has no applied_by", index)
		}
		if executionMS < 0 {
			t.Fatalf("history row %d has negative execution_ms %d", index, executionMS)
		}
		index++
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if index != len(migrations) {
		t.Fatalf("history rows = %d, want %d", index, len(migrations))
	}
}

func TestApplyMigrationsIsIdempotentAndPreservesData(t *testing.T) {
	dsn := newTestDatabase(t)
	applyEmbedded(t, dsn, ApplyOptions{})
	db := openTestDB(t, dsn)
	mustExec(t, db, `INSERT INTO users (id, username, email, password) VALUES (gen_random_uuid(), 'existing-user', 'existing@example.invalid', 'unused')`)

	var second strings.Builder
	applyEmbedded(t, dsn, ApplyOptions{Output: &second})
	if second.Len() != 0 {
		t.Fatalf("second migrate run applied versions: %q", second.String())
	}
	if users := querySingle[int](t, db, "SELECT count(*) FROM users WHERE username = 'existing-user'"); users != 1 {
		t.Fatalf("seeded user count = %d, want 1", users)
	}
	if history := querySingle[int](t, db, "SELECT count(*) FROM schema_migrations"); history != 4 {
		t.Fatalf("history rows = %d, want 4", history)
	}
}

func TestApplyMigrationsRollsBackFailingMigration(t *testing.T) {
	dsn := newTestDatabase(t)
	failing := []Migration{
		{Version: 1, Name: "first", Filename: "0001_first.sql", SQL: `CREATE TABLE migration_probe_one (id bigint PRIMARY KEY);`},
		{Version: 2, Name: "second", Filename: "0002_second.sql", SQL: `CREATE TABLE migration_probe_two (id bigint PRIMARY KEY);
SELECT morsewell_missing_function();`},
	}
	err := ApplyMigrations(t.Context(), dsn, ApplyOptions{Migrations: failing, Output: io.Discard})
	if err == nil || !strings.Contains(err.Error(), "0002_second") {
		t.Fatalf("ApplyMigrations error = %v, want failure naming migration 0002_second", err)
	}
	db := openTestDB(t, dsn)
	if !querySingle[bool](t, db, "SELECT to_regclass('public.migration_probe_one') IS NOT NULL") {
		t.Fatal("successful first migration was not applied")
	}
	if querySingle[bool](t, db, "SELECT to_regclass('public.migration_probe_two') IS NOT NULL") {
		t.Fatal("failing migration left a partial table behind")
	}
	history := querySingle[int](t, db, "SELECT count(*) FROM schema_migrations WHERE version = 2")
	if history != 0 {
		t.Fatalf("failing migration left %d history row(s)", history)
	}
	if applied := querySingle[int](t, db, "SELECT count(*) FROM schema_migrations"); applied != 1 {
		t.Fatalf("history rows = %d, want only version 1", applied)
	}
}

func TestChecksumDriftIsRefused(t *testing.T) {
	dsn := newTestDatabase(t)
	applyEmbedded(t, dsn, ApplyOptions{})
	db := openTestDB(t, dsn)
	mustExec(t, db, `UPDATE schema_migrations SET checksum = 'tampered' WHERE version = 2`)

	status, err := SchemaStatus(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	if err := status.Err(); err == nil || !strings.Contains(err.Error(), "migration 2 (normalize_legacy_indexes) checksum mismatch") {
		t.Fatalf("status problems = %v, want checksum drift naming version 2", err)
	}
	if err := VerifySchema(t.Context(), dsn, VerifyOptions{AllowAdminRuntime: boolPointer(true)}); err == nil || !strings.Contains(err.Error(), "checksum mismatch") {
		t.Fatalf("verify error = %v, want checksum mismatch", err)
	}
}

func TestNewerDatabaseSchemaIsRefused(t *testing.T) {
	dsn := newTestDatabase(t)
	applyEmbedded(t, dsn, ApplyOptions{})
	db := openTestDB(t, dsn)
	mustExec(t, db, `INSERT INTO schema_migrations (version, name, checksum, applied_by, execution_ms) VALUES (99, 'future', 'x', 'test', 0)`)

	status, err := SchemaStatus(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	if err := status.Err(); err == nil || !strings.Contains(err.Error(), "newer than this build supports (4)") {
		t.Fatalf("status problems = %v, want newer-than-build message", err)
	}
	if err := VerifySchema(t.Context(), dsn, VerifyOptions{AllowAdminRuntime: boolPointer(true)}); err == nil || !strings.Contains(err.Error(), "newer than this build supports (4)") {
		t.Fatalf("verify error = %v, want newer-than-build message", err)
	}
}

func TestAdoptLegacyDatabaseStampsBaselineAndAppliesPending(t *testing.T) {
	dsn := newTestDatabase(t)
	ctx := t.Context()
	baseline := embeddedMigrations(t)[0]
	mustExec(t, openTestDB(t, dsn), baseline.SQL)

	status, err := SchemaStatus(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	if want := [3]string{"database_version=none", "required_version=4", "pending=1,2,3,4"}; status.Lines() != want {
		t.Fatalf("pre-adopt status lines = %v, want %v", status.Lines(), want)
	}
	if err := status.Err(); err == nil || !strings.Contains(err.Error(), "schema_migrations table is missing") {
		t.Fatalf("pre-adopt status problems = %v", err)
	}

	if err := Adopt(ctx, dsn, AdoptOptions{}); err == nil || !strings.Contains(err.Error(), "--yes") {
		t.Fatalf("Adopt without confirmation = %v, want --yes refusal", err)
	}
	db := openTestDB(t, dsn)
	if querySingle[bool](t, db, "SELECT to_regclass('public.schema_migrations') IS NOT NULL") {
		t.Fatal("refused adopt created the history table")
	}

	var output strings.Builder
	if err := Adopt(ctx, dsn, AdoptOptions{Confirmed: true, Output: &output}); err != nil {
		t.Fatalf("Adopt: %v", err)
	}
	if !strings.Contains(output.String(), "adopted_version=1 name=baseline") || !strings.Contains(output.String(), "applied_version=2 name=normalize_legacy_indexes") || !strings.Contains(output.String(), "applied_version=3 name=learning_reset_metadata") || !strings.Contains(output.String(), "applied_version=4 name=email_preferences") {
		t.Fatalf("adopt output = %q", output.String())
	}
	status, err = SchemaStatus(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	if want := [3]string{"database_version=4", "required_version=4", "pending=none"}; status.Lines() != want {
		t.Fatalf("post-adopt status lines = %v, want %v", status.Lines(), want)
	}
	if err := status.Err(); err != nil {
		t.Fatalf("post-adopt problems: %v", err)
	}
	if err := VerifySchema(ctx, dsn, VerifyOptions{AllowAdminRuntime: boolPointer(true)}); err != nil {
		t.Fatalf("post-adopt verify: %v", err)
	}
	if rows := querySingle[int](t, db, "SELECT count(*) FROM schema_migrations"); rows != 4 {
		t.Fatalf("history rows = %d, want 4", rows)
	}
	// The pending normalisation migration must have run after adoption.
	if unique := querySingle[bool](t, db, `
		SELECT EXISTS (
			SELECT 1 FROM pg_indexes
			WHERE schemaname = 'public' AND indexname = 'idx_users_email'
			  AND indexdef NOT LIKE 'CREATE UNIQUE INDEX%'
		)`); !unique {
		t.Fatal("adopt did not apply the index normalisation migration")
	}
}

func TestAdoptRefusesEmptyDatabase(t *testing.T) {
	dsn := newTestDatabase(t)
	err := Adopt(t.Context(), dsn, AdoptOptions{Confirmed: true, Output: io.Discard})
	if err == nil || !strings.Contains(err.Error(), "does not match") {
		t.Fatalf("Adopt on empty database = %v, want schema mismatch refusal", err)
	}
	if querySingle[bool](t, openTestDB(t, dsn), "SELECT to_regclass('public.schema_migrations') IS NOT NULL") {
		t.Fatal("refused adopt created the history table")
	}
}

func TestAdoptRefusesManagedDatabase(t *testing.T) {
	dsn := newTestDatabase(t)
	applyEmbedded(t, dsn, ApplyOptions{})
	err := Adopt(t.Context(), dsn, AdoptOptions{Confirmed: true, Output: io.Discard})
	if err == nil || !strings.Contains(err.Error(), "already has") {
		t.Fatalf("Adopt on managed database = %v, want already-managed refusal", err)
	}
}

func TestVerifyRefusesAdminRuntimeAndAcceptsExplicitEscapeHatch(t *testing.T) {
	dsn := newTestDatabase(t)
	applyEmbedded(t, dsn, ApplyOptions{})
	ctx := t.Context()
	t.Setenv("DB_ALLOW_ADMIN_RUNTIME", "")
	err := VerifySchema(ctx, dsn, VerifyOptions{})
	if err == nil || !strings.Contains(err.Error(), "DB_ALLOW_ADMIN_RUNTIME") || !strings.Contains(err.Error(), "superuser") {
		t.Fatalf("verify as admin = %v, want superuser refusal mentioning DB_ALLOW_ADMIN_RUNTIME", err)
	}
	t.Setenv("DB_ALLOW_ADMIN_RUNTIME", "1")
	if err := VerifySchema(ctx, dsn, VerifyOptions{}); err != nil {
		t.Fatalf("verify as admin with escape hatch = %v, want nil", err)
	}
	if err := VerifySchema(ctx, dsn, VerifyOptions{AllowAdminRuntime: boolPointer(false)}); err == nil {
		t.Fatal("explicit AllowAdminRuntime=false must override the environment escape hatch")
	}
}

func createRuntimeRole(t *testing.T, dsn string) (role, password string) {
	t.Helper()
	role = "morsewell_rt_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	password = strings.ReplaceAll(uuid.NewString(), "-", "")
	admin := openTestDB(t, dsn)
	mustExec(t, admin, `CREATE ROLE "`+role+`" LOGIN PASSWORD '`+password+`'`)
	t.Cleanup(func() {
		cleanup, err := sql.Open("pgx", dsn)
		if err != nil {
			t.Logf("open role cleanup connection: %v", err)
			return
		}
		defer func() { _ = cleanup.Close() }()
		if _, err := cleanup.Exec(`DROP OWNED BY "` + role + `"`); err != nil {
			t.Logf("drop owned by runtime role %q: %v", role, err)
		}
		if _, err := cleanup.Exec(`DROP ROLE IF EXISTS "` + role + `"`); err != nil {
			t.Logf("drop runtime role %q: %v", role, err)
		}
	})
	return role, password
}

func TestVerifyPassesForLeastPrivilegeRoleAfterGrants(t *testing.T) {
	dsn := newTestDatabase(t)
	applyEmbedded(t, dsn, ApplyOptions{})
	role, password := createRuntimeRole(t, dsn)
	runtimeDSN := dsnWithCredentials(t, dsn, role, password)
	ctx := t.Context()

	err := VerifySchema(ctx, runtimeDSN, VerifyOptions{})
	if err == nil || !strings.Contains(err.Error(), "least privilege") && !strings.Contains(err.Error(), "cannot SELECT") && !strings.Contains(err.Error(), "permission denied") {
		t.Fatalf("verify before grants = %v, want a privilege failure", err)
	}
	// A re-run with the known runtime role provisions least privilege.
	applyEmbedded(t, dsn, ApplyOptions{RuntimeRole: role})
	if err := VerifySchema(ctx, runtimeDSN, VerifyOptions{}); err != nil {
		t.Fatalf("verify after grants = %v, want nil", err)
	}
	runtimeDB := openTestDB(t, runtimeDSN)
	if _, err := runtimeDB.ExecContext(ctx, `INSERT INTO schema_migrations (version, name, checksum, applied_by, execution_ms) VALUES (100, 'forged', 'x', 'runtime', 0)`); err == nil || !strings.Contains(err.Error(), "permission denied") {
		t.Fatalf("runtime role could modify migration history: %v", err)
	}
	if err := runtimeDB.PingContext(ctx); err != nil {
		t.Fatalf("runtime role lost its connection: %v", err)
	}
}

func TestVerifyDetectsMissingSchemaObjects(t *testing.T) {
	for _, tc := range []struct {
		name      string
		breakdown string
		want      string
	}{
		{"missing table", "DROP TABLE owner_recipients CASCADE", `missing table "owner_recipients"`},
		{"missing column", "ALTER TABLE users DROP COLUMN call_sign", `call_sign`},
		{"missing index", "DROP INDEX idx_users_verified_email", `missing index "idx_users_verified_email"`},
		{"history", "DROP TABLE email_consent_history", `missing table "email_consent_history"`},
		{"history column", "ALTER TABLE email_consent_history DROP COLUMN end_reason", `missing column "email_consent_history"."end_reason"`},
		{"source", "ALTER TABLE email_consents DROP COLUMN source CASCADE", `missing column "email_consents"."source"`},
		{"wording", "ALTER TABLE email_consents DROP COLUMN wording_version", `missing column "email_consents"."wording_version"`},
		{"nullable source", "ALTER TABLE email_consents ALTER COLUMN source DROP NOT NULL", `column "email_consents"."source" must be NOT NULL`},
		{"nullable reason", "ALTER TABLE email_consent_history ALTER COLUMN end_reason DROP NOT NULL", `column "email_consent_history"."end_reason" must be NOT NULL`},
		{"history primary key", "ALTER TABLE email_consent_history DROP CONSTRAINT email_consent_history_pkey", `missing constraint "email_consent_history_pkey"`},
		{"history foreign key", "ALTER TABLE email_consent_history DROP CONSTRAINT email_consent_history_user_id_fkey", `missing constraint "email_consent_history_user_id_fkey"`},
		{"timestamp check", "ALTER TABLE email_consents DROP CONSTRAINT email_consent_timestamp", `missing constraint "email_consent_timestamp"`},
		{"topic check", "ALTER TABLE email_consents DROP CONSTRAINT valid_email_topic", `missing constraint "valid_email_topic"`},
		{"history index", "DROP INDEX idx_email_consent_history_user", `missing index "idx_email_consent_history_user"`},
		{"legacy token", "DROP INDEX idx_email_legacy_token", `missing index "idx_email_legacy_token"`},
		{"current token", "DROP INDEX idx_email_consents_token", `missing index "idx_email_consents_token"`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dsn := newTestDatabase(t)
			applyEmbedded(t, dsn, ApplyOptions{})
			mustExec(t, openTestDB(t, dsn), tc.breakdown)
			err := VerifySchema(t.Context(), dsn, VerifyOptions{AllowAdminRuntime: boolPointer(true)})
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("verify error = %v, want containing %q", err, tc.want)
			}
			status, err := SchemaStatus(t.Context(), dsn)
			if err != nil || !strings.Contains(strings.Join(status.Problems, " "), tc.want) {
				t.Fatalf("status problems = %v, error = %v, want %q", status.Problems, err, tc.want)
			}
		})
	}
}

func TestVerifyRejectsUnsafeConstraintAndIndexDefinitions(t *testing.T) {
	for _, tc := range []struct {
		name       string
		statements []string
		want       string
	}{
		{
			name: "legacy token index loses its predicate",
			statements: []string{
				`DROP INDEX idx_email_legacy_token`,
				`CREATE UNIQUE INDEX idx_email_legacy_token ON email_consent_history (legacy_token_hash)`,
			},
			want: `index "idx_email_legacy_token" has predicate`,
		},
		{
			name: "unique index replaced by a non-unique index",
			statements: []string{
				`DROP INDEX idx_users_username`,
				`CREATE INDEX idx_users_username ON users (username)`,
			},
			want: `index "idx_users_username" must be unique`,
		},
		{
			name: "foreign key delete action weakened",
			statements: []string{
				`ALTER TABLE forum_replies DROP CONSTRAINT fk_forum_replies_parent`,
				`ALTER TABLE forum_replies ADD CONSTRAINT fk_forum_replies_parent FOREIGN KEY (parent_id) REFERENCES forum_replies(id)`,
			},
			want: `foreign key "fk_forum_replies_parent" deletes with NO ACTION, not SET NULL`,
		},
		{
			name: "check constraint expression weakened",
			statements: []string{
				`ALTER TABLE user_identities DROP CONSTRAINT chk_user_identity_issuer`,
				`ALTER TABLE user_identities ADD CONSTRAINT chk_user_identity_issuer CHECK (octet_length(issuer) >= 1)`,
			},
			want: `check constraint "chk_user_identity_issuer"`,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dsn := newTestDatabase(t)
			applyEmbedded(t, dsn, ApplyOptions{})
			db := openTestDB(t, dsn)
			for _, statement := range tc.statements {
				mustExec(t, db, statement)
			}
			err := VerifySchema(t.Context(), dsn, VerifyOptions{AllowAdminRuntime: boolPointer(true)})
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("verify error = %v, want containing %q", err, tc.want)
			}
		})
	}
}

func TestConcurrentMigrationFailsWithClearError(t *testing.T) {
	dsn := newTestDatabase(t)
	applyEmbedded(t, dsn, ApplyOptions{})
	holder := openTestDB(t, dsn)
	holder.SetMaxOpenConns(1)
	conn, err := holder.Conn(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	if _, err := conn.ExecContext(t.Context(), "SELECT pg_advisory_lock($1)", migrationAdvisoryLockID); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_, _ = conn.ExecContext(context.Background(), "SELECT pg_advisory_unlock($1)", migrationAdvisoryLockID)
	}()

	err = ApplyMigrations(t.Context(), dsn, ApplyOptions{LockTimeout: 200 * time.Millisecond, StatementTimeout: 5 * time.Second, Output: io.Discard})
	if err == nil || !strings.Contains(err.Error(), "another migration is running") {
		t.Fatalf("concurrent ApplyMigrations error = %v, want another-migration-running error", err)
	}
}

func TestResetMetadataUpgrade(t *testing.T) {
	dsn := newTestDatabase(t)
	applyEmbedded(t, dsn, ApplyOptions{Migrations: embeddedMigrations(t)[:2]})
	db := openTestDB(t, dsn)
	mustExec(t, db, `
		INSERT INTO users(id, username, email, password)
		SELECT gen_random_uuid(), name, name || '@example.invalid', ''
		FROM unnest(ARRAY['initial','edited','missing','zero']) AS name;
		INSERT INTO page_settings(id,user_id,lang,cur_lesson,updated_at)
		SELECT gen_random_uuid(),id,'de',7,CASE WHEN username='zero' THEN
			'0001-01-01T00:00:00Z'::timestamptz ELSE '2026-12-01T00:00:00Z' END
		FROM users WHERE username <> 'missing';
		INSERT INTO training_sync_state(user_id,feed_epoch,last_revision)
		SELECT id,CASE WHEN username='initial' THEN 1 ELSE 3 END,17 FROM users;
		INSERT INTO learning_evidence_sync_state(user_id,feed_epoch,last_revision)
		SELECT user_id,feed_epoch,last_revision FROM training_sync_state;`)
	applyEmbedded(t, dsn, ApplyOptions{})
	mustExec(t, db, "UPDATE page_settings SET updated_at = now()")
	applyEmbedded(t, dsn, ApplyOptions{})
	for _, table := range []string{"training_sync_state", "learning_evidence_sync_state"} {
		count := querySingle[int](t, db, `SELECT count(*) FROM `+table+` s JOIN users u ON s.user_id=u.id
			WHERE last_revision=17 AND feed_epoch=CASE WHEN username='initial' THEN 1 ELSE 3 END
			AND reset_at IS NOT DISTINCT FROM CASE WHEN username='edited' THEN '2026-12-01T00:00:00Z'::timestamptz END`)
		if count != 4 {
			t.Errorf("%s: %d of 4 generations preserved with expected legacy metadata", table, count)
		}
	}
}

func TestEmailPreferencesUpgrade(t *testing.T) {
	dsn := newTestDatabase(t)
	applyEmbedded(t, dsn, ApplyOptions{Migrations: embeddedMigrations(t)[:3]})
	db := openTestDB(t, dsn)
	mustExec(t, db, `
		INSERT INTO users(id,username,email,password)
		SELECT gen_random_uuid(),name,name || '@example.invalid',''
		FROM unnest(ARRAY['neither','support','product','both','stale','undated']) AS name;
		INSERT INTO email_consents(id,user_id,topic,email,token,created_at)
		SELECT gen_random_uuid(),id,topic,
		       CASE WHEN username='stale' AND topic='product' THEN 'old@example.invalid' ELSE email END,
		       gen_random_uuid(), CASE WHEN username='undated' THEN NULL
		                              WHEN topic='support' THEN '2026-02-01T00:00:00Z'::timestamptz
		                              ELSE '2026-03-01T00:00:00Z'::timestamptz END
		FROM users CROSS JOIN unnest(ARRAY['support','product']) AS topic
		WHERE username=topic OR username IN ('both','stale','undated');
		CREATE TABLE old_grants AS SELECT * FROM email_consents;`)
	applyEmbedded(t, dsn, ApplyOptions{})
	applyEmbedded(t, dsn, ApplyOptions{})
	if querySingle[int](t, db, "SELECT count(*) FROM email_consents") != 5 {
		t.Fatal("expected one service grant per account with a matching historical grant")
	}
	for name, scope := range map[string]string{
		"both": "service", "support": "support", "product": "product", "stale": "support", "undated": "service",
	} {
		got := querySingle[string](t, db, `
			SELECT `+ownermail.ScopeSQL+`
			FROM email_consents consent JOIN users u ON u.id=consent.user_id AND u.email=consent.email
			WHERE u.username=$1 AND consent.topic='service'
			  AND consent.source='migration' AND consent.wording_version='legacy'
			  AND consent.created_at IS NOT DISTINCT FROM CASE
			    WHEN u.username IN ('both','product') THEN '2026-03-01T00:00:00Z'::timestamptz
			    WHEN u.username IN ('support','stale') THEN '2026-02-01T00:00:00Z'::timestamptz END
			  AND NOT EXISTS (SELECT 1 FROM old_grants g WHERE g.id=consent.id OR g.token=consent.token)`, name)
		if got != scope {
			t.Errorf("%s: got scope %q, want %q", name, got, scope)
		}
	}
	if querySingle[int](t, db, `
		SELECT count(*) FROM email_consent_history h JOIN old_grants g USING (id,user_id,topic,email)
		WHERE h.created_at IS NOT DISTINCT FROM g.created_at
		  AND h.legacy_token_hash=sha256(uuid_send(g.token))
		  AND source='legacy' AND wording_version='legacy' AND end_reason='migration'`) != 8 {
		t.Fatal("upgrade lost historical consent or unsubscribe fingerprints")
	}
}
