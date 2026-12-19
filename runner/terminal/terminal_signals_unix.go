//go:build unix

package terminal

import "syscall"

// Signals the terminal control accepts by name, kept member-identical to
// `SubprocessTerminalSignal` in @deepseek-ai/dsh-subprocess.
var terminalSignals = map[string]syscall.Signal{
	"SIGINT":  syscall.SIGINT,
	"SIGTERM": syscall.SIGTERM,
	"SIGKILL": syscall.SIGKILL,
	"SIGTSTP": syscall.SIGTSTP,
	"SIGHUP":  syscall.SIGHUP,
}
