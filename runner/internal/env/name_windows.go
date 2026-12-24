//go:build windows

package env

import "strings"

func namesEqual(left, right string) bool {
	return strings.EqualFold(left, right)
}
