package tunnel

import (
	"context"
	"errors"
	"os"
	"strings"
)

// TokenProvider supplies the credential a runner presents on each tunnel
// handshake. A provider may refresh an expiring credential between dials.
type TokenProvider interface {
	Token(context.Context) (string, error)
	Invalidate()
}

type staticToken string

func (token staticToken) Token(context.Context) (string, error) {
	return string(token), nil
}

func (staticToken) Invalidate() {}

// StaticToken returns a provider that always presents the same token.
func StaticToken(token string) TokenProvider {
	return staticToken(token)
}

// EnvTokenProvider reads the shared registration token from the runner's
// environment or token file.
func EnvTokenProvider() (TokenProvider, error) {
	if token := os.Getenv("DSH_YAWN_REGISTRATION_TOKEN"); token != "" {
		return StaticToken(token), nil
	}
	if file := os.Getenv("DSH_YAWN_REGISTRATION_TOKEN_FILE"); file != "" {
		raw, err := os.ReadFile(file)
		if err != nil {
			return nil, err
		}
		if token := strings.TrimSpace(string(raw)); token != "" {
			return StaticToken(token), nil
		}
	}
	return nil, errors.New("DSH_YAWN_REGISTRATION_TOKEN or DSH_YAWN_REGISTRATION_TOKEN_FILE is required")
}
