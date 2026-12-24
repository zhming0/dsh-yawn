package tunnel

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestStaticToken(t *testing.T) {
	provider := StaticToken("token-one")
	got, err := provider.Token(context.Background())
	if err != nil || got != "token-one" {
		t.Fatalf("Token() = %q, %v", got, err)
	}
}

func TestBuildkiteOIDCTokenProvider(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fake buildkite-agent is a Unix shell script")
	}
	dir := t.TempDir()
	marker := filepath.Join(dir, "calls")
	script := filepath.Join(dir, "buildkite-agent")
	body := "#!/bin/sh\n" +
		"if [ \"$1\" != oidc ] || [ \"$2\" != request-token ] || " +
		"[ \"$3\" != --audience ] || [ \"$4\" != wss://dsh.example/tunnel ] || " +
		"[ \"$5\" != --lifetime ] || [ \"$6\" != 3600 ] || " +
		"[ \"$7\" != --skip-redaction ]; then\n" +
		"  echo bad-arguments >&2\n" +
		"  exit 2\n" +
		"fi\n" +
		"echo call >> " + marker + "\n" +
		"printf 'header.payload.signature\\n'\n"
	if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	provider, err := NewBuildkiteOIDCTokenProvider(script, "wss://dsh.example/tunnel")
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		got, err := provider.Token(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if got != "header.payload.signature" {
			t.Fatalf("Token() = %q", got)
		}
	}
	calls, err := os.ReadFile(marker)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(string(calls), "call\n") != 2 {
		t.Fatalf("buildkite-agent calls = %q, want one per token", calls)
	}
}

