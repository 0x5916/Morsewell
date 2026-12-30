package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strings"

	"morsewell/internal/configs"
	"morsewell/internal/databases"
	handlers "morsewell/internal/handlers/v1"
	"morsewell/internal/server"
	"morsewell/internal/utils"

	"github.com/gin-gonic/gin"
	"github.com/joho/godotenv"
)

const usageText = `Morsewell API server and schema tooling.

Usage:
  api-server [serve]                 verify the schema, then serve HTTP
  api-server verify [--dsn <DSN>]    verify the runtime schema and exit
  api-server migrate status [--dsn <DSN>]
                                     print database_version, required_version, pending
  api-server migrate up [--dsn <DSN>]
                                     apply pending migrations transactionally
  api-server migrate adopt --yes [--dsn <DSN>]
                                     register an existing pre-history database, then migrate

The --dsn override is for tooling/tests. Without it, the connection is built
from DB_* (migrate also honours DB_MIGRATION_USER/DB_MIGRATION_PASSWORD).
Migrations are never run implicitly by the server.
`

func main() {
	args := os.Args[1:]
	if len(args) == 0 {
		serve()
		return
	}
	switch args[0] {
	case "serve":
		if len(args) != 1 {
			fmt.Fprintf(os.Stderr, "serve takes no arguments\n\n%s", usageText)
			os.Exit(2)
		}
		serve()
	case "migrate":
		os.Exit(runMigrate(args[1:]))
	case "verify":
		os.Exit(runVerify(args[1:]))
	case "-h", "--help", "help":
		fmt.Print(usageText)
		os.Exit(0)
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q\n\n%s", args[0], usageText)
		os.Exit(2)
	}
}

func serve() {
	if err := loadEnvironment(os.Getenv("GIN_MODE"), ".env"); err != nil {
		slog.Error("Failed to load environment variables", "err", err)
		os.Exit(1)
	}
	configs.Load()
	if err := databases.Connect(); err != nil {
		slog.Error("Failed to initialize database", "err", err)
		os.Exit(1)
	}
	if err := databases.VerifySchema(context.Background(), databases.DSNForRuntime(), databases.VerifyOptions{}); err != nil {
		slog.Error("Database schema verification failed; refusing to serve", "err", err)
		os.Exit(1)
	}

	r := gin.New()
	_ = r.SetTrustedProxies(nil)
	r.Use(gin.LoggerWithConfig(gin.LoggerConfig{SkipPaths: []string{handlers.UnsubscribePath}}), gin.Recovery())

	if err := utils.RegisterCustomValidators(); err != nil {
		slog.Error("Failed to register custom validators", "err", err)
		os.Exit(1)
	}

	if !configs.App.IsRelease() {
		slog.Warn("App is not in production mode. Set GIN_MODE=release for production")
	}

	server.CORSSetup(r)
	server.RouterV1Setup(r)
	server.RouterV2Setup(r)

	// Profiling endpoints in development only. In production (GIN_MODE=release, which the
	// image sets) they would be an unauthenticated CPU-burn and heap-dump surface reachable
	// through the reverse proxy, and nothing in the deployment needs them.
	if !configs.App.IsRelease() {
		server.PprofSetup(r)
	}

	srv := &http.Server{
		Addr:                ":" + configs.App.Port,
		Handler:             r,
		ReadTimeout:         configs.App.ReadTimeout,
		ReadHeaderTimeout:   configs.App.ReadHeaderTimeout,
		WriteTimeout:        configs.App.WriteTimeout,
		IdleTimeout:         configs.App.IdleTimeout,
		MaxHeaderValueCount: http.DefaultMaxHeaderValueCount,
	}

	server.GracefulShutdown(srv)
}

func runMigrate(args []string) int {
	if len(args) == 0 {
		fmt.Fprintf(os.Stderr, "migrate requires a subcommand: status, up or adopt\n\n%s", usageText)
		return 2
	}
	subcommand, rest := args[0], args[1:]
	switch subcommand {
	case "status":
		return migrateStatus(rest)
	case "up":
		return migrateUp(rest)
	case "adopt":
		return migrateAdopt(rest)
	case "-h", "--help":
		fmt.Print(usageText)
		return 0
	default:
		fmt.Fprintf(os.Stderr, "unknown migrate subcommand %q (want status, up or adopt)\n\n%s", subcommand, usageText)
		return 2
	}
}

