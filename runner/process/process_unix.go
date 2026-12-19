//go:build unix

package process

import (
	"os/exec"
	"syscall"
	"time"
)

// Configure puts cmd in its own process group so the runner can terminate the
// whole command tree.
func Configure(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}

// ExitStatus reports a failed command's exit code and terminating signal, if
// any. ok is false when err is not an *exec.ExitError.
func ExitStatus(err error) (exitCode int32, signal string, ok bool) {
	exitError, ok := err.(*exec.ExitError)
	if !ok {
		return 0, "", false
	}
	exitCode = int32(exitError.ExitCode())
	if waitStatus, ok := exitError.Sys().(syscall.WaitStatus); ok && waitStatus.Signaled() {
		signal = waitStatus.Signal().String()
	}
	return exitCode, signal, true
}

// TerminateGroup sends SIGTERM to the command's process group and escalates to
// SIGKILL when the group does not exit within grace.
func TerminateGroup(pid int, grace time.Duration, done <-chan struct{}) {
	select {
	case <-done:
		return
	default:
	}
	_ = syscall.Kill(-pid, syscall.SIGTERM)
	timer := time.NewTimer(grace)
	defer timer.Stop()
	select {
	case <-done:
		return
	case <-timer.C:
		_ = syscall.Kill(-pid, syscall.SIGKILL)
		<-done
	}
}
