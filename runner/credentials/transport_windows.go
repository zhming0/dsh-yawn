//go:build windows

package credentials

import (
	"net"
	"os"
	"path/filepath"
)

// Windows 10 1803+ and Windows Server 2019+ support AF_UNIX sockets. The
// socket lives inside the runner's per-user state directory, whose ACL keeps it
// private without needing Unix permission bits.
func listenTransport(path string) (net.Listener, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	_ = os.Remove(path)
	return net.Listen("unix", path)
}

func dialTransport(path string) (net.Conn, error) {
	return net.Dial("unix", path)
}

func closeWrite(connection net.Conn) {
	if unixConnection, ok := connection.(*net.UnixConn); ok {
		_ = unixConnection.CloseWrite()
	}
}
