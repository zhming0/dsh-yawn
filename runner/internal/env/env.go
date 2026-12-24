// Package env holds the environment helpers shared across the runner packages.
package env

import (
	"os"
	"strings"
)

// Value returns the value env declares for name, or "" when it declares none.
func Value(env []string, name string) string {
	for _, entry := range env {
		entryName, value, ok := strings.Cut(entry, "=")
		if ok && namesEqual(entryName, name) {
			return value
		}
	}
	return ""
}

// Or returns the named environment variable, or fallback when it is unset or
// empty.
func Or(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}
