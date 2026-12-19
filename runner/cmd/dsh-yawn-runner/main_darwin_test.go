//go:build darwin

package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCredentialSocketUsesStateDir(t *testing.T) {
	t.Setenv("CREDENTIAL_SOCKET", "")
	t.Setenv("DSH_YAWN_STATE_DIR", "/tmp/custom-state")
	got, err := credentialSocket()
	if err != nil {
		t.Fatal(err)
	}
	want := filepath.Join("/tmp/custom-state", "credentials.sock")
	if got != want {
		t.Fatalf("socket = %q, want %q", got, want)
	}
	if os.Getenv("CREDENTIAL_SOCKET") != want {
		t.Fatalf("CREDENTIAL_SOCKET not exported: %q", os.Getenv("CREDENTIAL_SOCKET"))
	}
}

func TestCredentialSocketMakesRelativeStateDirAbsolute(t *testing.T) {
	t.Setenv("CREDENTIAL_SOCKET", "")
	t.Setenv("DSH_YAWN_STATE_DIR", ".state")
	cwd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	got, err := credentialSocket()
	if err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(cwd, ".state", "credentials.sock")
	if got != want {
		t.Fatalf("socket = %q, want %q", got, want)
	}
}
