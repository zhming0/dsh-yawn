//go:build darwin

package service

import (
	"path/filepath"
	"testing"
)

func TestDarwinDefaultPaths(t *testing.T) {
	t.Setenv("HOME", "/Users/tester")
	if got := platformDefaultStateDir(); got != filepath.Join("/Users/tester", ".dsh-yawn") {
		t.Fatalf("state dir = %q", got)
	}
	if got := platformDefaultWorkspace(); got != filepath.Join("/Users/tester", "dsh-yawn", "repository") {
		t.Fatalf("workspace = %q", got)
	}
}
