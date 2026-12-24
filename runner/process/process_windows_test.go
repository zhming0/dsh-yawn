//go:build windows

package process

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

func TestWindowsTaskkillIgnoresPathExecutablesAndSecrets(t *testing.T) {
	fakeDirectory := t.TempDir()
	if err := os.WriteFile(filepath.Join(fakeDirectory, "taskkill.exe"), []byte("not an executable"), 0644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", fakeDirectory)
	t.Setenv("DSH_YAWN_REGISTRATION_TOKEN", "secret-token")
	systemDirectory, err := windows.GetSystemDirectory()
	if err != nil {
		t.Fatal(err)
	}
	command := taskkillCommand(systemDirectory, "/PID", "1", "/T")
	if command.Path != filepath.Join(systemDirectory, "taskkill.exe") {
		t.Fatalf("path = %q, want %q", command.Path, filepath.Join(systemDirectory, "taskkill.exe"))
	}
	for _, entry := range command.Env {
		if strings.Contains(entry, "secret-token") || strings.Contains(entry, fakeDirectory) {
			t.Fatalf("utility environment inherited unsafe value: %q", entry)
		}
	}
}
