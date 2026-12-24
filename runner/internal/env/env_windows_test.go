//go:build windows

package env

import "testing"

func TestValueMatchesNamesCaseInsensitively(t *testing.T) {
	environment := []string{"Path=C:\\tools", "PathExt=.CMD"}
	if got := Value(environment, "PATH"); got != `C:\tools` {
		t.Fatalf("PATH = %q", got)
	}
	if got := Value(environment, "PATHEXT"); got != ".CMD" {
		t.Fatalf("PATHEXT = %q", got)
	}
}
