//go:build !linux

package ptc

import (
	"errors"
	"net"
	"os"
)

var errControlChannelUnsupported = errors.New("PTC requires a Linux runner")

func openControlChannel() (*os.File, net.Conn, error) {
	return nil, nil, errControlChannelUnsupported
}

func closeControlWrite(net.Conn) {}
