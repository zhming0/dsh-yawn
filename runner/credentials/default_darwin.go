//go:build darwin

package credentials

import (
	"os"
	"path/filepath"
)

func DefaultSocket() string {
	stateDir := os.Getenv("DSH_YAWN_STATE_DIR")
	if stateDir == "" {
		home, err := os.UserHomeDir()
		if err != nil || home == "" {
			stateDir = "/tmp/dsh-yawn/state"
		} else {
			stateDir = filepath.Join(home, ".dsh-yawn")
		}
	}
	return filepath.Join(stateDir, "credentials.sock")
}
