package databases

import (
	"context"
	"database/sql"
	"fmt"
	"regexp"
	"strings"
)

// Schema invariants are derived from the embedded baseline SQL so the
// migrations remain the single source of truth. The parser intentionally
// understands only the small, controlled set of statements the baseline uses:
// CREATE TABLE blocks (one column per 4-space-indented line, inline
// CONSTRAINT checks), CREATE [UNIQUE] INDEX, and
// ALTER TABLE ONLY <table> ADD CONSTRAINT.

var (
	createTablePattern    = regexp.MustCompile(`^CREATE TABLE ([A-Za-z_][A-Za-z0-9_]*) \($`)
	createIndexPattern    = regexp.MustCompile(`^CREATE (?:UNIQUE )?INDEX ([A-Za-z_][A-Za-z0-9_]*) ON `)
	alterTableOnlyPattern = regexp.MustCompile(`^ALTER TABLE ONLY ([A-Za-z_][A-Za-z0-9_]*)$`)
	addConstraintPattern  = regexp.MustCompile(`^ {4}ADD CONSTRAINT ([A-Za-z_][A-Za-z0-9_]*) `)
	inlineConstraint      = regexp.MustCompile(`^CONSTRAINT ([A-Za-z_][A-Za-z0-9_]*) `)
	columnNamePattern     = regexp.MustCompile(`^([A-Za-z_][A-Za-z0-9_]*) `)
)

// constraintObject names a table constraint the baseline expects.
type constraintObject struct {
	Table string
	Name  string
}

// schemaObjects is the expected schema shape derived from a baseline SQL file.
type schemaObjects struct {
	Tables        []string
	Columns       map[string][]string
	Indexes       []string
	Constraints   []constraintObject
	tablePosition map[string]int
}

// parseBaselineSQL extracts the expected tables, columns, indexes and
// constraints from the baseline migration. Unknown statement shapes are
// rejected so format drift cannot silently weaken verification.
func parseBaselineSQL(baseline string) (schemaObjects, error) {
	objects := schemaObjects{
		Columns:       make(map[string][]string),
		tablePosition: make(map[string]int),
	}
	lines := strings.Split(baseline, "\n")

	var currentTable string
	var pendingAlterTable string
	for lineNumber, raw := range lines {
		line := strings.TrimRight(raw, "\r")
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "--") {
			continue
		}
		if currentTable != "" {
			if line == ");" {
				currentTable = ""
				continue
			}
			indented := strings.TrimLeft(line, " ")
			if len(line)-len(indented) != 4 {
				return schemaObjects{}, fmt.Errorf("baseline line %d: expected 4-space indented column or constraint in table %q, got %q", lineNumber+1, currentTable, line)
			}
			if matches := inlineConstraint.FindStringSubmatch(indented); matches != nil {
				objects.Constraints = append(objects.Constraints, constraintObject{Table: currentTable, Name: matches[1]})
				continue
			}
			if matches := columnNamePattern.FindStringSubmatch(indented); matches != nil {
				objects.Columns[currentTable] = append(objects.Columns[currentTable], matches[1])
				continue
			}
			return schemaObjects{}, fmt.Errorf("baseline line %d: cannot parse column in table %q: %q", lineNumber+1, currentTable, indented)
		}
		switch {
		case createTablePattern.MatchString(line):
			name := createTablePattern.FindStringSubmatch(line)[1]
			if _, duplicate := objects.Columns[name]; duplicate {
				return schemaObjects{}, fmt.Errorf("baseline line %d: duplicate table %q", lineNumber+1, name)
			}
			objects.Tables = append(objects.Tables, name)
			objects.tablePosition[name] = len(objects.Tables) - 1
			objects.Columns[name] = nil
			currentTable = name
		case createIndexPattern.MatchString(line):
			objects.Indexes = append(objects.Indexes, createIndexPattern.FindStringSubmatch(line)[1])
		case alterTableOnlyPattern.MatchString(line):
			pendingAlterTable = alterTableOnlyPattern.FindStringSubmatch(line)[1]
		case addConstraintPattern.MatchString(line):
			if pendingAlterTable == "" {
				return schemaObjects{}, fmt.Errorf("baseline line %d: ADD CONSTRAINT without a preceding ALTER TABLE ONLY", lineNumber+1)
			}
			objects.Constraints = append(objects.Constraints, constraintObject{Table: pendingAlterTable, Name: addConstraintPattern.FindStringSubmatch(line)[1]})
			pendingAlterTable = ""
		default:
			return schemaObjects{}, fmt.Errorf("baseline line %d: unrecognized statement %q", lineNumber+1, line)
		}
	}
	if currentTable != "" {
		return schemaObjects{}, fmt.Errorf("baseline: unterminated CREATE TABLE %q", currentTable)
	}
	if len(objects.Tables) == 0 {
		return schemaObjects{}, fmt.Errorf("baseline: no tables found")
	}
	return objects, nil
}

