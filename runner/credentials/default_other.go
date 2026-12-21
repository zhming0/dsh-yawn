//go:build !linux && !darwin

package credentials

func DefaultSocket() string {
	return "/run/dsh/credentials.sock"
}
