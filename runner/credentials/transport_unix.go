//go:build unix

package credentials

import (
	"net"
	"os"
	"path/filepath"
)

func listenTransport(path string) (net.Listener, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	_ = os.Remove(path)
	listener, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(path, 0600); err != nil {
		_ = listener.Close()
		return nil, err
	}
	return listener, nil
}

func dialTransport(path string) (net.Conn, error) {
	return net.Dial("unix", path)
}

func closeWrite(connection net.Conn) {
	if unixConnection, ok := connection.(*net.UnixConn); ok {
		_ = unixConnection.CloseWrite()
	}
}
