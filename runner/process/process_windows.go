//go:build windows

package process

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"golang.org/x/sys/windows"
)

// Configure puts the child in its own process group so console control events
// stay scoped to it. Tree termination uses taskkill instead of Unix signals.
func Configure(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: windows.CREATE_NEW_PROCESS_GROUP,
	}
}

// ExitStatus reports a failed command's exit code. Windows has no terminating
// signal string to report.
func ExitStatus(err error) (exitCode int32, signal string, ok bool) {
	exitError, ok := err.(*exec.ExitError)
	if !ok {
		return 0, "", false
	}
	return int32(exitError.ExitCode()), "", true
}

// TerminateGroup asks taskkill to close the process tree, then forces it after
// the grace period. Direct process termination is the last fallback when
// taskkill itself cannot run.
func TerminateGroup(pid int, grace time.Duration, done <-chan struct{}) {
	select {
	case <-done:
		return
	default:
	}
	systemDirectory, systemError := windows.GetSystemDirectory()
	taskkill := func(force bool) {
		if systemError != nil {
			return
		}
		args := []string{"/PID", strconv.Itoa(pid), "/T"}
		if force {
			args = append(args, "/F")
		}
		_ = taskkillCommand(systemDirectory, args...).Run()
	}
	taskkill(false)
	timer := time.NewTimer(grace)
	defer timer.Stop()
	select {
	case <-done:
		return
	case <-timer.C:
		taskkill(true)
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
}

func taskkillCommand(systemDirectory string, args ...string) *exec.Cmd {
	command := exec.Command(filepath.Join(systemDirectory, "taskkill.exe"), args...)
	command.Env = windowsSystemEnvironment(systemDirectory)
	return command
}

func windowsSystemEnvironment(directory string) []string {
	systemRoot := filepath.Dir(directory)
	return []string{
		"ComSpec=" + filepath.Join(directory, "cmd.exe"),
		"PATH=" + directory,
		"SystemDrive=" + filepath.VolumeName(directory),
		"SystemRoot=" + systemRoot,
		"WINDIR=" + systemRoot,
	}
}