func migrateStatus(args []string) int {
	flags, err := parseDSNFlags(args)
	if err != nil {
		fmt.Fprintf(os.Stderr, "migrate status: %v\n\n%s", err, usageText)
		return 2
	}
	resolved, err := resolveMigrationDSN(flags)
	if err != nil {
		fmt.Fprintf(os.Stderr, "migrate status: %v\n", err)
		return 1
	}
	status, err := databases.SchemaStatus(context.Background(), resolved.dsn)
	if err != nil {
		fmt.Fprintf(os.Stderr, "migrate status: %v\n", err)
		return 1
	}
	for _, line := range status.Lines() {
		fmt.Println(line)
	}
	if err := status.Err(); err != nil {
		fmt.Fprintf(os.Stderr, "migrate status: database is not ready: %v\n", err)
		return 1
	}
	return 0
}

func migrateUp(args []string) int {
	flags, err := parseDSNFlags(args)
	if err != nil {
		fmt.Fprintf(os.Stderr, "migrate up: %v\n\n%s", err, usageText)
		return 2
	}
	resolved, err := resolveMigrationDSN(flags)
	if err != nil {
		fmt.Fprintf(os.Stderr, "migrate up: %v\n", err)
		return 1
	}
	if err := databases.ApplyMigrations(context.Background(), resolved.dsn, databases.ApplyOptions{RuntimeRole: resolved.runtimeRole}); err != nil {
		fmt.Fprintf(os.Stderr, "migrate up failed: %v\n", err)
		return 1
	}
	// Applying the embedded migrations is not enough: prove the live database
	// ended at the exact required version with intact history and invariants.
	status, err := databases.SchemaStatus(context.Background(), resolved.dsn)
	if err != nil {
		fmt.Fprintf(os.Stderr, "migrate up: cannot verify the final schema state: %v\n", err)
		return 1
	}
	if status.DatabaseVersion != status.RequiredVersion || status.Err() != nil {
		fmt.Fprintf(os.Stderr, "migrate up: database did not reach the required schema state: version %d, required %d", status.DatabaseVersion, status.RequiredVersion)
		if err := status.Err(); err != nil {
			fmt.Fprintf(os.Stderr, ": %v", err)
		}
		fmt.Fprintln(os.Stderr)
		return 1
	}
	fmt.Printf("current_version=%d\n", status.DatabaseVersion)
	return 0
}

func migrateAdopt(args []string) int {
	flags, err := parseAdoptFlags(args)
	if err != nil {
		fmt.Fprintf(os.Stderr, "migrate adopt: %v\n\n%s", err, usageText)
		return 2
	}
	if !flags.yes {
		fmt.Fprintln(os.Stderr, "migrate adopt: refusing to adopt without explicit confirmation: rerun with --yes")
		return 1
	}
	resolved, err := resolveMigrationDSN(flags.commonFlags)
	if err != nil {
		fmt.Fprintf(os.Stderr, "migrate adopt: %v\n", err)
		return 1
	}
	if err := databases.Adopt(context.Background(), resolved.dsn, databases.AdoptOptions{Confirmed: flags.yes, RuntimeRole: resolved.runtimeRole}); err != nil {
		fmt.Fprintf(os.Stderr, "migrate adopt failed: %v\n", err)
		return 1
	}
	status, err := databases.SchemaStatus(context.Background(), resolved.dsn)
	if err != nil {
		fmt.Fprintf(os.Stderr, "migrate adopt: cannot verify the final schema state: %v\n", err)
		return 1
	}
	if status.DatabaseVersion != status.RequiredVersion || status.Err() != nil {
		fmt.Fprintf(os.Stderr, "migrate adopt: database did not reach the required schema state: version %d, required %d", status.DatabaseVersion, status.RequiredVersion)
		if err := status.Err(); err != nil {
			fmt.Fprintf(os.Stderr, ": %v", err)
		}
		fmt.Fprintln(os.Stderr)
		return 1
	}
	fmt.Printf("current_version=%d\n", status.DatabaseVersion)
	return 0
}

