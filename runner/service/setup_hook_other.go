//go:build !unix && !windows

package service

import (
	"os"
	"path/filepath"
)

// setupHookCommand keeps the Unix executable-bit rule for now; the native
// Windows hook interpreter replaces this file.
func setupHookCommand(workspace string) ([]string, bool) {
	path := filepath.Join(workspace, ".agents", "setup")
	info, err := os.Stat(path)
	if err != nil || info.Mode()&0111 == 0 {
		return nil, false
	}
	return []string{path}, true
}
