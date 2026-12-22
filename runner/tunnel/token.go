package tunnel

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// TokenProvider supplies the credential a runner presents on each tunnel
// handshake. A provider may be called again after the host rejects a token.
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

// EnvTokenProvider chooses the runner's tunnel credential. A Buildkite job
// asks the Buildkite agent for a fresh job OIDC token on each connection;
// Docker and Kubernetes runners use the shared registration token.
func EnvTokenProvider() (TokenProvider, error) {
	if os.Getenv("BUILDKITE_AGENT_ACCESS_TOKEN") != "" &&
		os.Getenv("BUILDKITE_JOB_ID") != "" {
		audience := os.Getenv("DSH_YAWN_CONTROL_PLANE_URL")
		if audience == "" {
			return nil, errors.New("DSH_YAWN_CONTROL_PLANE_URL is required for Buildkite OIDC registration")
		}
		return NewBuildkiteOIDCTokenProvider("buildkite-agent", audience)
	}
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
	return nil, errors.New(
		"a tunnel credential is required: set BUILDKITE_AGENT_ACCESS_TOKEN and BUILDKITE_JOB_ID for a Buildkite job, or DSH_YAWN_REGISTRATION_TOKEN or DSH_YAWN_REGISTRATION_TOKEN_FILE for other runners",
	)
}

// BuildkiteOIDCTokenProvider runs `buildkite-agent oidc request-token` for the
// current job and returns its short-lived token.
type BuildkiteOIDCTokenProvider struct {
	binary   string
	audience string
}

// NewBuildkiteOIDCTokenProvider builds a provider that runs the given
// buildkite-agent binary for the audience, resolving it once before any
// sandbox command can change PATH.
func NewBuildkiteOIDCTokenProvider(
	binary, audience string,
) (*BuildkiteOIDCTokenProvider, error) {
	resolved, err := resolveBuildkiteAgent(binary)
	if err != nil {
		return nil, err
	}
	return &BuildkiteOIDCTokenProvider{binary: resolved, audience: audience}, nil
}

func (p *BuildkiteOIDCTokenProvider) Token(ctx context.Context) (string, error) {
	requestCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	command := exec.CommandContext(
		requestCtx,
		p.binary,
		"oidc",
		"request-token",
		"--audience",
		p.audience,
		"--lifetime",
		"3600",
		"--skip-redaction",
	)
	var stdout bytes.Buffer
	command.Stdout = &stdout
	if err := command.Run(); err != nil {
		return "", fmt.Errorf("buildkite-agent oidc request-token failed: %w", err)
	}
	token := strings.TrimSpace(stdout.String())
	if token == "" {
		return "", errors.New("buildkite-agent oidc request-token returned no token")
	}
	return token, nil
}

func resolveBuildkiteAgent(binary string) (string, error) {
	if strings.ContainsRune(binary, os.PathSeparator) {
		path, err := filepath.Abs(binary)
		if err != nil {
			return "", err
		}
		resolved, err := exec.LookPath(path)
		if err != nil {
			return "", fmt.Errorf("buildkite-agent at %s is not executable: %w", path, err)
		}
		return resolved, nil
	}
	if dir := os.Getenv("BUILDKITE_BIN_PATH"); dir != "" {
		path := filepath.Join(dir, binary)
		path, err := filepath.Abs(path)
		if err != nil {
			return "", err
		}
		resolved, err := exec.LookPath(path)
		if err != nil {
			return "", fmt.Errorf("buildkite-agent at %s is not executable: %w", path, err)
		}
		return resolved, nil
	}
	path, err := exec.LookPath(binary)
	if err != nil {
		return "", fmt.Errorf("find %s: %w", binary, err)
	}
	path, err = filepath.Abs(path)
	if err != nil {
		return "", err
	}
	return path, nil
}

func (*BuildkiteOIDCTokenProvider) Invalidate() {}
