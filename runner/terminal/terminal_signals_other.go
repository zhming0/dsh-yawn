//go:build !unix

package terminal

import "syscall"

// Non-Unix terminals have no POSIX signal names to map yet.
var terminalSignals = map[string]syscall.Signal{}
