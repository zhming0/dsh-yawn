//go:build unix

package service

import (
	"os"
	"path/filepath"
	"testing"
)

func TestResolveExecutableUsesTheSuppliedPATH(t *testing.T) {
	directory := t.TempDir()
	executable := filepath.Join(directory, "tool")
	if err := os.WriteFile(executable, []byte("#!/bin/sh\n"), 0755); err != nil {
		t.Fatal(err)
	}
	environment := []string{"PATH=" + directory}
	resolved, err := resolveExecutable("tool", environment)
	if err != nil {
		t.Fatal(err)
	}
	if resolved != executable {
		t.Fatalf("resolved = %q, want %q", resolved, executable)
	}
	if _, err := resolveExecutable("missing", environment); err != errExecutableNotFound {
		t.Fatalf("missing error = %v, want %v", err, errExecutableNotFound)
	}
}