// catalogQueryer is the query surface shared by *sql.DB and *sql.Conn, so
// invariant checks can reuse the migration connection while it holds the
// advisory lock.
type catalogQueryer interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

// checkSchemaInvariants compares the expected objects with the connected
// database's catalogs. It reports every missing object by name and tolerates
// extra legacy objects (older installations may still carry artifacts the
// normalisation migration removes).
func checkSchemaInvariants(ctx context.Context, db catalogQueryer, expected schemaObjects) error {
	presentColumns, err := readCatalogColumns(ctx, db)
	if err != nil {
		return err
	}
	problems := make([]string, 0)
	for _, table := range expected.Tables {
		columns, exists := presentColumns[table]
		if !exists {
			problems = append(problems, fmt.Sprintf("missing table %q", table))
			continue
		}
		for _, column := range expected.Columns[table] {
			if !columns[column] {
				problems = append(problems, fmt.Sprintf("missing column %q.%q", table, column))
			}
		}
	}

	presentIndexes, err := readCatalogIndexes(ctx, db)
	if err != nil {
		return err
	}
	for _, index := range expected.Indexes {
		if !presentIndexes[index] {
			problems = append(problems, fmt.Sprintf("missing index %q", index))
		}
	}

	presentConstraints, err := readCatalogConstraints(ctx, db)
	if err != nil {
		return err
	}
	for _, constraint := range expected.Constraints {
		if !presentConstraints[constraint.Table][constraint.Name] {
			problems = append(problems, fmt.Sprintf("missing constraint %q on table %q", constraint.Name, constraint.Table))
		}
	}

	if len(problems) > 0 {
		return fmt.Errorf("schema invariants failed: %s", strings.Join(problems, "; "))
	}
	return nil
}

func readCatalogColumns(ctx context.Context, db catalogQueryer) (map[string]map[string]bool, error) {
	rows, err := db.QueryContext(ctx, `
		SELECT table_name, column_name
		FROM information_schema.columns
		WHERE table_schema = 'public'`)
	if err != nil {
		return nil, fmt.Errorf("read schema columns: %w", err)
	}
	defer func() { _ = rows.Close() }()
	present := make(map[string]map[string]bool)
	for rows.Next() {
		var table, column string
		if err := rows.Scan(&table, &column); err != nil {
			return nil, fmt.Errorf("scan schema column: %w", err)
		}
		if present[table] == nil {
			present[table] = make(map[string]bool)
		}
		present[table][column] = true
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read schema columns: %w", err)
	}
	return present, nil
}

func readCatalogIndexes(ctx context.Context, db catalogQueryer) (map[string]bool, error) {
	rows, err := db.QueryContext(ctx, `
		SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`)
	if err != nil {
		return nil, fmt.Errorf("read schema indexes: %w", err)
	}
	defer func() { _ = rows.Close() }()
	present := make(map[string]bool)
	for rows.Next() {
		var index string
		if err := rows.Scan(&index); err != nil {
			return nil, fmt.Errorf("scan schema index: %w", err)
		}
		present[index] = true
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read schema indexes: %w", err)
	}
	return present, nil
}

func readCatalogConstraints(ctx context.Context, db catalogQueryer) (map[string]map[string]bool, error) {
	rows, err := db.QueryContext(ctx, `
		SELECT table_class.relname, constraint_row.conname
		FROM pg_constraint AS constraint_row
		JOIN pg_class AS table_class ON table_class.oid = constraint_row.conrelid
		JOIN pg_namespace AS table_namespace ON table_namespace.oid = table_class.relnamespace
		WHERE table_namespace.nspname = 'public'`)
	if err != nil {
		return nil, fmt.Errorf("read schema constraints: %w", err)
	}
	defer func() { _ = rows.Close() }()
	present := make(map[string]map[string]bool)
	for rows.Next() {
		var table, constraint string
		if err := rows.Scan(&table, &constraint); err != nil {
			return nil, fmt.Errorf("scan schema constraint: %w", err)
		}
		if present[table] == nil {
			present[table] = make(map[string]bool)
		}
		present[table][constraint] = true
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read schema constraints: %w", err)
	}
	return present, nil
}
