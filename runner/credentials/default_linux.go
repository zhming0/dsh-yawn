//go:build linux

package credentials

func DefaultSocket() string {
	return "/run/dsh/credentials.sock"
}
