//go:build darwin

package credentials

import (
	"path/filepath"
	"testing"
)

func TestDarwinDefaultSocketFollowsStateDir(t *testing.T) {
	t.Setenv("DSH_YAWN_STATE_DIR", "/tmp/custom-state")
	if got := DefaultSocket(); got != filepath.Join("/tmp/custom-state", "credentials.sock") {
		t.Fatalf("socket = %q", got)
	}
	t.Setenv("DSH_YAWN_STATE_DIR", "")
	t.Setenv("HOME", "/Users/tester")
	if got := DefaultSocket(); got != filepath.Join("/Users/tester", ".dsh-yawn", "credentials.sock") {
		t.Fatalf("socket = %q", got)
	}
}
