//go:build !unix && !windows

package process

import (
	"os"
	"os/exec"
	"time"
)

// Configure is a no-op until this platform has its own process-group model.
func Configure(_ *exec.Cmd) {}

// ExitStatus reports a failed command's exit code. Non-Unix platforms have no
// terminating signal string to report.
func ExitStatus(err error) (exitCode int32, signal string, ok bool) {
	exitError, ok := err.(*exec.ExitError)
	if !ok {
		return 0, "", false
	}
	return int32(exitError.ExitCode()), "", true
}

// TerminateGroup terminates the command process where the platform has no
// process group yet.
func TerminateGroup(pid int, _ time.Duration, done <-chan struct{}) {
	select {
	case <-done:
		return
	default:
	}
	if process, err := os.FindProcess(pid); err == nil {
		_ = process.Kill()
	}
	<-done
}
