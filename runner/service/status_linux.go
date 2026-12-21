//go:build linux

package service

import (
	"math"
	"os"
	"runtime"
	"strconv"
	"strings"
	"syscall"
)

// Ports the sandbox has a listening TCP socket on, which is where a server the
// session started shows up. The runner's own health listener answers from the
// same namespace; it is infrastructure, not a preview candidate, so it is
// left out.
func listeningPorts() []int32 {
	var sources [][]byte
	for _, path := range []string{"/proc/net/tcp", "/proc/net/tcp6"} {
		if raw, err := os.ReadFile(path); err == nil {
			sources = append(sources, raw)
		}
	}
	return withoutPort(parseListeningPorts(sources...), healthPort())
}

// The Linux distribution from os-release, so a Debian runner image and a
// Fedora one do not both read as "linux".
func osName() string {
	raw, err := os.ReadFile("/etc/os-release")
	if err != nil {
		return ""
	}
	for line := range strings.SplitSeq(string(raw), "\n") {
		value, ok := strings.CutPrefix(line, "PRETTY_NAME=")
		if !ok {
			continue
		}
		return strings.Trim(strings.TrimSpace(value), `"`)
	}
	return ""
}

func kernelVersion() string {
	var uname syscall.Utsname
	if err := syscall.Uname(&uname); err != nil {
		return ""
	}
	return charsToString(uname.Release[:])
}

// The CPU budget an operator configured, which can be far below the machine's
// core count. Without a quota the count is the process-visible one.
func cpuCount() int32 {
	cores := int32(runtime.NumCPU())
	raw, err := os.ReadFile("/sys/fs/cgroup/cpu.max")
	if err != nil {
		return cores
	}
	fields := strings.Fields(string(raw))
	if len(fields) != 2 || fields[0] == "max" {
		return cores
	}
	quota, quotaError := strconv.ParseInt(fields[0], 10, 64)
	period, periodError := strconv.ParseInt(fields[1], 10, 64)
	if quotaError != nil || periodError != nil || quota <= 0 || period <= 0 {
		return cores
	}
	// cgroup rounds the quota up to whole cores, and so does this.
	return int32(min((quota+period-1)/period, math.MaxInt32))
}

// Memory the sandbox may use: the cgroup limit when one is set, the machine's
// total otherwise. A cgroup reports "max" when it sets no limit.
func memoryTotal() int64 {
	raw, err := os.ReadFile("/sys/fs/cgroup/memory.max")
	if err == nil {
		if limit, parseError := strconv.ParseInt(strings.TrimSpace(string(raw)), 10, 64); parseError == nil && limit > 0 {
			return limit
		}
	}
	raw, err = os.ReadFile("/proc/meminfo")
	if err != nil {
		return 0
	}
	for line := range strings.SplitSeq(string(raw), "\n") {
		rest, ok := strings.CutPrefix(line, "MemTotal:")
		if !ok {
			continue
		}
		if fields := strings.Fields(rest); len(fields) > 0 {
			if kilobytes, parseError := strconv.ParseInt(fields[0], 10, 64); parseError == nil {
				return kilobytes * 1024
			}
		}
		return 0
	}
	return 0
}
