//go:build !unix && !windows

package credentials

import (
	"errors"
	"net"
)

var errTransportUnsupported = errors.New("credential socket transport requires a native platform implementation")

func listenTransport(string) (net.Listener, error) {
	return nil, errTransportUnsupported
}

func dialTransport(string) (net.Conn, error) {
	return nil, errTransportUnsupported
}

func closeWrite(net.Conn) {}
