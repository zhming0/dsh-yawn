//go:build windows

package service

import (
	"os"
	"path/filepath"
)

func platformDefaultStateDir() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return `C:\ProgramData\dsh-yawn`
	}
	return filepath.Join(home, ".dsh-yawn")
}

func platformDefaultWorkspace() string {
	return `C:\dsh-yawn\repository`
}