func TestBuildkiteOIDCTokenProviderResolvesBinaryOnce(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fake buildkite-agent is a Unix shell script")
	}
	dir := t.TempDir()
	trustedDir := filepath.Join(dir, "trusted")
	otherDir := filepath.Join(dir, "other")
	for _, entry := range []struct {
		dir   string
		token string
	}{
		{trustedDir, "trusted-token"},
		{otherDir, "other-token"},
	} {
		if err := os.MkdirAll(entry.dir, 0o755); err != nil {
			t.Fatal(err)
		}
		script := "#!/bin/sh\nprintf '" + entry.token + "\\n'\n"
		if err := os.WriteFile(filepath.Join(entry.dir, "buildkite-agent"), []byte(script), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", trustedDir+":"+os.Getenv("PATH"))
	t.Setenv("BUILDKITE_BIN_PATH", "")
	provider, err := NewBuildkiteOIDCTokenProvider("buildkite-agent", "wss://dsh.example/tunnel")
	if err != nil {
		t.Fatal(err)
	}
	if got, err := provider.Token(context.Background()); err != nil || got != "trusted-token" {
		t.Fatalf("first Token() = %q, %v", got, err)
	}
	t.Setenv("PATH", otherDir+":"+os.Getenv("PATH"))
	if got, err := provider.Token(context.Background()); err != nil || got != "trusted-token" {
		t.Fatalf("second Token() = %q, %v", got, err)
	}
}

func TestBuildkiteOIDCTokenProviderReportsFailure(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fake buildkite-agent is a Unix shell script")
	}
	dir := t.TempDir()
	script := filepath.Join(dir, "buildkite-agent")
	if err := os.WriteFile(script, []byte("#!/bin/sh\necho secret-credential >&2\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	provider, err := NewBuildkiteOIDCTokenProvider(script, "wss://dsh.example/tunnel")
	if err != nil {
		t.Fatal(err)
	}
	_, err = provider.Token(context.Background())
	if err == nil || !strings.Contains(err.Error(), "exit status 1") {
		t.Fatalf("Token() error = %v, want the command failure", err)
	}
	if strings.Contains(err.Error(), "secret-credential") {
		t.Fatalf("Token() error leaked command stderr: %v", err)
	}
}

func TestEnvTokenProvider(t *testing.T) {
	t.Run("prefers the Buildkite job OIDC provider", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("fake buildkite-agent is a Unix shell script")
		}
		dir := t.TempDir()
		script := filepath.Join(dir, "buildkite-agent")
		if err := os.WriteFile(script, []byte("#!/bin/sh\nprintf token\\n\n"), 0o755); err != nil {
			t.Fatal(err)
		}
		t.Setenv("BUILDKITE_AGENT_ACCESS_TOKEN", "agent-token")
		t.Setenv("BUILDKITE_JOB_ID", "job-1")
		t.Setenv("BUILDKITE_BIN_PATH", dir)
		t.Setenv("DSH_YAWN_CONTROL_PLANE_URL", "wss://dsh.example/tunnel")
		t.Setenv("DSH_YAWN_REGISTRATION_TOKEN", "static-token")
		provider, err := EnvTokenProvider()
		if err != nil {
			t.Fatal(err)
		}
		if _, ok := provider.(*BuildkiteOIDCTokenProvider); !ok {
			t.Fatalf("provider = %T, want *BuildkiteOIDCTokenProvider", provider)
		}
	})
	t.Run("fails startup when buildkite-agent is missing", func(t *testing.T) {
		t.Setenv("BUILDKITE_AGENT_ACCESS_TOKEN", "agent-token")
		t.Setenv("BUILDKITE_JOB_ID", "job-1")
		t.Setenv("BUILDKITE_BIN_PATH", t.TempDir())
		t.Setenv("DSH_YAWN_CONTROL_PLANE_URL", "wss://dsh.example/tunnel")
		if _, err := EnvTokenProvider(); err == nil {
			t.Fatal("EnvTokenProvider accepted a missing buildkite-agent")
		}
	})
	t.Run("fails startup when buildkite-agent is not executable", func(t *testing.T) {
		dir := t.TempDir()
		if err := os.WriteFile(filepath.Join(dir, "buildkite-agent"), []byte("#!/bin/sh\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		t.Setenv("BUILDKITE_AGENT_ACCESS_TOKEN", "agent-token")
		t.Setenv("BUILDKITE_JOB_ID", "job-1")
		t.Setenv("BUILDKITE_BIN_PATH", dir)
		t.Setenv("DSH_YAWN_CONTROL_PLANE_URL", "wss://dsh.example/tunnel")
		if _, err := EnvTokenProvider(); err == nil {
			t.Fatal("EnvTokenProvider accepted a non-executable buildkite-agent")
		}
	})
	t.Run("fails startup when buildkite-agent is not executable by the runner", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("Unix execute-bit semantics")
		}
		if os.Geteuid() == 0 {
			t.Skip("root can execute a file with execute bits on another class")
		}
		dir := t.TempDir()
		script := filepath.Join(dir, "buildkite-agent")
		if err := os.WriteFile(script, []byte("#!/bin/sh\n"), 0o755); err != nil {
			t.Fatal(err)
		}
		// Execute for group and others, but not for the owner (the runner).
		if err := os.Chmod(script, 0o055); err != nil {
			t.Fatal(err)
		}
		t.Setenv("BUILDKITE_AGENT_ACCESS_TOKEN", "agent-token")
		t.Setenv("BUILDKITE_JOB_ID", "job-1")
		t.Setenv("BUILDKITE_BIN_PATH", dir)
		t.Setenv("DSH_YAWN_CONTROL_PLANE_URL", "wss://dsh.example/tunnel")
		if _, err := EnvTokenProvider(); err == nil {
			t.Fatal("EnvTokenProvider accepted a buildkite-agent it cannot execute")
		}
	})
	t.Run("reads the shared token", func(t *testing.T) {
		t.Setenv("BUILDKITE_AGENT_ACCESS_TOKEN", "")
		t.Setenv("BUILDKITE_JOB_ID", "")
		t.Setenv("DSH_YAWN_REGISTRATION_TOKEN", "static-token")
		t.Setenv("DSH_YAWN_REGISTRATION_TOKEN_FILE", "")
		provider, err := EnvTokenProvider()
		if err != nil {
			t.Fatal(err)
		}
		got, err := provider.Token(context.Background())
		if err != nil || got != "static-token" {
			t.Fatalf("Token() = %q, %v", got, err)
		}
	})
	t.Run("reads the token file", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "token")
		if err := os.WriteFile(path, []byte(" file-token\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		t.Setenv("BUILDKITE_AGENT_ACCESS_TOKEN", "")
		t.Setenv("BUILDKITE_JOB_ID", "")
		t.Setenv("DSH_YAWN_REGISTRATION_TOKEN", "")
		t.Setenv("DSH_YAWN_REGISTRATION_TOKEN_FILE", path)
		provider, err := EnvTokenProvider()
		if err != nil {
			t.Fatal(err)
		}
		got, err := provider.Token(context.Background())
		if err != nil || got != "file-token" {
			t.Fatalf("Token() = %q, %v", got, err)
		}
	})
	t.Run("refuses a Buildkite job with no control plane URL", func(t *testing.T) {
		t.Setenv("BUILDKITE_AGENT_ACCESS_TOKEN", "agent-token")
		t.Setenv("BUILDKITE_JOB_ID", "job-1")
		t.Setenv("DSH_YAWN_CONTROL_PLANE_URL", "")
		t.Setenv("DSH_YAWN_REGISTRATION_TOKEN", "")
		t.Setenv("DSH_YAWN_REGISTRATION_TOKEN_FILE", "")
		if _, err := EnvTokenProvider(); err == nil {
			t.Fatal("EnvTokenProvider accepted a Buildkite job with no audience")
		}
	})
	t.Run("requires a credential", func(t *testing.T) {
		t.Setenv("BUILDKITE_AGENT_ACCESS_TOKEN", "")
		t.Setenv("BUILDKITE_JOB_ID", "")
		t.Setenv("DSH_YAWN_REGISTRATION_TOKEN", "")
		t.Setenv("DSH_YAWN_REGISTRATION_TOKEN_FILE", "")
		if _, err := EnvTokenProvider(); err == nil {
			t.Fatal("EnvTokenProvider accepted no credential")
		}
	})
}
