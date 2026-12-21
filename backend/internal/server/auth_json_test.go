package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"morsewell/internal/common"
	handlers "morsewell/internal/handlers/v1"
	"morsewell/internal/models"
	"morsewell/internal/utils"
)

func TestAuthBodyCapRegisteredRoutes(t *testing.T) {
	db := authHTTPDB(t)
	user := authHTTPUser(t, db, true)
	token, err := utils.GenerateAccessToken(user.ID, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	var workers atomic.Int32
	work := authHTTPWork(t, func(string) (string, error) { workers.Add(1); return "unused", nil },
		func(string, string) (bool, error) { workers.Add(1); return true, nil })
	engine := authHTTPRouter(t, db, work, authHTTPPolicy(), time.Now)
	for _, route := range []struct{ method, path string }{
		{"POST", "/v1/auth/register"}, {"POST", "/v1/auth/login"}, {"POST", "/v1/auth/refresh"}, {"POST", "/v1/auth/logout"},
		{"POST", "/v1/auth/verify-email"}, {"PUT", "/v1/user/password"}, {"PUT", "/v1/user/email"}, {"PUT", "/v1/user/callsign"},
	} {
		t.Run(route.path, func(t *testing.T) {
			for _, unknown := range []bool{false, true} {
				body := `{"ignored":"` + strings.Repeat("x", int(handlers.AuthJSONMaxBytes)) + `"}`
				request := httptest.NewRequest(route.method, route.path, strings.NewReader(body))
				request.RemoteAddr = "198.51.100.77:1234"
				request.Header.Set("Authorization", "Bearer "+token)
				request.Header.Set("Content-Type", "application/json")
				if unknown {
					request.ContentLength = -1
					request.TransferEncoding = []string{"chunked"}
				}
				response := httptest.NewRecorder()
				engine.ServeHTTP(response, request)
				authHTTPError(t, response, 413, common.ErrorCodeRequestBodyTooLarge)
				if response.Header().Get("Cache-Control") != "no-store" {
					t.Fatal("oversize response missing no-store")
				}
			}
		})
	}
	var actual models.User
	if err := db.Take(&actual, "id = ?", user.ID).Error; err != nil || actual.Password != user.Password || actual.Email != user.Email || actual.EmailVerified {
		t.Fatalf("oversize mutation: %v", err)
	}
	var sessions, otps int64
	if err := db.Model(&models.RefreshToken{}).Where("user_id = ?", user.ID).Count(&sessions).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&models.EmailOTP{}).Where("user_id = ?", user.ID).Count(&otps).Error; err != nil || sessions != 0 || otps != 0 || workers.Load() != 0 {
		t.Fatalf("oversize side effects sessions=%d OTP=%d work=%d err=%v", sessions, otps, workers.Load(), err)
	}
}

func TestAuthBodyCapExactAndQuotaPrecedence(t *testing.T) {
	work := authHTTPWork(t, nil, nil)
	first, err := work.Acquire(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer first.Close()
	second, err := work.Acquire(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer second.Close()
	policy := authHTTPPolicy()
	policy.LoginLimit, policy.RegistrationLimit = 1, 1
	engine := authHTTPRouter(t, nil, work, policy, time.Now)
	valid := `{"identifier":"ordinary","password":"ordinary-password"}`
	exact := valid + strings.Repeat(" ", int(handlers.AuthJSONMaxBytes)-len(valid))
	// Exact-limit bodies reach password admission. A nil database would panic
	// if capacity refusal or quota precedence allowed an account lookup.
	authHTTPError(t, authHTTPSend(engine, authHTTPRequest{path: "/v1/auth/login", body: exact}), 503, common.ErrorCodeAuthCapacityExceeded)
	oversize := exact + " "
	authHTTPError(t, authHTTPSend(engine, authHTTPRequest{path: "/v1/auth/login", body: oversize}), http.StatusTooManyRequests, common.ErrorCodeAuthRateLimited)
	authHTTPError(t, authHTTPSend(engine, authHTTPRequest{path: "/v1/auth/register", body: oversize}), 413, common.ErrorCodeRequestBodyTooLarge)
	authHTTPError(t, authHTTPSend(engine, authHTTPRequest{path: "/v1/auth/register", body: oversize}), http.StatusTooManyRequests, common.ErrorCodeAuthRateLimited)
}

func TestCompleteWriteLimits(t *testing.T) {
	db := authHTTPDB(t)
	user := authHTTPUser(t, db, true)
	token, err := utils.GenerateAccessToken(user.ID, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	engine := authHTTPRouter(t, db, authHTTPWork(t, nil, nil), authHTTPPolicy(), time.Now)
	routerV2Setup(engine, db)
	send := func(method, path, body string, chunked bool) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		if chunked {
			req.ContentLength = -1
			req.TransferEncoding = []string{"chunked"}
		}
		res := httptest.NewRecorder()
		engine.ServeHTTP(res, req)
		return res
	}
	const threads = "/v1/forum/threads"
	const forumLimit = common.ForumJSONMaxBytes
	if res := send("POST", threads, strings.Repeat(" ", forumLimit+1), true); res.Code != 403 {
		t.Fatal(res.Code)
	}
	if err := db.Model(&user).Update("email_verified", true).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Unscoped().Where("user_id = ?", user.ID).Delete(&models.ForumThread{}) })
	for _, route := range []struct {
		method, path string
		limit        int
	}{
		{"POST", "/v1/settings/cw", common.SmallJSONMaxBytes}, {"POST", "/v1/settings/page", common.SmallJSONMaxBytes}, {"PUT", "/v1/cw/progress", common.SmallJSONMaxBytes},
		{"PUT", "/v1/training/settings", common.SmallJSONMaxBytes}, {"PUT", "/v2/training/settings", common.SmallJSONMaxBytes},
		{"POST", "/v1/training/events/batch", common.TrainingV2MaxPayloadBytes}, {"POST", "/v2/training/events/batch", common.TrainingV2MaxPayloadBytes},
		{"POST", threads, forumLimit},
	} {
		t.Run(route.path, func(t *testing.T) {
			code := common.ErrorCodeRequestBodyTooLarge
			if route.limit == common.TrainingV2MaxPayloadBytes {
				code = common.ErrorCodeTrainingPayloadTooLarge
			}
			exact := "{}" + strings.Repeat(" ", route.limit-2)
			if res := send(route.method, route.path, exact, true); res.Code != 400 {
				t.Fatal(res.Code)
			}
			for _, chunked := range []bool{true, false} {
				authHTTPError(t, send(route.method, route.path, exact+" ", chunked), 413, code)
			}
		})
	}
	body := `{"category":"help","title":"Test","body":"` + strings.Repeat(`\ud83d\ude80`, 10000) + `"}`
	body += strings.Repeat(" ", forumLimit-len(body))
	if res := send("POST", threads, body, true); res.Code != 201 {
		t.Fatal(res.Code)
	}
	var thread models.ForumThread
	if err := db.Take(&thread, "user_id = ?", user.ID).Error; err != nil {
		t.Fatal(err)
	}
	authHTTPError(t, send("POST", threads+"/"+thread.ID.String()+"/replies", body+" ", true), 413, common.ErrorCodeRequestBodyTooLarge)
}
