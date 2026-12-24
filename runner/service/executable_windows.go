//go:build windows

package service

import (
	"os"
	"path/filepath"
	"strings"
)

func hasExecutablePathSeparator(command string) bool {
	return strings.ContainsAny(command, `\/`)
}

func executableCandidates(command string, environment []string) []string {
	pathext := envValue(environment, "PATHEXT")
	if pathext == "" {
		pathext = ".COM;.EXE;.BAT;.CMD"
	}
	extensions := make([]string, 0, 4)
	for _, extension := range strings.Split(pathext, ";") {
		extension = strings.TrimSpace(extension)
		if extension == "" {
			continue
		}
		if !strings.HasPrefix(extension, ".") {
			extension = "." + extension
		}
		extensions = append(extensions, extension)
	}
	extension := filepath.Ext(command)
	candidates := make([]string, 0, len(extensions)+1)
	if extension != "" {
		// Try an explicit or dotted basename (python3.12, tool.exe) first,
		// then let PATHEXT supply an extension when that name is absent.
		candidates = append(candidates, command)
		for _, known := range extensions {
			if strings.EqualFold(known, extension) {
				return candidates
			}
		}
	}
	for _, extension := range extensions {
		candidates = append(candidates, command+extension)
	}
	return candidates
}

func executableFile(info os.FileInfo) bool {
	return !info.IsDir()
}
