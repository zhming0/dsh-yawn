//go:build linux

package ptc

import (
	"net"
	"os"

	"golang.org/x/sys/unix"
)

// openControlChannel creates a connected Unix socket pair, returning the
// child's end as a file for descriptor inheritance and the parent's end as a
// connection.
func openControlChannel() (*os.File, net.Conn, error) {
	pair, err := unix.Socketpair(unix.AF_UNIX, unix.SOCK_STREAM|unix.SOCK_CLOEXEC, 0)
	if err != nil {
		return nil, nil, err
	}
	childFile := os.NewFile(uintptr(pair[1]), "dsh-control-child")
	parentFile := os.NewFile(uintptr(pair[0]), "dsh-control-parent")
	control, err := net.FileConn(parentFile)
	_ = parentFile.Close()
	if err != nil {
		_ = childFile.Close()
		return nil, nil, err
	}
	return childFile, control, nil
}

func closeControlWrite(control net.Conn) {
	if unixConnection, ok := control.(*net.UnixConn); ok {
		_ = unixConnection.CloseWrite()
	}
}
