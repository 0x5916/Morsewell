package utils

import (
	"context"
	"crypto/rand"
	"fmt"
	"math/big"
	"strings"
	"time"

	"morsewell/internal/configs"

	"github.com/resend/resend-go/v4"
)

const EmailSignature = "Morsewell — Learn the code. Communicate well."

func GenerateVerificationCode() (string, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		return "", err
	}

	return fmt.Sprintf("%06d", n.Int64()), nil
}

func verificationEmail(toEmail string, code string) *resend.SendEmailRequest {
	return &resend.SendEmailRequest{
		From:    configs.App.ResendFromEmail,
		To:      []string{toEmail},
		Subject: "Verify your Morsewell email",
		Text: strings.Join([]string{
			"Use this code to verify your Morsewell email:",
			code,
			"",
			"This code expires in 10 minutes.",
			"",
			EmailSignature,
		}, "\n"),
	}
}

func SendVerificationEmail(toEmail string, code string) error {
	client := resend.NewClient(configs.App.ResendAPIKey)

	_, err := client.Emails.Send(verificationEmail(toEmail, code))
	return err
}

func SendPasswordResetEmail(email, code string) error {
	message := verificationEmail(email, code)
	message.Subject = "Reset your Morsewell password"
	message.Text = strings.Join([]string{"Use this code to reset your Morsewell password:", code, "", "This code expires in 10 minutes. If you didn't request it, ignore this email.", "", EmailSignature}, "\n")
	_, err := resend.NewClient(configs.App.ResendAPIKey).Emails.Send(message)
	return err
}

func SendEmailChangeNotice(previous string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, err := resend.NewClient(configs.App.ResendAPIKey).Emails.SendWithContext(ctx, &resend.SendEmailRequest{
		From: configs.App.ResendFromEmail, To: []string{previous},
		Subject: "Your Morsewell email address changed",
		Text:    "The email address on your Morsewell account has changed. If you did not make this change, secure your sign-in account and contact Morsewell support immediately.\n\n" + EmailSignature,
	})
	return err
}
