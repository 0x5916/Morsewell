package common

import (
	"errors"
	"io"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/gin-gonic/gin/binding"
)

const SmallJSONMaxBytes = 16 * 1024
const ForumJSONMaxBytes = 128 * 1024

var ErrBodyTooLarge = errors.New("request body exceeds limit")

func BindJSON(c *gin.Context, input any, limit int64) error {
	body, err := ReadBody(c, limit)
	if err != nil {
		return err
	}
	return binding.JSON.BindBody(body, input)
}

func ReadBody(c *gin.Context, limit int64) ([]byte, error) {
	if c.Request.ContentLength > limit {
		return nil, ErrBodyTooLarge
	}
	if c.Request.Body == nil {
		return nil, io.EOF
	}
	// Bound the complete body, including any suffix after the first JSON value.
	body, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, limit))
	var limitErr *http.MaxBytesError
	if errors.As(err, &limitErr) {
		return nil, ErrBodyTooLarge
	}
	return body, err
}

func BindWriteJSON(c *gin.Context, input any, limit int64) bool {
	err := BindJSON(c, input, limit)
	if err == nil {
		return true
	}
	if errors.Is(err, ErrBodyTooLarge) {
		c.JSON(http.StatusRequestEntityTooLarge, NewErrorResponse(ErrorCodeRequestBodyTooLarge, "The request body is too large."))
	} else {
		c.JSON(http.StatusBadRequest, NewErrorResponse(ErrorCodeInvalidRequestBody, "Invalid request body"))
	}
	return false
}
