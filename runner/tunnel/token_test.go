package tunnel

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestStaticToken(t *testing.T) {
	provider := StaticToken("token-one")
	got, err := provider.Token(context.Background())
	if err != nil || got != "token-one" {
		t.Fatalf("Token() = %q, %v", got, err)
	}
}

func TestEnvTokenProvider(t *testing.T) {
	t.Run("reads the shared token", func(t *testing.T) {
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
	t.Run("requires a token", func(t *testing.T) {
		t.Setenv("DSH_YAWN_REGISTRATION_TOKEN", "")
		t.Setenv("DSH_YAWN_REGISTRATION_TOKEN_FILE", "")
		if _, err := EnvTokenProvider(); err == nil {
			t.Fatal("EnvTokenProvider accepted no credential")
		}
	})
}
