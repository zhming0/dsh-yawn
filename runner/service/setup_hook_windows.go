//go:build windows

package service

import (
	"os"
	"path/filepath"
)

// setupHookCommand resolves a repository's native Windows setup hook. A
// PowerShell script is preferred; batch and compiled hooks are accepted too.
func setupHookCommand(workspace string) ([]string, bool) {
	directory := filepath.Join(workspace, ".agents")
	ps1 := filepath.Join(directory, "setup.ps1")
	if regularFile(ps1) {
		return []string{
			"powershell.exe",
			"-NoLogo",
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy",
			"Bypass",
			"-File",
			ps1,
		}, true
	}
	for _, name := range []string{"setup.cmd", "setup.bat"} {
		path := filepath.Join(directory, name)
		if regularFile(path) {
			return []string{"cmd.exe", "/d", "/c", path}, true
		}
	}
	exe := filepath.Join(directory, "setup.exe")
	if regularFile(exe) {
		return []string{exe}, true
	}
	return nil, false
}

func regularFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}
