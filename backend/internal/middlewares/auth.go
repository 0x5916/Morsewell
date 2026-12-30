package middlewares

import (
	"log/slog"
	"net/http"
	"strings"

	"morsewell/internal/common"
	"morsewell/internal/configs"

	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
)

func AuthRequired() gin.HandlerFunc {
	return func(c *gin.Context) {
		authHeader := c.GetHeader("Authorization")
		if authHeader == "" {
			slog.Warn("Auth required: missing header", "ip", c.ClientIP(), "path", c.Request.URL.Path)
			c.JSON(http.StatusUnauthorized, common.NewErrorResponse(common.ErrorCodeAuthHeaderRequired, "Authorization header is required"))
			c.Abort()
			return
		}

		tokenString := strings.TrimPrefix(authHeader, "Bearer ")

		if tokenString == authHeader {
			slog.Warn("Auth required: invalid header format", "ip", c.ClientIP(), "path", c.Request.URL.Path)
			c.JSON(http.StatusUnauthorized, common.NewErrorResponse(common.ErrorCodeInvalidAuthHeaderFormat, "Authorization header must be in the format 'Bearer <token>'"))
			c.Abort()
			return
		}

		var claims jwt.RegisteredClaims
		token, err := jwt.ParseWithClaims(tokenString, &claims, func(*jwt.Token) (any, error) {
			return configs.App.JWTSecret, nil
		}, jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}), jwt.WithExpirationRequired(), jwt.WithIssuer("opencw/.net"))

		if err != nil || !token.Valid {
			slog.Warn("Auth required: invalid token", "ip", c.ClientIP(), "path", c.Request.URL.Path, "err", err)
			c.JSON(http.StatusUnauthorized, common.NewErrorResponse(common.ErrorCodeInvalidToken, "Invalid token"))
			c.Abort()
			return
		}

		userID, err := uuid.Parse(claims.Subject)
		if err != nil {
			slog.Warn("Auth required: invalid token subject", "ip", c.ClientIP(), "subject", claims.Subject, "err", err)
			c.JSON(http.StatusUnauthorized, common.NewErrorResponse(common.ErrorCodeInvalidToken, "Invalid token"))
			c.Abort()
			return
		}

		c.Set("userID", userID)
		c.Next()
	}
}
