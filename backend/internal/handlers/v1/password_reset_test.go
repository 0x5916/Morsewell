package handlers

import (
	"fmt"
	"testing"
	"time"

	"morsewell/internal/common"
)

func TestPasswordReset(t *testing.T) {
	db, user, work := sessionTestSetup(t)
	sent := make(chan string, 3)
	h := &AuthHandler{
		DB: db, Passwords: work,
		GenerateCode: func() (string, error) { return "012345", nil },
		SendEmail:    func(email, code string) error { sent <- email + code; return nil },
	}
	request := func(email string) {
		emailResponse(t, emailRequest(h.RequestPasswordReset, user, fmt.Sprintf(`{"email":%q}`, email)), 200, "If eligible, you will receive a reset code")
	}
	request("unknown@example.invalid")
	request(user.Email)
	if err := db.Model(&user).Update("email_verified", true).Error; err != nil {
		t.Fatal(err)
	}
	sessionTestToken(t, db, user)
	sessionTestToken(t, db, user)
	reset := func(code string, status int, message string) {
		body := fmt.Sprintf(`{"email":%q,"code":%q,"new_password":"replacement"}`, user.Email, code)
		emailResponse(t, emailRequest(h.ResetPassword, user, body), status, message)
	}
	emailTestOTP(t, db, user, "012345")
	reset("012345", 400, common.ErrorCodeVerificationCodeInvalid)
	request(user.Email)
	request(user.Email)
	select {
	case delivery := <-sent:
		if delivery != user.Email+"012345" {
			t.Fatal(delivery)
		}
	case <-time.After(time.Second):
		t.Fatal("missing delivery")
	}
	reset("999999", 400, common.ErrorCodeVerificationCodeInvalid)
	sessionState(t, db, user, user.Password, 2)
	reset("012345", 200, "Password reset")
	sessionState(t, db, user, "replacement-hash", 0)
	reset("012345", 400, common.ErrorCodeVerificationCodeInvalid)
}

func TestPasswordResetBudget(t *testing.T) {
	db, user, work := sessionTestSetup(t)
	if err := db.Model(&user).Update("email_verified", true).Error; err != nil {
		t.Fatal(err)
	}
	h := &AuthHandler{DB: db, Passwords: work}
	emailTestOTP(t, db, user, resetPrefix+"123456")
	for i := 1; i <= 6; i++ {
		code := "000000"
		if i == 6 {
			code = "123456"
		}
		res := emailRequest(h.ResetPassword, user, fmt.Sprintf(`{"email":%q,"code":%q,"new_password":"replacement"}`, user.Email, code))
		if i < 5 {
			emailResponse(t, res, 400, common.ErrorCodeVerificationCodeInvalid)
		} else {
			emailResponse(t, res, 429, common.ErrorCodeVerificationAttemptsExceeded)
		}
	}
	sessionState(t, db, user, user.Password, 0)
}

func TestEmailLoginPrefersVerifiedOwner(t *testing.T) {
	db, other, work := sessionTestSetup(t)
	owner := postgresTestUser(t, db, other.Email)
	if err := db.Model(&owner).Update("email_verified", true).Error; err != nil {
		t.Fatal(err)
	}
	h := &AuthHandler{DB: db, Passwords: work}
	response := emailRequest(h.Login, other, fmt.Sprintf(`{"identifier":%q,"password":"password"}`, owner.Email))
	if response.Code != 200 {
		t.Fatal(response.Body)
	}
	sessionState(t, db, other, other.Password, 0)
	sessionState(t, db, owner, owner.Password, 1)
}

func TestPasswordChangeInvalidatesReset(t *testing.T) {
	db, user, work := sessionTestSetup(t)
	if err := db.Model(&user).Update("email_verified", true).Error; err != nil {
		t.Fatal(err)
	}
	otp := emailTestOTP(t, db, user, resetPrefix+"123456")
	h := &AuthHandler{DB: db, Passwords: work, Now: func() time.Time { return otp.ExpiredAt }}
	body := fmt.Sprintf(`{"email":%q,"code":"123456","new_password":"replacement"}`, user.Email)
	emailResponse(t, emailRequest(h.ResetPassword, user, body), 400, common.ErrorCodeVerificationCodeExpired)
	h.Now = nil
	emailResponse(t, emailRequest((&UserHandler{DB: db, Passwords: work}).UpdatePassword, user, passwordBody), 200, "Password updated")
	emailResponse(t, emailRequest(h.ResetPassword, user, body), 400, common.ErrorCodeVerificationCodeInvalid)
	sessionState(t, db, user, "new-password-hash", 0)
}
