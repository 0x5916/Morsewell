package handlers

import (
	"errors"
	"log/slog"
	"net/http"
	"time"

	"morsewell/internal/common"
	"morsewell/internal/configs"
	"morsewell/internal/googleauth"
	"morsewell/internal/models"
	"morsewell/internal/utils"

	"github.com/gin-gonic/gin"
	"github.com/gin-gonic/gin/binding"
	"gorm.io/gorm"
)

type emailChangeInput struct {
	common.EmailInput
	CurrentEmail string `binding:"required"`
}

func (h *GoogleAuthHandler) EmailChallenge(c *gin.Context) {
	var input common.EmailInput
	if err := bindAuthJSON(c, &input); err != nil {
		respondAuthBindingError(c, err)
		return
	}
	user := utils.MustGetUser(c)
	if user.Password != "" {
		h.respondError(c, utils.ErrCredentialsChanged)
		return
	}
	challenge, err := googleauth.NewEmailChallenge(configs.App.JWTSecret, user.ID, user.Email, input.Email, user.UpdatedAt, time.Now())
	if err != nil {
		h.respondError(c, errGoogleTokenIssue)
		return
	}
	c.JSON(http.StatusOK, gin.H{"challenge": challenge, "nonce": googleauth.LinkNonce(challenge)})
}

func (h *GoogleAuthHandler) UpdateEmail(c *gin.Context) {
	fields, ok := accountFields(c)
	if !ok {
		return
	}
	input := emailChangeInput{EmailInput: common.EmailInput{Email: fields["email"]}, CurrentEmail: fields["current_email"]}
	if err := binding.Validator.ValidateStruct(input); err != nil {
		respondAuthBindingError(c, err)
		return
	}
	delete(fields, "current_email")
	delete(fields, "email")
	proof := h.reauthenticate(c, fields, input.Email)
	if proof == nil {
		return
	}
	snapshot := utils.MustGetUser(c)
	id, email := snapshot.ID, input.Email
	var previous string
	err := withLockedEmailUser(c.Request.Context(), h.DB, id, func(tx *gorm.DB, user *models.User) error {
		if err := proof.checkLocked(tx, user); err != nil {
			return err
		}
		if user.Email != input.CurrentEmail || user.Email != snapshot.Email || (proof.subject != "" && !user.UpdatedAt.Equal(snapshot.UpdatedAt)) {
			return emailRejected(http.StatusConflict, "MAIL_ADDRESS_CHANGED", "Reload the account email")
		}
		if user.EmailVerified {
			previous = user.Email
		}
		if user.Email == email {
			return emailRejected(http.StatusBadRequest, common.ErrorCodeEmailUnchanged, "New email must be different from current email")
		}
		if err := checkEmailOwner(tx, user, email); err != nil {
			return err
		}
		update := tx.Model(&models.User{}).Where("id = ?", id).
			Updates(map[string]any{"email": email, "email_verified": false})
		if update.Error != nil {
			return update.Error
		}
		if update.RowsAffected != 1 {
			return gorm.ErrRecordNotFound
		}
		if err := tx.Where("user_id=?", id).Delete(&models.EmailConsent{}).Error; err != nil {
			return err
		}
		return invalidatePendingVerifications(tx, id)
	})

	if errors.Is(err, utils.ErrCredentialsChanged) || errors.Is(err, googleauth.ErrInvalidCredential) {
		h.respondError(c, err)
		return
	}
	if errors.Is(err, gorm.ErrDuplicatedKey) {
		err = emailRejected(http.StatusConflict, common.ErrorCodeEmailAlreadyInUse, "Email already in use")
	}
	if err != nil {
		respondEmailFailure(c, err, common.ErrorCodeInternalServerError, "Failed to update email")
		return
	}
	if previous != "" && h.NotifyEmailChange != nil {
		if err := h.NotifyEmailChange(previous); err != nil {
			slog.Error("Email change notification failed")
		}
	}
	c.JSON(http.StatusOK, common.MessageResponse{Message: "Email updated"})
}
