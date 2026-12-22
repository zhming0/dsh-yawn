//go:build unix

package service

import (
	"os"
	"path/filepath"
)

// setupHookCommand resolves a repository's .agents/setup hook and returns the
// argv that runs it. Unix hooks are executables with their own shebang.
func setupHookCommand(workspace string) ([]string, bool) {
	path := filepath.Join(workspace, ".agents", "setup")
	info, err := os.Stat(path)
	if err != nil || info.Mode()&0111 == 0 {
		return nil, false
	}
	return []string{path}, true
}
