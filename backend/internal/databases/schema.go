package databases

import (
	"context"
	"database/sql"
	"fmt"
	"regexp"
	"strings"
)

// The baseline parser only understands the statements the baseline uses:
// CREATE TABLE blocks (one column per 4-space-indented line, inline
// CONSTRAINT checks), CREATE [UNIQUE] INDEX, and
// ALTER TABLE ONLY <table> ADD CONSTRAINT.
//
// Name-only checks would accept a non-unique index or a foreign key with the
// wrong delete action under the expected name, so the safety-critical
// definitions (uniqueness, key columns, predicates, referenced table and
// delete action, check expressions) are compared as well.

var (
	createTablePattern    = regexp.MustCompile(`^CREATE TABLE ([A-Za-z_][A-Za-z0-9_]*) \($`)
	createIndexPattern    = regexp.MustCompile(`^CREATE (UNIQUE )?INDEX ([A-Za-z_][A-Za-z0-9_]*) ON ([A-Za-z_][A-Za-z0-9_]*) USING ([A-Za-z_][A-Za-z0-9_]*) \(([^)]*)\)(?: WHERE (.+))?;$`)
	alterTableOnlyPattern = regexp.MustCompile(`^ALTER TABLE ONLY ([A-Za-z_][A-Za-z0-9_]*)$`)
	addConstraintPattern  = regexp.MustCompile(`^ {4}ADD CONSTRAINT ([A-Za-z_][A-Za-z0-9_]*) (PRIMARY KEY|FOREIGN KEY|CHECK) (.*);$`)
	inlineConstraint      = regexp.MustCompile(`^CONSTRAINT ([A-Za-z_][A-Za-z0-9_]*) (.*)$`)
	columnNamePattern     = regexp.MustCompile(`^([A-Za-z_][A-Za-z0-9_]*) `)
	identifierPattern     = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
	primaryKeyPattern     = regexp.MustCompile(`^\(([^)]*)\)$`)
	foreignKeyPattern     = regexp.MustCompile(`^\(([^)]*)\) REFERENCES ([A-Za-z_][A-Za-z0-9_]*)\(([^)]*)\)(.*)$`)
	checkPattern          = regexp.MustCompile(`^\((.*)\)$`)
	deleteActionPattern   = regexp.MustCompile(`(?i)ON DELETE (NO ACTION|RESTRICT|CASCADE|SET NULL|SET DEFAULT)`)
)

// indexObject is the definition of an expected or present index.
type indexObject struct {
	Table     string
	Name      string
	Unique    bool
	Valid     bool
	Columns   []string
	Predicate string
}

// constraintObject is the definition of an expected or present table constraint.
type constraintObject struct {
	Table      string
	Name       string
	Kind       string // p (primary key), f (foreign key) or c (check)
	Columns    []string
	RefTable   string
	RefColumns []string
	OnDelete   string
	Check      string
}

// schemaObjects is the expected schema shape for catalog checks.
type schemaObjects struct {
	Tables        []string
	Columns       map[string][]string
	NotNull       map[string][]string
	Indexes       []indexObject
	Constraints   []constraintObject
	tablePosition map[string]int
}

