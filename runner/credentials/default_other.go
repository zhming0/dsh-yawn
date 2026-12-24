//go:build !darwin && !windows

package credentials

func DefaultSocket() string {
	return "/run/dsh/credentials.sock"
}
