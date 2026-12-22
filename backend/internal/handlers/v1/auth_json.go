package handlers

import (
	"errors"
	"net/http"

	"morsewell/internal/common"

	"github.com/gin-gonic/gin"
)

// AuthJSONMaxBytes bounds complete encoded authentication/account JSON bodies.
const AuthJSONMaxBytes int64 = common.SmallJSONMaxBytes

func bindAuthJSON(c *gin.Context, input any) error {
	return common.BindJSON(c, input, AuthJSONMaxBytes)
}

func readAuthBody(c *gin.Context) ([]byte, error) {
	return common.ReadBody(c, AuthJSONMaxBytes)
}

func respondAuthBindingError(c *gin.Context, err error) {
	if authCanceled(c, err) {
		return
	}
	if errors.Is(err, common.ErrBodyTooLarge) {
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusRequestEntityTooLarge, common.NewErrorResponse(common.ErrorCodeRequestBodyTooLarge,
			"The request body is too large."))
		return
	}
	c.JSON(http.StatusBadRequest, common.NewErrorResponse(common.ErrorCodeInvalidRequestBody, "Invalid request body"))
}