func runVerify(args []string) int {
	flags, err := parseDSNFlags(args)
	if err != nil {
		fmt.Fprintf(os.Stderr, "verify: %v\n\n%s", err, usageText)
		return 2
	}
	dsn, err := resolveRuntimeDSN(flags)
	if err != nil {
		fmt.Fprintf(os.Stderr, "verify: %v\n", err)
		return 1
	}
	if err := databases.VerifySchema(context.Background(), dsn, databases.VerifyOptions{}); err != nil {
		fmt.Fprintf(os.Stderr, "schema verification failed: %v\n", err)
		return 1
	}
	fmt.Println("schema verification passed")
	return 0
}

// dsnFlags holds the optional --dsn override shared by tooling subcommands.
type dsnFlags struct {
	dsn    string
	dsnSet bool
}

func parseDSNFlags(args []string) (dsnFlags, error) {
	var flags dsnFlags
	for index := 0; index < len(args); index++ {
		argument := args[index]
		switch {
		case argument == "--dsn":
			if index+1 >= len(args) {
				return flags, errors.New("--dsn requires a value")
			}
			index++
			flags.dsn = args[index]
			flags.dsnSet = true
		case strings.HasPrefix(argument, "--dsn="):
			flags.dsn = strings.TrimPrefix(argument, "--dsn=")
			flags.dsnSet = true
		default:
			return flags, fmt.Errorf("unknown argument %q", argument)
		}
	}
	if flags.dsnSet && strings.TrimSpace(flags.dsn) == "" {
		return flags, errors.New("--dsn must not be empty")
	}
	return flags, nil
}

type adoptFlags struct {
	commonFlags dsnFlags
	yes         bool
}

func parseAdoptFlags(args []string) (adoptFlags, error) {
	var flags adoptFlags
	remaining := make([]string, 0, len(args))
	for _, argument := range args {
		if argument == "--yes" {
			flags.yes = true
			continue
		}
		remaining = append(remaining, argument)
	}
	common, err := parseDSNFlags(remaining)
	if err != nil {
		return flags, err
	}
	flags.commonFlags = common
	return flags, nil
}

// resolvedDSN is a connection string plus the roles needed for grants.
type resolvedDSN struct {
	dsn         string
	runtimeRole string
}

func resolveMigrationDSN(flags dsnFlags) (resolvedDSN, error) {
	if flags.dsnSet {
		fmt.Fprintln(os.Stderr, "using --dsn database connection override; runtime role is unknown so least-privilege grants are skipped")
		return resolvedDSN{dsn: flags.dsn}, nil
	}
	if err := loadEnvironment(os.Getenv("GIN_MODE"), ".env"); err != nil {
		return resolvedDSN{}, err
	}
	connection, err := databases.DSNForMigration()
	if err != nil {
		return resolvedDSN{}, err
	}
	if connection.Fallback {
		slog.Info("DB_MIGRATION_USER/DB_MIGRATION_PASSWORD are not both set; using application credentials", "role", connection.Role)
	} else {
		slog.Info("Using migration credentials", "role", connection.Role)
	}
	resolved := resolvedDSN{dsn: connection.DSN}
	if runtimeUser := strings.TrimSpace(os.Getenv("DB_USER")); runtimeUser != "" && runtimeUser != connection.Role {
		resolved.runtimeRole = runtimeUser
	}
	return resolved, nil
}

func resolveRuntimeDSN(flags dsnFlags) (string, error) {
	if flags.dsnSet {
		return flags.dsn, nil
	}
	if err := loadEnvironment(os.Getenv("GIN_MODE"), ".env"); err != nil {
		return "", err
	}
	return databases.DSNForRuntimeFromEnv()
}

func loadEnvironment(mode, filename string) error {
	if mode == "release" {
		return nil
	}
	if err := godotenv.Load(filename); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}
