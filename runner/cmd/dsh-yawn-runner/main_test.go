package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

func TestEnsureHomeCreatesMissingDirectory(t *testing.T) {
	home := filepath.Join(t.TempDir(), "workspace", "home")
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	if err := ensureHome(); err != nil {
		t.Fatalf("ensureHome: %v", err)
	}
	info, err := os.Stat(home)
	if err != nil || !info.IsDir() {
		t.Fatalf("home directory not created: %v", err)
	}
	// A wake remounts the volume with the directory already there.
	if err := ensureHome(); err != nil {
		t.Fatalf("ensureHome on an existing directory: %v", err)
	}
}

func TestEnsureHomeWithoutHome(t *testing.T) {
	t.Setenv("HOME", "")
	t.Setenv("USERPROFILE", "")
	if err := ensureHome(); err != nil {
		t.Fatalf("ensureHome without HOME: %v", err)
	}
}

func TestCredentialSocketUsesOverride(t *testing.T) {
	override := filepath.Join(t.TempDir(), "override.sock")
	t.Setenv("CREDENTIAL_SOCKET", override)
	got, err := credentialSocket()
	if err != nil {
		t.Fatal(err)
	}
	if got != override {
		t.Fatalf("socket = %q, want %q", got, override)
	}
	if os.Getenv("CREDENTIAL_SOCKET") != got {
		t.Fatalf("CREDENTIAL_SOCKET not exported: %q", os.Getenv("CREDENTIAL_SOCKET"))
	}
}

func TestCredentialSocketRelativePathWorksFromAnotherDirectory(t *testing.T) {
	t.Setenv("CREDENTIAL_SOCKET", ".state/状态/credentials.sock")
	cwd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(cwd, ".state", "状态", "credentials.sock")
	got, err := credentialSocket()
	if err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("socket = %q, want %q", got, want)
	}
	var child *exec.Cmd
	if runtime.GOOS == "windows" {
		child = exec.Command("powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false; [Console]::Out.Write($env:CREDENTIAL_SOCKET)")
	} else {
		child = exec.Command("sh", "-c", `printf %s "$CREDENTIAL_SOCKET"`)
	}
	child.Dir = t.TempDir()
	child.Env = []string{"CREDENTIAL_SOCKET=" + os.Getenv("CREDENTIAL_SOCKET")}
	output, err := child.Output()
	if err != nil {
		t.Fatal(err)
	}
	if string(output) != want {
		t.Fatalf("child CREDENTIAL_SOCKET = %q, want %q", output, want)
	}
}
