package databases

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"fmt"
	"regexp"
	"sort"
	"strconv"
)

// Embedded, versioned SQL migrations. The schema is part of the binary; the
// runtime never mutates it. Operators apply migrations explicitly through
// `api-server migrate up` (see backend/scripts/migrate.sh).
//
//go:embed migrations/*.sql
var migrationsFS embed.FS

const migrationsDir = "migrations"

// Migration is one versioned, immutable migration file.
type Migration struct {
	Version  int64
	Name     string
	Filename string
	SQL      string
	Checksum string
}

var migrationFilenamePattern = regexp.MustCompile(`^([0-9]{4,})_([a-z][a-z0-9_]*)\.sql$`)

// loadMigrations reads and validates the migrations embedded in the binary.
func loadMigrations() ([]Migration, error) {
	entries, err := migrationsFS.ReadDir(migrationsDir)
	if err != nil {
		return nil, fmt.Errorf("read embedded migrations: %w", err)
	}
	migrations := make([]Migration, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		matches := migrationFilenamePattern.FindStringSubmatch(entry.Name())
		if matches == nil {
			return nil, fmt.Errorf("invalid migration filename %q: want NNNN_name.sql", entry.Name())
		}
		version, err := strconv.ParseInt(matches[1], 10, 64)
		if err != nil {
			return nil, fmt.Errorf("invalid migration version in %q: %w", entry.Name(), err)
		}
		data, err := migrationsFS.ReadFile(migrationsDir + "/" + entry.Name())
		if err != nil {
			return nil, fmt.Errorf("read migration %q: %w", entry.Name(), err)
		}
		migrations = append(migrations, Migration{
			Version:  version,
			Name:     matches[2],
			Filename: entry.Name(),
			SQL:      string(data),
			Checksum: checksumSQL(data),
		})
	}
	return validateMigrations(migrations)
}

// validateMigrations requires immutable, contiguous versions starting at 1 so
// the applied maximum fully describes the schema. It also recomputes each
// checksum from the exact SQL bytes, which is what the database rows record.
func validateMigrations(migrations []Migration) ([]Migration, error) {
	if len(migrations) == 0 {
		return nil, fmt.Errorf("no migrations found")
	}
	sorted := make([]Migration, len(migrations))
	copy(sorted, migrations)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].Version < sorted[j].Version })
	seen := make(map[int64]string, len(sorted))
	for i := range sorted {
		migration := &sorted[i]
		if migration.SQL == "" {
			return nil, fmt.Errorf("migration %d (%s) has no SQL", migration.Version, migration.Name)
		}
		if previous, duplicate := seen[migration.Version]; duplicate {
			return nil, fmt.Errorf("duplicate migration version %d: %s and %s", migration.Version, previous, migration.Filename)
		}
		seen[migration.Version] = migration.Filename
		migration.Checksum = checksumSQL([]byte(migration.SQL))
	}
	for i := range sorted {
		want := int64(i + 1)
		if sorted[i].Version != want {
			return nil, fmt.Errorf("migration versions must be contiguous from 1: expected version %d, found %d (%s)", want, sorted[i].Version, sorted[i].Filename)
		}
	}
	return sorted, nil
}

func checksumSQL(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func requiredVersion(migrations []Migration) int64 {
	if len(migrations) == 0 {
		return 0
	}
	return migrations[len(migrations)-1].Version
}
