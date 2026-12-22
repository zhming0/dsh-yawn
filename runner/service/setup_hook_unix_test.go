//go:build unix

package service

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSetupHookCommandRequiresExecutable(t *testing.T) {
	workspace := t.TempDir()
	hook := filepath.Join(workspace, ".agents", "setup")
	if err := os.MkdirAll(filepath.Dir(hook), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(hook, []byte("#!/bin/sh\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if _, ok := setupHookCommand(workspace); ok {
		t.Fatal("non-executable hook should be ignored")
	}
	if err := os.Chmod(hook, 0755); err != nil {
		t.Fatal(err)
	}
	argv, ok := setupHookCommand(workspace)
	if !ok || len(argv) != 1 || argv[0] != hook {
		t.Fatalf("setupHookCommand = %v, %v; want [%s], true", argv, ok, hook)
	}
}
