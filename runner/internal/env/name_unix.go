//go:build !windows

package env

func namesEqual(left, right string) bool {
	return left == right
}
