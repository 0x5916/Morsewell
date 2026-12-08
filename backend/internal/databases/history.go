package databases

import (
	"errors"
	"fmt"
	"strings"
)

// appliedMigration is one row of applied migration history.
type appliedMigration struct {
	Version  int64
	Name     string
	Checksum string
}

// Status is the read-only migration status of a database, as reported by
// `migrate status`. Zero DatabaseVersion means no migrations have been applied.
type Status struct {
	DatabaseVersion int64
	RequiredVersion int64
	Pending         []int64
	Problems        []string
}

// Lines returns the machine-readable status lines in the required order.
func (s Status) Lines() [3]string {
	databaseVersion := "none"
	if s.DatabaseVersion > 0 {
		databaseVersion = fmt.Sprintf("%d", s.DatabaseVersion)
	}
	pending := "none"
	if len(s.Pending) > 0 {
		parts := make([]string, 0, len(s.Pending))
		for _, version := range s.Pending {
			parts = append(parts, fmt.Sprintf("%d", version))
		}
		pending = strings.Join(parts, ",")
	}
	return [3]string{
		"database_version=" + databaseVersion,
		"required_version=" + fmt.Sprintf("%d", s.RequiredVersion),
		"pending=" + pending,
	}
}

// Err reports why the database is not ready to serve, or nil when it is.
func (s Status) Err() error {
	if len(s.Problems) == 0 {
		return nil
	}
	return errors.New(strings.Join(s.Problems, "; "))
}

// appliedRowProblems verifies the rows that are already recorded: every
// version must exist in this binary and its checksum must match the embedded
// file. It deliberately says nothing about pending versions so it is safe for
// a fresh (empty) history before the first `migrate up`.
func appliedRowProblems(applied []appliedMigration, migrations []Migration) []string {
	required := requiredVersion(migrations)
	embedded := make(map[int64]Migration, len(migrations))
	for _, migration := range migrations {
		embedded[migration.Version] = migration
	}
	problems := make([]string, 0)
	for _, row := range applied {
		migration, known := embedded[row.Version]
		if !known {
			if row.Version > required {
				problems = append(problems, fmt.Sprintf("database schema version %d is newer than this build supports (%d)", row.Version, required))
			} else {
				problems = append(problems, fmt.Sprintf("database has migration version %d which this build does not contain", row.Version))
			}
			continue
		}
		if row.Checksum != migration.Checksum {
			problems = append(problems, fmt.Sprintf("migration %d (%s) checksum mismatch: database was migrated with a different revision of the file", migration.Version, migration.Name))
		}
	}
	return problems
}

// historyProblems validates applied history against the binary's migrations.
// It returns actionable one-line problems in a deterministic order.
func historyProblems(applied []appliedMigration, migrations []Migration) []string {
	required := requiredVersion(migrations)
	appliedVersions := make(map[int64]bool, len(applied))
	problems := appliedRowProblems(applied, migrations)
	var maxApplied int64
	for _, row := range applied {
		appliedVersions[row.Version] = true
		if row.Version > maxApplied {
			maxApplied = row.Version
		}
	}
	if len(applied) == 0 {
		problems = append(problems, fmt.Sprintf("database schema version 0 is older than required %d; run scripts/migrate.sh up", required))
		return problems
	}
	if maxApplied < required {
		problems = append(problems, fmt.Sprintf("database schema version %d is older than required %d; run scripts/migrate.sh up", maxApplied, required))
	}
	// Intermediate gaps only matter when the database is not ahead of the
	// binary; a newer database is explained by the newer-version problem above.
	if maxApplied <= required {
		for _, migration := range migrations {
			if migration.Version <= maxApplied && !appliedVersions[migration.Version] {
				problems = append(problems, fmt.Sprintf("migration %d (%s) is missing from schema_migrations; run scripts/migrate.sh up", migration.Version, migration.Name))
			}
		}
	}
	return problems
}
