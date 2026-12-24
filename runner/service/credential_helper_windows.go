//go:build windows

package service

import (
	"os"
	"path/filepath"
	"strings"
)

// Git runs a `!` credential helper through its own POSIX shell. Point it at
// the absolute executable so spaces in the installation path and PATH/PATHEXT
// differences cannot keep the helper from starting.
func credentialHelperCommand() string {
	executable, err := os.Executable()
	if err != nil || executable == "" {
		return "!dsh-yawn-runner git-credential"
	}
	return credentialHelperCommandFor(executable)
}

func credentialHelperCommandFor(executable string) string {
	return "!" + shellQuote(filepath.ToSlash(executable)) + " git-credential"
}

func shellQuote(value string) string {
	return "'" + strings.ReplaceAll(value, "'", `'\''`) + "'"
}
