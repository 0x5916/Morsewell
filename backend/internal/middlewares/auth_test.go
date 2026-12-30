package middlewares

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"morsewell/internal/configs"
	"morsewell/internal/utils"

	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
)

func TestAuthRequiredTokenClaimsAndAlgorithm(t *testing.T) {
	previousSecret := configs.App.JWTSecret
	configs.App.JWTSecret = []byte(strings.Repeat("auth-middleware-key", 2))
	mode := gin.Mode()
	gin.SetMode(gin.TestMode)
	t.Cleanup(func() {
		configs.App.JWTSecret = previousSecret
		gin.SetMode(mode)
	})

	engine := gin.New()
	engine.GET("/protected", AuthRequired(), func(c *gin.Context) {
		c.Status(http.StatusOK)
	})

	userID := uuid.New()
	now := time.Now()
	sign := func(method jwt.SigningMethod, claims jwt.RegisteredClaims) string {
		t.Helper()
		signed, err := jwt.NewWithClaims(method, claims).SignedString(configs.App.JWTSecret)
		if err != nil {
			t.Fatal(err)
		}
		return signed
	}
	valid, err := utils.GenerateAccessToken(userID, now)
	if err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name   string
		token  string
		status int
	}{
		{"valid access token", valid, http.StatusOK},
		{
			"wrong algorithm HS512",
			sign(jwt.SigningMethodHS512, jwt.RegisteredClaims{
				Subject:   userID.String(),
				Issuer:    "opencw/.net",
				ExpiresAt: jwt.NewNumericDate(now.Add(time.Minute)),
			}),
			http.StatusUnauthorized,
		},
		{
			"missing expiration",
			sign(jwt.SigningMethodHS256, jwt.RegisteredClaims{
				Subject: userID.String(),
				Issuer:  "opencw/.net",
			}),
			http.StatusUnauthorized,
		},
		{
			"wrong issuer",
			sign(jwt.SigningMethodHS256, jwt.RegisteredClaims{
				Subject:   userID.String(),
				Issuer:    "morsewell/google-link",
				ExpiresAt: jwt.NewNumericDate(now.Add(time.Minute)),
			}),
			http.StatusUnauthorized,
		},
		{
			"missing issuer",
			sign(jwt.SigningMethodHS256, jwt.RegisteredClaims{
				Subject:   userID.String(),
				ExpiresAt: jwt.NewNumericDate(now.Add(time.Minute)),
			}),
			http.StatusUnauthorized,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/protected", nil)
			req.Header.Set("Authorization", "Bearer "+tc.token)
			rec := httptest.NewRecorder()
			engine.ServeHTTP(rec, req)
			if rec.Code != tc.status {
				t.Fatalf("status = %d, want %d (%s)", rec.Code, tc.status, rec.Body.String())
			}
		})
	}
}
