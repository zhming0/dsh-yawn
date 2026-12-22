package credentials

import (
	"fmt"
	"io"
	"net"

	"github.com/zhming0/dsh-yawn/runner/service"
)

// Serve opens the platform endpoint that serves credentials to the git helper.
// The platform transport owns the socket file or pipe and its permissions; the
// protocol stays shared in socket.go.
func Serve(path string, s *service.Service) (net.Listener, error) {
	listener, err := listenTransport(path)
	if err != nil {
		return nil, err
	}
	go func() {
		for {
			connection, err := listener.Accept()
			if err != nil {
				return
			}
			go handle(connection, s)
		}
	}()
	return listener, nil
}

// Helper reads one credential from the endpoint implemented by the platform
// transport. It is invoked by git as a credential helper.
func Helper(path, action string, in io.Reader, out io.Writer) error {
	if action != "get" {
		return nil
	}
	connection, err := dialTransport(path)
	if err != nil {
		return err
	}
	defer func() { _ = connection.Close() }()
	if _, err := fmt.Fprintln(connection, "action=get"); err != nil {
		return err
	}
	fields := readFields(in)
	for key, value := range fields {
		if _, err := fmt.Fprintf(connection, "%s=%s\n", key, value); err != nil {
			return err
		}
	}
	if _, err := fmt.Fprintln(connection); err != nil {
		return err
	}
	closeWrite(connection)
	_, err = io.Copy(out, connection)
	return err
}