// Keep adoption at the baseline. Startup and status also require the objects
// added by 0004, using PostgreSQL's catalog form of the two CHECK expressions.
func currentSchema(migrations []Migration) (schemaObjects, error) {
	s, err := parseBaselineSQL(migrations[0].SQL)
	if err != nil || requiredVersion(migrations) < 4 {
		return s, err
	}
	const history = "email_consent_history"
	s.Tables = append(s.Tables, history)
	s.NotNull = map[string][]string{
		history:          {"id", "user_id", "email", "topic", "source", "wording_version", "ended_at", "end_reason"},
		"email_consents": {"source", "wording_version"},
	}
	s.Columns[history] = append(s.NotNull[history], "legacy_token_hash", "created_at")
	s.Columns["email_consents"] = append(s.Columns["email_consents"], s.NotNull["email_consents"]...)
	s.Indexes = append(s.Indexes,
		indexObject{Table: history, Name: "idx_email_consent_history_user", Columns: []string{"user_id"}},
		indexObject{Table: history, Name: "idx_email_legacy_token", Columns: []string{"legacy_token_hash"},
			Unique: true, Predicate: "legacy_token_hash IS NOT NULL"},
	)
	s.Constraints = append(s.Constraints,
		constraintObject{Table: history, Name: "email_consent_history_pkey", Kind: "p", Columns: []string{"id"}},
		constraintObject{Table: history, Name: "email_consent_history_user_id_fkey", Kind: "f", Columns: []string{"user_id"},
			RefTable: "users", RefColumns: []string{"id"}, OnDelete: "CASCADE"},
		constraintObject{Table: "email_consents", Name: "email_consent_timestamp", Kind: "c",
			Check: "created_at IS NOT NULL OR source = 'migration'::text"},
		constraintObject{Table: "email_consents", Name: "valid_email_topic", Kind: "c",
			Check: "topic = ANY (ARRAY['service'::text, 'learning'::text])"},
	)
	return s, nil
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
			indented = strings.TrimSuffix(indented, ",")
			if matches := inlineConstraint.FindStringSubmatch(indented); matches != nil {
				constraint, err := parseConstraintClause(currentTable, matches[1], "CHECK", matches[2])
				if err != nil {
					return schemaObjects{}, fmt.Errorf("baseline line %d: %w", lineNumber+1, err)
				}
				objects.Constraints = append(objects.Constraints, constraint)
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
			matches := createIndexPattern.FindStringSubmatch(line)
			columns, err := parseColumnList(matches[5])
			if err != nil {
				return schemaObjects{}, fmt.Errorf("baseline line %d: %w", lineNumber+1, err)
			}
			objects.Indexes = append(objects.Indexes, indexObject{
				Table:     matches[3],
				Name:      matches[2],
				Unique:    matches[1] != "",
				Valid:     true,
				Columns:   columns,
				Predicate: strings.TrimSpace(matches[6]),
			})
		case alterTableOnlyPattern.MatchString(line):
			pendingAlterTable = alterTableOnlyPattern.FindStringSubmatch(line)[1]
		case addConstraintPattern.MatchString(line):
			if pendingAlterTable == "" {
				return schemaObjects{}, fmt.Errorf("baseline line %d: ADD CONSTRAINT without a preceding ALTER TABLE ONLY", lineNumber+1)
			}
			matches := addConstraintPattern.FindStringSubmatch(line)
			constraint, err := parseConstraintClause(pendingAlterTable, matches[1], matches[2], matches[3])
			if err != nil {
				return schemaObjects{}, fmt.Errorf("baseline line %d: %w", lineNumber+1, err)
			}
			objects.Constraints = append(objects.Constraints, constraint)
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

func parseConstraintClause(table, name, kind, clause string) (constraintObject, error) {
	constraint := constraintObject{Table: table, Name: name}
	switch kind {
	case "PRIMARY KEY":
		matches := primaryKeyPattern.FindStringSubmatch(strings.TrimSpace(clause))
		if matches == nil {
			return constraintObject{}, fmt.Errorf("cannot parse PRIMARY KEY %q", clause)
		}
		columns, err := parseColumnList(matches[1])
		if err != nil {
			return constraintObject{}, err
		}
		constraint.Kind = "p"
		constraint.Columns = columns
	case "FOREIGN KEY":
		matches := foreignKeyPattern.FindStringSubmatch(strings.TrimSpace(clause))
		if matches == nil {
			return constraintObject{}, fmt.Errorf("cannot parse FOREIGN KEY %q", clause)
		}
		columns, err := parseColumnList(matches[1])
		if err != nil {
			return constraintObject{}, err
		}
		refColumns, err := parseColumnList(matches[3])
		if err != nil {
			return constraintObject{}, err
		}
		constraint.Kind = "f"
		constraint.Columns = columns
		constraint.RefTable = matches[2]
		constraint.RefColumns = refColumns
		constraint.OnDelete = "NO ACTION"
		if action := deleteActionPattern.FindStringSubmatch(matches[4]); action != nil {
			constraint.OnDelete = strings.ToUpper(action[1])
		}
	case "CHECK":
		clause = strings.TrimSpace(clause)
		if strings.HasPrefix(clause, "CHECK ") {
			clause = strings.TrimSpace(strings.TrimPrefix(clause, "CHECK "))
		}
		matches := checkPattern.FindStringSubmatch(clause)
		if matches == nil {
			return constraintObject{}, fmt.Errorf("cannot parse CHECK %q", clause)
		}
		constraint.Kind = "c"
		constraint.Check = normalizeSQL(matches[1])
	default:
		return constraintObject{}, fmt.Errorf("unsupported constraint kind %q", kind)
	}
	return constraint, nil
}

func parseColumnList(list string) ([]string, error) {
	parts := strings.Split(list, ",")
	columns := make([]string, 0, len(parts))
	for _, part := range parts {
		fields := strings.Fields(strings.TrimSpace(part))
		if len(fields) == 0 {
			return nil, fmt.Errorf("empty column in %q", list)
		}
		column := strings.Trim(fields[0], `"`)
		if !identifierPattern.MatchString(column) {
			return nil, fmt.Errorf("unsupported column expression %q in %q", fields[0], list)
		}
		columns = append(columns, column)
	}
	return columns, nil
}

// normalizeSQL compares parsed expressions without depending on PostgreSQL's
// pretty-printed parentheses or whitespace.
func normalizeSQL(value string) string {
	var builder strings.Builder
	for _, char := range strings.ToLower(value) {
		switch char {
		case ' ', '\t', '\n', '\r', '(', ')', '"':
			continue
		default:
			builder.WriteRune(char)
		}
	}
	return builder.String()
}

// catalogQueryer is the query surface shared by *sql.DB and *sql.Conn, so
// invariant checks can reuse the migration connection while it holds the
// advisory lock.
type catalogQueryer interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

// checkSchemaInvariants compares the expected objects with the connected
// database's catalogs. It reports every missing or unsafe definition and
// tolerates extra legacy objects (older installations may still carry artifacts
// the normalisation migration removes).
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
			if _, ok := columns[column]; !ok {
				problems = append(problems, fmt.Sprintf("missing column %q.%q", table, column))
			}
		}
		for _, column := range expected.NotNull[table] {
			if nullable, ok := columns[column]; ok && nullable {
				problems = append(problems, fmt.Sprintf("column %q.%q must be NOT NULL", table, column))
			}
		}
	}

	presentIndexes, err := readCatalogIndexes(ctx, db)
	if err != nil {
		return err
	}
	for _, index := range expected.Indexes {
		present, exists := presentIndexes[index.Name]
		if !exists {
			problems = append(problems, fmt.Sprintf("missing index %q", index.Name))
			continue
		}
		if present.Table != index.Table {
			problems = append(problems, fmt.Sprintf("index %q belongs to table %q, not %q", index.Name, present.Table, index.Table))
		}
		if !present.Valid {
			problems = append(problems, fmt.Sprintf("index %q is not valid", index.Name))
		}
		if index.Unique && !present.Unique {
			problems = append(problems, fmt.Sprintf("index %q must be unique", index.Name))
		}
		if !index.Unique && present.Unique {
			problems = append(problems, fmt.Sprintf("index %q must not be unique", index.Name))
		}
		if !sameColumns(index.Columns, present.Columns) {
			problems = append(problems, fmt.Sprintf("index %q is on (%s), not (%s)", index.Name, strings.Join(present.Columns, ", "), strings.Join(index.Columns, ", ")))
		}
		if normalizeSQL(index.Predicate) != normalizeSQL(present.Predicate) {
			problems = append(problems, fmt.Sprintf("index %q has predicate %q, not %q", index.Name, present.Predicate, index.Predicate))
		}
	}

	presentConstraints, err := readCatalogConstraints(ctx, db)
	if err != nil {
		return err
	}
	for _, constraint := range expected.Constraints {
		present, exists := presentConstraints[constraint.Table][constraint.Name]
		if !exists {
			problems = append(problems, fmt.Sprintf("missing constraint %q on table %q", constraint.Name, constraint.Table))
			continue
		}
		if present.Kind != constraint.Kind {
			problems = append(problems, fmt.Sprintf("constraint %q on %q has kind %q, not %q", constraint.Name, constraint.Table, present.Kind, constraint.Kind))
			continue
		}
		switch constraint.Kind {
		case "p":
			if !sameColumns(constraint.Columns, present.Columns) {
				problems = append(problems, fmt.Sprintf("primary key %q is on (%s), not (%s)", constraint.Name, strings.Join(present.Columns, ", "), strings.Join(constraint.Columns, ", ")))
			}
		case "f":
			if !sameColumns(constraint.Columns, present.Columns) {
				problems = append(problems, fmt.Sprintf("foreign key %q is on (%s), not (%s)", constraint.Name, strings.Join(present.Columns, ", "), strings.Join(constraint.Columns, ", ")))
			}
			if present.RefTable != constraint.RefTable {
				problems = append(problems, fmt.Sprintf("foreign key %q references %q, not %q", constraint.Name, present.RefTable, constraint.RefTable))
			}
			if !sameColumns(constraint.RefColumns, present.RefColumns) {
				problems = append(problems, fmt.Sprintf("foreign key %q references (%s), not (%s)", constraint.Name, strings.Join(present.RefColumns, ", "), strings.Join(constraint.RefColumns, ", ")))
			}
			if present.OnDelete != constraint.OnDelete {
				problems = append(problems, fmt.Sprintf("foreign key %q deletes with %s, not %s", constraint.Name, present.OnDelete, constraint.OnDelete))
			}
		case "c":
			if normalizeSQL(constraint.Check) != normalizeSQL(present.Check) {
				problems = append(problems, fmt.Sprintf("check constraint %q has expression %q, not %q", constraint.Name, present.Check, constraint.Check))
			}
		}
	}

	if len(problems) > 0 {
		return fmt.Errorf("schema invariants failed: %s", strings.Join(problems, "; "))
	}
	return nil
}

