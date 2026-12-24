package service

import (
	"errors"
	"os"
	"path/filepath"
)

var errExecutableNotFound = errors.New("executable not found")

// resolveExecutable resolves a command against PATH using the platform's
// executable rules. The environment is the one the command would inherit, so
// request-specific PATH and PATHEXT overrides participate in the lookup.
func resolveExecutable(command string, environment []string) (string, error) {
	if hasExecutablePathSeparator(command) {
		path, err := filepath.Abs(command)
		if err != nil {
			return "", err
		}
		for _, candidate := range executableCandidates(path, environment) {
			if resolved, ok := findExecutable(candidate); ok {
				return resolved, nil
			}
		}
		return "", errExecutableNotFound
	}
	for _, directory := range filepath.SplitList(envValue(environment, "PATH")) {
		for _, candidate := range executableCandidates(command, environment) {
			if resolved, ok := findExecutable(filepath.Join(directory, candidate)); ok {
				absolute, err := filepath.Abs(resolved)
				if err != nil {
					return "", err
				}
				return absolute, nil
			}
		}
	}
	return "", errExecutableNotFound
}

func findExecutable(path string) (string, bool) {
	info, err := os.Stat(path)
	if err != nil || !executableFile(info) {
		return "", false
	}
	return path, true
}
