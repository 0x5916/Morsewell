package handlers

import (
	"errors"
	"log/slog"
	"strings"

	"morsewell/internal/common"
	"morsewell/internal/models"
	"morsewell/internal/utils"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// Verification inputs accept only six digits, so the two proofs cannot be interchanged.
const resetPrefix = "reset:"

type passwordReset struct{ email, hash string }

// Recheck eligibility under the account lock. A nil reset means email verification.
func (r *passwordReset) checkAccount(tx *gorm.DB, user *models.User) error {
	if r == nil {
		return checkUnverifiedEmail(tx, user)
	}
	if !user.EmailVerified || user.Email != r.email || user.Password == "" {
		return invalidVerification()
	}
	return nil
}

func (h *AuthHandler) resetOwner(c *gin.Context, email string) (uuid.UUID, error) {
	var user models.User
	err := utils.PrivateSQL(h.DB).WithContext(c.Request.Context()).Select("id").Where("email = ? AND email_verified AND password <> ''", email).Take(&user).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return uuid.Nil, invalidVerification()
	}
	return user.ID, err
}

func (h *AuthHandler) RequestPasswordReset(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	var input common.UpdateEmailInput
	if err := bindAuthJSON(c, &input); err != nil {
		respondAuthBindingError(c, err)
		return
	}
	id, err := h.resetOwner(c, input.Email)
	if err == nil {
		var otp models.EmailOTP
		otp, err = h.issueCode(c.Request.Context(), id, &passwordReset{email: input.Email})
		if err == nil {
			// Keep provider latency and delivery status out of the public response.
			go h.deliverReset(otp)
		}
	}
	var failure *emailFailure
	if err != nil && (!errors.As(err, &failure) || failure.status >= 500) {
		slog.Error("Reset issuance failed", "err", err)
	}
	c.JSON(200, common.MessageResponse{Message: "If eligible, you will receive a reset code"})
}

func (h *AuthHandler) deliverReset(otp models.EmailOTP) {
	send := h.SendEmail
	if send == nil {
		send = utils.SendPasswordResetEmail
	}
	if err := send(otp.Email, strings.TrimPrefix(otp.Code, resetPrefix)); err != nil {
		slog.Error("Reset email delivery failed")
		if err := cleanupIssuedVerification(h.DB, *otp.UserID, otp.ID); err != nil {
			slog.Error("Reset cleanup failed", "err", err)
		}
	}
}

func (h *AuthHandler) ResetPassword(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	var input common.ResetPasswordInput
	if err := bindAuthJSON(c, &input); err != nil {
		respondAuthBindingError(c, err)
		return
	}
	work, ok := reservePasswordWork(c, h.Passwords)
	if !ok {
		return
	}
	defer work.Close()
	hash, err := work.Hash(input.NewPassword)
	work.Close()
	if authCanceled(c, err) {
		return
	}
	if err != nil {
		c.JSON(500, common.NewErrorResponse(common.ErrorCodePasswordHashFailed, "Failed to hash password"))
		return
	}
	id, err := h.resetOwner(c, input.Email)
	if err == nil {
		err = h.consumeCode(c.Request.Context(), id, resetPrefix+input.Code, nil, &passwordReset{email: input.Email, hash: hash})
	}
	// Keep account-specific refusals indistinguishable, including expiry and
	// exhaustion. Source quotas and password capacity are enforced separately.
	var refusal *emailFailure
	if errors.As(err, &refusal) && refusal.status < 500 {
		err = invalidVerification()
	}
	if err != nil {
		respondEmailFailure(c, err, common.ErrorCodeDatabaseFailure, "Database failure")
		return
	}
	c.JSON(200, common.MessageResponse{Message: "Password reset"})
}
