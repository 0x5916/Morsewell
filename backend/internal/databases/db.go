package databases

import (
	"fmt"
	"log/slog"

	"morsewell/internal/configs"

	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

var DB *gorm.DB

// Connect opens the runtime connection and configures its pool. It never
// mutates schema: migrations are explicit CLI operations and the server only
// verifies compatibility before serving.
func Connect() error {
	db, err := gorm.Open(postgres.Open(DSNForRuntime()), &gorm.Config{TranslateError: true, PrepareStmt: true})
	if err != nil {
		return fmt.Errorf("connect to database: %w", err)
	}

	sqlDB, err := db.DB()
	if err != nil {
		return fmt.Errorf("get underlying database connection: %w", err)
	}

	sqlDB.SetMaxOpenConns(configs.App.DBMaxOpenConns)
	sqlDB.SetMaxIdleConns(configs.App.DBMaxIdleConns)
	sqlDB.SetConnMaxLifetime(configs.App.DBConnMaxLifetime)
	sqlDB.SetConnMaxIdleTime(configs.App.DBConnMaxIdleTime)
	DB = db

	slog.Info("Database connected successfully")
	return nil
}
