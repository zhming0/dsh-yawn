//go:build darwin

package service

import (
	"os"
	"path/filepath"
)

func platformDefaultStateDir() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return "/tmp/dsh-yawn/state"
	}
	return filepath.Join(home, ".dsh-yawn")
}

func platformDefaultWorkspace() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return "/tmp/dsh-yawn/repository"
	}
	return filepath.Join(home, "dsh-yawn", "repository")
}