func sameColumns(want, got []string) bool {
	if len(want) != len(got) {
		return false
	}
	for index := range want {
		if want[index] != got[index] {
			return false
		}
	}
	return true
}

// Each table maps its column names to whether the column allows NULL.
func readCatalogColumns(ctx context.Context, db catalogQueryer) (map[string]map[string]bool, error) {
	rows, err := db.QueryContext(ctx, `
		SELECT table_name, column_name, is_nullable = 'YES'
		FROM information_schema.columns
		WHERE table_schema = 'public'`)
	if err != nil {
		return nil, fmt.Errorf("read schema columns: %w", err)
	}
	defer func() { _ = rows.Close() }()
	present := make(map[string]map[string]bool)
	for rows.Next() {
		var table, column string
		var nullable bool
		if err := rows.Scan(&table, &column, &nullable); err != nil {
			return nil, fmt.Errorf("scan schema column: %w", err)
		}
		if present[table] == nil {
			present[table] = make(map[string]bool)
		}
		present[table][column] = nullable
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read schema columns: %w", err)
	}
	return present, nil
}

func readCatalogIndexes(ctx context.Context, db catalogQueryer) (map[string]indexObject, error) {
	rows, err := db.QueryContext(ctx, `
		SELECT t.relname, c.relname, i.indisunique, i.indisvalid,
		       COALESCE(pg_get_expr(i.indpred, i.indrelid), ''),
		       COALESCE(a.attname, '')
		FROM pg_index AS i
		JOIN pg_class AS c ON c.oid = i.indexrelid
		JOIN pg_class AS t ON t.oid = i.indrelid
		JOIN pg_namespace AS n ON n.oid = t.relnamespace
		LEFT JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) ON true
		LEFT JOIN pg_attribute AS a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
		WHERE n.nspname = 'public'
		ORDER BY c.relname, k.ord`)
	if err != nil {
		return nil, fmt.Errorf("read schema indexes: %w", err)
	}
	defer func() { _ = rows.Close() }()
	present := make(map[string]indexObject)
	for rows.Next() {
		var table, index, predicate, column string
		var unique, valid bool
		if err := rows.Scan(&table, &index, &unique, &valid, &predicate, &column); err != nil {
			return nil, fmt.Errorf("scan schema index: %w", err)
		}
		entry, exists := present[index]
		if !exists {
			entry = indexObject{Table: table, Name: index, Unique: unique, Valid: valid, Predicate: predicate}
		}
		if column != "" {
			entry.Columns = append(entry.Columns, column)
		}
		present[index] = entry
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read schema indexes: %w", err)
	}
	return present, nil
}

