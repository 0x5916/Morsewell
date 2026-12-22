package handlers

import (
	"errors"
	"net/http"

	"morsewell/internal/common"
	"morsewell/internal/models"
	"morsewell/internal/ownermail"
	"morsewell/internal/utils"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

type EmailPreferencesHandler struct{ DB *gorm.DB }

func privateMailDB(c *gin.Context, db *gorm.DB) *gorm.DB {
	c.Header("Cache-Control", "no-store")
	return utils.PrivateSQL(db.WithContext(c.Request.Context()))
}

// Registration records only submitted choices. Verification is still required
// at preview and delivery, including for non-authoritative Google addresses.
func registerEmailPreferences(tx *gorm.DB, u *models.User, prefs *common.EmailPreferencesInput, source string) error {
	if prefs == nil {
		return nil
	}
	if *prefs.Service {
		if err := grantEmail(tx, u, models.EmailService, source); err != nil {
			return err
		}
	}
	if *prefs.Learning {
		return grantEmail(tx, u, models.EmailLearning, source)
	}
	return nil
}

func grantEmail(tx *gorm.DB, u *models.User, topic, source string) error {
	return tx.Exec(`
		INSERT INTO email_consents (id,user_id,email,topic,token,source,wording_version,created_at)
		VALUES (?,?,?,?,?,?,'email-v1',clock_timestamp())
		ON CONFLICT (user_id,topic) DO NOTHING`, uuid.New(), u.ID, u.Email, topic, uuid.New(), source).Error
}

// Archive exactly the grants deleted by this statement. A replayed token
// matches no row, even if the same user has since renewed the same topic.
func withdrawEmail(db *gorm.DB, reason, predicate string, args ...any) error {
	return db.Exec(`
		WITH ended AS (DELETE FROM email_consents AS consent WHERE ? RETURNING *)
		INSERT INTO email_consent_history (id,user_id,email,topic,source,wording_version,created_at,end_reason)
		SELECT id,user_id,email,topic,source,wording_version,created_at,? FROM ended`, gorm.Expr(predicate, args...), reason).Error
}

func emailPreferences(tx *gorm.DB, u *models.User) (gin.H, error) {
	result := gin.H{"email": u.Email, "verified": u.EmailVerified, models.EmailService: false, models.EmailLearning: false}

	var scopes []string
	err := tx.Table("email_consents AS consent").Select(ownermail.ScopeSQL).
		Where("user_id=? AND email=?", u.ID, u.Email).Scan(&scopes).Error
	for _, scope := range scopes {
		switch scope {
		case models.EmailService, models.EmailLearning:
			result[scope] = true
		case "support", "product":
			result[models.EmailService] = true
			result["service_scope"] = scope
		}
	}
	return result, err
}

func (h EmailPreferencesHandler) Get(c *gin.Context) {
	prefs, err := emailPreferences(privateMailDB(c, h.DB), utils.MustGetUser(c))
	if err != nil {
		adminDBFailure(c)
		return
	}
	c.JSON(http.StatusOK, prefs)
}

func (h EmailPreferencesHandler) Update(c *gin.Context) {
	db := privateMailDB(c, h.DB)
	var input struct {
		Topic   string `json:"topic" binding:"required,oneof=service learning"`
		Email   string `json:"email" binding:"required,max=254"`
		Enabled *bool  `json:"enabled" binding:"required"`
	}
	if err := bindAuthJSON(c, &input); err != nil {
		respondAuthBindingError(c, err)
		return
	}
	var result gin.H
	err := utils.WithLockedUser(c.Request.Context(), db, utils.MustGetUser(c).ID, func(tx *gorm.DB, u *models.User) error {
		if input.Email != u.Email {
			return errAddressChanged
		}
		if *input.Enabled {
			if !u.EmailVerified {
				return errUnverified
			}
			// Only an explicit opt-in can replace an unusable grant. A valid
			// restricted grant keeps its scope, generation and unsubscribe links.
			if err := withdrawEmail(tx, "settings",
				"user_id=? AND topic=? AND (email<>? OR "+ownermail.ScopeSQL+"='none')",
				u.ID, input.Topic, u.Email); err != nil {
				return err
			}
			if err := grantEmail(tx, u, input.Topic, "settings"); err != nil {
				return err
			}
		} else if err := withdrawEmail(tx, "settings", "user_id=? AND topic=?", u.ID, input.Topic); err != nil {
			return err
		}
		var err error
		result, err = emailPreferences(tx, u)
		return err
	})
	switch {
	case errors.Is(err, errAddressChanged):
		c.JSON(409, common.NewErrorResponse("MAIL_ADDRESS_CHANGED", "Reload the account email"))
	case errors.Is(err, errUnverified):
		c.JSON(403, common.NewErrorResponse(common.ErrorCodeEmailNotVerified, "Verify the email address first"))
	case errors.Is(err, utils.ErrUserNotFound):
		c.JSON(401, common.NewErrorResponse(common.ErrorCodeUserNotFound, "Account unavailable"))
	case err != nil:
		adminDBFailure(c)
	default:
		c.JSON(200, result)
	}
}

var errAddressChanged = errors.New("address changed")
var errUnverified = errors.New("unverified address")
