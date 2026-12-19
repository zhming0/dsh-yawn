//go:build darwin

package service

import (
	"context"
	"os/exec"
	"runtime"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

const (
	darwinNetstatPath = "/usr/sbin/netstat"
	darwinSwVersPath  = "/usr/bin/sw_vers"
)

func listeningPorts() []int32 {
	raw, err := commandOutput(darwinNetstatPath, "-an", "-p", "tcp")
	if err != nil {
		return nil
	}
	return withoutPort(parseDarwinListeningPorts(string(raw)), healthPort())
}

func osName() string {
	name := commandOutputString(darwinSwVersPath, "-productName")
	version := commandOutputString(darwinSwVersPath, "-productVersion")
	parts := make([]string, 0, 2)
	if name != "" {
		parts = append(parts, name)
	}
	if version != "" {
		parts = append(parts, version)
	}
	return strings.Join(parts, " ")
}

func kernelVersion() string {
	var uname unix.Utsname
	if err := unix.Uname(&uname); err != nil {
		return ""
	}
	release := string(uname.Release[:])
	if end := strings.IndexByte(release, 0); end >= 0 {
		release = release[:end]
	}
	return release
}

func cpuCount() int32 {
	return int32(runtime.NumCPU())
}

func memoryTotal() int64 {
	value, err := unix.SysctlUint64("hw.memsize")
	if err != nil || value > uint64(^uint64(0)>>1) {
		return 0
	}
	return int64(value)
}

func diskUsage(path string) (used int64, total int64) {
	var stat unix.Statfs_t
	if err := unix.Statfs(path, &stat); err != nil {
		return 0, 0
	}
	blockSize := int64(stat.Bsize)
	total = int64(stat.Blocks) * blockSize
	free := int64(stat.Bfree) * blockSize
	if total < free {
		free = total
	}
	return total - free, total
}

func commandOutput(name string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, name, args...)
	command.Env = []string{"PATH=/usr/bin:/bin:/usr/sbin:/sbin"}
	return command.Output()
}

func commandOutputString(name string, args ...string) string {
	output, err := commandOutput(name, args...)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(output))
}
