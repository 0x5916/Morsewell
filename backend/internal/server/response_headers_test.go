package server

import (
	"fmt"
	"net/http/httptest"
	"testing"
	"time"

	"morsewell/internal/authlimits"
)

func TestResponseHeaders(t *testing.T) {
	db := authHTTPDB(t)
	user := authHTTPUser(t, db, true)
	engine := authHTTPRouter(t, db, authHTTPWork(t, nil, nil), authlimits.DefaultPolicy(), time.Now)
	routerV2Setup(engine, db)

	check := func(input authHTTPRequest, status int, cache string) *httptest.ResponseRecorder {
		t.Helper()
		r := authHTTPSend(engine, input)
		h := r.Header()
		referrer := "strict-origin-when-cross-origin"
		if input.path == "/v1/email/unsubscribe" {
			referrer = "no-referrer"
			if h.Get("Content-Security-Policy") == "" {
				t.Fatal("missing unsubscribe CSP")
			}
		}
		if r.Code != status || h.Get("Cache-Control") != cache || h.Get("X-Content-Type-Options") != "nosniff" || h.Get("Referrer-Policy") != referrer || h.Get("X-Robots-Tag") != "noindex, nofollow" {
			t.Fatalf("%s returned %d with headers %v", input.path, r.Code, h)
		}
		return r
	}
	login := check(authHTTPRequest{path: "/v1/auth/login", body: authHTTPLogin(user, "old-password")}, 200, "no-store")
	body := fmt.Sprintf(`{"refresh_token":%q}`, authHTTPTokenPair(t, login).RefreshToken)
	refresh := check(authHTTPRequest{path: "/v1/auth/refresh", body: body}, 200, "no-store")
	token := authHTTPTokenPair(t, refresh).AccessToken
	for _, path := range []string{"/v1/user/me", "/v1/settings/all", "/v1/training/snapshot", "/v2/training/snapshot"} {
		check(authHTTPRequest{method: "GET", path: path}, 401, "no-store")
		check(authHTTPRequest{method: "GET", path: path, token: token}, 200, "no-store")
	}
	check(authHTTPRequest{method: "GET", path: "/v1/email/unsubscribe"}, 400, "no-store")
	signup := authHTTPUser(t, db, false)
	check(authHTTPRequest{path: "/v1/auth/register", body: authHTTPRegister(signup)}, 200, "no-store")
	check(authHTTPRequest{path: "/v1/auth/register", body: "{"}, 400, "no-store")
	for _, path := range []string{"/v1/health", "/v1/forum/threads"} {
		check(authHTTPRequest{method: "GET", path: path}, 200, "")
	}
}
