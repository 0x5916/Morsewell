package databases

import (
	"reflect"
	"sync"
	"testing"

	"morsewell/internal/models"

	"gorm.io/gorm/schema"
)

// These assertions cover the GORM model definitions the application still
// uses; they are independent of the retired AutoMigrate startup path.

func TestTrainingHistoryOwnershipConstraints(t *testing.T) {
	for _, model := range []interface{}{&models.TrainingSession{}, &models.TrainingSyncState{}, &models.TrainingChange{}, &models.LearningEvidenceRecord{}, &models.LearningEvidenceSyncState{}, &models.LearningEvidenceChange{}} {
		t.Run(reflect.TypeOf(model).Elem().Name(), func(t *testing.T) {
			parsed, err := schema.Parse(model, &sync.Map{}, schema.NamingStrategy{})
			if err != nil {
				t.Fatal(err)
			}
			user := parsed.Relationships.Relations["User"]
			if user == nil || user.ParseConstraint() == nil || user.ParseConstraint().OnDelete != "CASCADE" {
				t.Fatal("history must be removed when its owning account is deleted")
			}
			if parsed.FieldsByDBName["deleted_at"] != nil {
				t.Fatal("immutable history must not inherit soft-delete filtering")
			}
			if _, ok := model.(*models.TrainingChange); ok {
				if len(parsed.PrimaryFields) != 2 || !parsed.FieldsByName["UserID"].PrimaryKey || !parsed.FieldsByName["Revision"].PrimaryKey || parsed.FieldsByName["Revision"].AutoIncrement {
					t.Fatal("feed revisions must form a composite account/revision identity")
				}
			}
		})
	}
}

func TestUserIdentityOwnershipConstraints(t *testing.T) {
	parsed, err := schema.Parse(&models.UserIdentity{}, &sync.Map{}, schema.NamingStrategy{})
	if err != nil {
		t.Fatal(err)
	}
	user := parsed.Relationships.Relations["User"]
	if user == nil || user.ParseConstraint() == nil || user.ParseConstraint().OnDelete != "CASCADE" {
		t.Fatal("external identities must belong to and cascade with their account")
	}
	for _, name := range []string{"UserID", "Provider", "Issuer", "Subject"} {
		if !parsed.FieldsByName[name].NotNull {
			t.Fatalf("identity %s must be required", name)
		}
	}
	indexes := parsed.ParseIndexes()
	seen := map[string]bool{}
	for _, index := range indexes {
		if index.Name == "idx_user_identities_issuer_subject" {
			if index.Class != "UNIQUE" || index.Where != "" || len(index.Fields) != 2 || index.Fields[0].DBName != "issuer" || index.Fields[1].DBName != "subject" {
				t.Fatal("issuer/subject must remain globally reserved after deletion")
			}
			seen[index.Name] = true
		}
		if index.Name == "idx_user_identities_active_provider" {
			if index.Class != "UNIQUE" || index.Where != "deleted_at IS NULL" || len(index.Fields) != 2 || index.Fields[0].DBName != "user_id" || index.Fields[1].DBName != "provider" {
				t.Fatal("accounts must have at most one active identity per provider")
			}
			seen[index.Name] = true
		}
	}
	if len(seen) != 2 || len(parsed.ParseCheckConstraints()) != 3 {
		t.Fatal("identity uniqueness and bounded string constraints are required")
	}
}