func readCatalogConstraints(ctx context.Context, db catalogQueryer) (map[string]map[string]constraintObject, error) {
	rows, err := db.QueryContext(ctx, `
		SELECT t.relname, con.conname, con.contype::text,
		       COALESCE(rt.relname, ''),
		       COALESCE(pg_get_expr(con.conbin, con.conrelid), ''),
		       COALESCE(con.confdeltype::text, ''),
		       COALESCE(a.attname, ''),
		       COALESCE(ra.attname, '')
		FROM pg_constraint AS con
		JOIN pg_class AS t ON t.oid = con.conrelid
		JOIN pg_namespace AS n ON n.oid = t.relnamespace
		LEFT JOIN pg_class AS rt ON rt.oid = con.confrelid
		LEFT JOIN LATERAL generate_subscripts(con.conkey, 1) AS k(i) ON true
		LEFT JOIN pg_attribute AS a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[k.i]
		LEFT JOIN pg_attribute AS ra ON ra.attrelid = con.confrelid AND ra.attnum = con.confkey[k.i]
		WHERE n.nspname = 'public'
		ORDER BY t.relname, con.conname, k.i`)
	if err != nil {
		return nil, fmt.Errorf("read schema constraints: %w", err)
	}
	defer func() { _ = rows.Close() }()
	present := make(map[string]map[string]constraintObject)
	for rows.Next() {
		var table, name, kind, refTable, check, deleteCode, column, refColumn string
		if err := rows.Scan(&table, &name, &kind, &refTable, &check, &deleteCode, &column, &refColumn); err != nil {
			return nil, fmt.Errorf("scan schema constraint: %w", err)
		}
		if present[table] == nil {
			present[table] = make(map[string]constraintObject)
		}
		entry, exists := present[table][name]
		if !exists {
			entry = constraintObject{Table: table, Name: name, Kind: kind, RefTable: refTable, Check: check, OnDelete: deleteAction(deleteCode)}
		}
		if column != "" {
			entry.Columns = append(entry.Columns, column)
		}
		if refColumn != "" {
			entry.RefColumns = append(entry.RefColumns, refColumn)
		}
		present[table][name] = entry
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read schema constraints: %w", err)
	}
	return present, nil
}

func deleteAction(code string) string {
	switch strings.TrimSpace(code) {
	case "c":
		return "CASCADE"
	case "n":
		return "SET NULL"
	case "d":
		return "SET DEFAULT"
	case "r":
		return "RESTRICT"
	default:
		return "NO ACTION"
	}
}
