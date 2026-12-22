package handlers

import (
	"fmt"
	"testing"

	"morsewell/internal/models"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

func TestUnsubscribeAccountLockOrders(t *testing.T) {
	for _, link := range []string{"current", "historical"} {
		for _, order := range []string{"settings-first", "unsubscribe-first", "replace-stale-first"} {
			t.Run(link+"/"+order, func(t *testing.T) {
				db := postgresTestDB(t)
				u := postgresTestUser(t, db, "")
				if err := db.Model(&u).Update("email_verified", true).Error; err != nil {
					t.Fatal(err)
				}
				grant := models.EmailConsent{ID: uuid.New(), UserID: u.ID, Email: u.Email, Topic: "service",
					Token: uuid.New(), Source: "settings", WordingVersion: "email-v1"}
				if order == "replace-stale-first" {
					grant.Email = "old@example.invalid"
				}
				token := grant.Token
				if link == "historical" {
					grant.Source, grant.WordingVersion = "migration", "legacy"
					token = uuid.New()
					if err := db.Exec(`INSERT INTO email_consent_history
						(id,user_id,email,topic,source,wording_version,end_reason,legacy_token_hash)
						VALUES(gen_random_uuid(),?,?,'support','legacy','legacy','migration',sha256(uuid_send(?::uuid)))`,
						u.ID, grant.Email, token).Error; err != nil {
						t.Fatal(err)
					}
				}
				if err := db.Create(&grant).Error; err != nil {
					t.Fatal(err)
				}

				h := EmailPreferencesHandler{DB: db}
				settings := func(c *gin.Context) {
					c.Request.Method = "PUT"
					h.Update(c)
				}
				unsubscribe := func(c *gin.Context) {
					c.Request.URL.RawQuery = "token=" + token.String()
					c.Request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
					h.Unsubscribe(c)
				}
				first, second := settings, unsubscribe
				a, b := fmt.Sprintf(`{"email":%q,"topic":"service","enabled":true}`, u.Email), "List-Unsubscribe=One-Click"
				if order == "unsubscribe-first" {
					first, second, a, b = second, first, b, a
				}
				locked, release := emailLockGate(t, db)
				one := emailAsync(first, u, a)
				emailAwait(t, locked)
				two := emailAsync(second, u, b)
				emailWaitForLock(t, db)
				release()
				if r1, r2 := emailResult(t, one), emailResult(t, two); r1.Code != 200 || r2.Code != 200 {
					t.Fatalf("responses: %d, %d", r1.Code, r2.Code)
				}

				var reason string
				if err := db.Table("email_consent_history").Select("end_reason").Where("id=?", grant.ID).Scan(&reason).Error; err != nil {
					t.Fatal(err)
				}
				want := "unsubscribe"
				if order == "replace-stale-first" {
					want = "settings"
				}
				if reason != want {
					t.Fatalf("original grant ended by %q, want %q", reason, want)
				}
				var active []models.EmailConsent
				if err := db.Where("user_id=?", u.ID).Find(&active).Error; err != nil {
					t.Fatal(err)
				}
				if order == "settings-first" {
					if len(active) != 0 {
						t.Fatal("unsubscribe did not remove the original grant")
					}
				} else if len(active) != 1 || active[0].ID == grant.ID || active[0].Token == grant.Token ||
					active[0].Source != "settings" || active[0].Email != u.Email || active[0].Topic != "service" {
					t.Fatal("expected a fresh service grant for the current address")
				}
			})
		}
	}
}
