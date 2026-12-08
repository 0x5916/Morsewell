package databases

import (
	"strings"
	"testing"
)

func TestParseBaselineSQL(t *testing.T) {
	migrations, err := loadMigrations()
	if err != nil {
		t.Fatal(err)
	}
	objects, err := parseBaselineSQL(migrations[0].SQL)
	if err != nil {
		t.Fatal(err)
	}
	if len(objects.Tables) != 20 {
		t.Fatalf("baseline tables = %d, want 20: %v", len(objects.Tables), objects.Tables)
	}
	for _, table := range []string{"users", "lesson_progress", "training_sessions", "schema_migrations"} {
		if _, exists := objects.Columns[table]; exists != (table != "schema_migrations") {
			t.Fatalf("table %q presence = %v", table, exists)
		}
	}
	userColumns := strings.Join(objects.Columns["users"], ",")
	for _, column := range []string{"id", "created_at", "deleted_at", "call_sign", "username", "email", "email_verified", "password"} {
		if !strings.Contains(userColumns, column) {
			t.Fatalf("users columns %q missing %q", userColumns, column)
		}
	}
	foundIndex := false
	for _, index := range objects.Indexes {
		if index.Name == "idx_users_verified_email" {
			foundIndex = true
			if !index.Unique || index.Table != "users" || strings.Join(index.Columns, ",") != "email" ||
				!strings.Contains(index.Predicate, "email_verified") {
				t.Fatalf("unexpected idx_users_verified_email definition: %+v", index)
			}
		}
	}
	if !foundIndex {
		t.Fatalf("indexes missing idx_users_verified_email: %+v", objects.Indexes)
	}
	foundConstraint := false
	for _, constraint := range objects.Constraints {
		if constraint.Table == "user_identities" && constraint.Name == "chk_user_identity_provider" {
			foundConstraint = true
			if constraint.Kind != "c" || !strings.Contains(constraint.Check, "octet_length") {
				t.Fatalf("unexpected chk_user_identity_provider definition: %+v", constraint)
			}
		}
	}
	if !foundConstraint {
		t.Fatalf("constraints missing chk_user_identity_provider on user_identities: %v", objects.Constraints)
	}
	if len(objects.Indexes) == 0 || len(objects.Constraints) == 0 {
		t.Fatalf("baseline parser found indexes=%d constraints=%d", len(objects.Indexes), len(objects.Constraints))
	}
	// Parsing twice is deterministic.
	again, err := parseBaselineSQL(migrations[0].SQL)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(again.Tables, ",") != strings.Join(objects.Tables, ",") || len(again.Indexes) != len(objects.Indexes) || len(again.Constraints) != len(objects.Constraints) {
		t.Fatal("baseline parsing is not deterministic")
	}
}

func TestParseBaselineSQLRecordsDefinitions(t *testing.T) {
	migrations, err := loadMigrations()
	if err != nil {
		t.Fatal(err)
	}
	objects, err := parseBaselineSQL(migrations[0].SQL)
	if err != nil {
		t.Fatal(err)
	}
	var foreignKey *constraintObject
	var primaryKey *constraintObject
	for index := range objects.Constraints {
		constraint := &objects.Constraints[index]
		switch constraint.Name {
		case "fk_forum_replies_parent":
			foreignKey = constraint
		case "learning_evidence_changes_pkey":
			primaryKey = constraint
		}
	}
	if foreignKey == nil {
		t.Fatal("baseline parser did not record fk_forum_replies_parent")
	}
	if foreignKey.Kind != "f" || foreignKey.RefTable != "forum_replies" || foreignKey.OnDelete != "SET NULL" {
		t.Fatalf("unexpected foreign key definition: %+v", foreignKey)
	}
	if strings.Join(foreignKey.Columns, ",") != "parent_id" || strings.Join(foreignKey.RefColumns, ",") != "id" {
		t.Fatalf("unexpected foreign key columns: %+v", foreignKey)
	}
	if primaryKey == nil || primaryKey.Kind != "p" || strings.Join(primaryKey.Columns, ",") != "user_id,revision" {
		t.Fatalf("unexpected primary key definition: %+v", primaryKey)
	}
	if normalizeSQL("((a = true) AND (b IS NULL))") != normalizeSQL("a = true AND b is null") {
		t.Fatal("normalizeSQL must ignore parentheses, whitespace and case")
	}
}

func TestParseBaselineSQLRejectsUnknownStatements(t *testing.T) {
	for _, tc := range []struct {
		name     string
		baseline string
		want     string
	}{
		{"unknown statement", "CREATE TABLE users (\n    id uuid NOT NULL\n);\nDROP TABLE users;\n", "unrecognized statement"},
		{"unterminated table", "CREATE TABLE users (\n    id uuid NOT NULL\n", "unterminated CREATE TABLE"},
		{"bad indent", "CREATE TABLE users (\n  id uuid NOT NULL\n);\n", "4-space indented"},
		{"duplicate table", "CREATE TABLE users (\n    id uuid NOT NULL\n);\nCREATE TABLE users (\n    id uuid NOT NULL\n);\n", "duplicate table"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := parseBaselineSQL(tc.baseline); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("parseBaselineSQL error = %v, want containing %q", err, tc.want)
			}
		})
	}
}

func TestRoleNameValidation(t *testing.T) {
	for _, valid := range []string{"morsewell", "app_runtime", "_internal", "a1"} {
		if !roleNamePattern.MatchString(valid) {
			t.Fatalf("role %q should be accepted", valid)
		}
	}
	for _, invalid := range []string{"", "1app", "app-runtime", `app"role`, "app role", "app;drop"} {
		if roleNamePattern.MatchString(invalid) {
			t.Fatalf("role %q should be rejected", invalid)
		}
	}
}
