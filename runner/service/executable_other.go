//go:build !unix && !windows

package service

import (
	"os"
	"strings"
)

func hasExecutablePathSeparator(command string) bool {
	return strings.ContainsRune(command, os.PathSeparator)
}

func executableCandidates(command string, _ []string) []string {
	return []string{command}
}

func executableFile(info os.FileInfo) bool {
	return !info.IsDir() && info.Mode()&0111 != 0
}
