package service

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"

	"connectrpc.com/connect"
	v1 "github.com/zhming0/dsh-yawn/runner/gen/dsh/yawn/v1"
)

// workspacePath is the workspace the last Setup call prepared, or the image's
// default before any Setup ran.
func (s *Service) workspacePath() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.workspace == "" {
		return s.defaultWorkspacePath
	}
	return s.workspace
}

// The Sandbox tab's machine facts. Everything here is read from the sandbox
// machine itself, so it holds whatever the backend gave this sandbox: a
// container limit on Docker, a pod's resource limit on Kubernetes. The host
// adds the lifecycle facts it owns around this response.
func (s *Service) SandboxStatus(_ context.Context, _ *connect.Request[v1.SandboxStatusRequest]) (*connect.Response[v1.SandboxStatusResponse], error) {
	workspaceUsed, workspaceTotal := diskUsage(s.workspacePath())
	filesystemRoot := "/"
	if runtime.GOOS == "windows" {
		filesystemRoot = filepath.VolumeName(s.workspacePath()) + `\`
	}
	filesystemUsed, filesystemTotal := diskUsage(filesystemRoot)
	return connect.NewResponse(&v1.SandboxStatusResponse{
		SandboxId:                s.sandboxID,
		Hostname:                 hostname(),
		OsName:                   osName(),
		KernelVersion:            kernelVersion(),
		Architecture:             runtime.GOARCH,
		CpuCount:                 cpuCount(),
		MemoryTotalBytes:         memoryTotal(),
		WorkspaceDiskUsedBytes:   workspaceUsed,
		WorkspaceDiskTotalBytes:  workspaceTotal,
		FilesystemDiskUsedBytes:  filesystemUsed,
		FilesystemDiskTotalBytes: filesystemTotal,
		UptimeSeconds:            int64(time.Since(s.startedAt).Seconds()),
		ListeningPorts:           listeningPorts(),
	}), nil
}

// The parse is a fact; dropping the runner's own listener is a policy the
// caller decides, which is what makes it testable without a real /proc.
func withoutPort(ports []int32, excluded int) []int32 {
	kept := make([]int32, 0, len(ports))
	for _, port := range ports {
		if int(port) != excluded {
			kept = append(kept, port)
		}
	}
	return kept
}

// DefaultHealthAddress is the health listener's address when ADDR is unset.
// SandboxStatus reads it too, so the runner's own port stays out of the
// listening ports it reports.
const DefaultHealthAddress = ":8080"

// The port the health listener binds, from the same ADDR the process reads.
func healthPort() int {
	address := os.Getenv("ADDR")
	if address == "" {
		address = DefaultHealthAddress
	}
	_, port, err := net.SplitHostPort(address)
	if err != nil {
		return 0
	}
	value, err := strconv.Atoi(port)
	if err != nil {
		return 0
	}
	return value
}

// Parse the LISTEN rows of /proc/net/tcp and /proc/net/tcp6, ascending and
// deduplicated. Any machine that does not answer with the expected shape
// contributes nothing rather than an error: this is a hint for the Preview
// tab, not a fact the session depends on.
func parseListeningPorts(sources ...[]byte) []int32 {
	var ports []int32
	for _, raw := range sources {
		for line := range strings.SplitSeq(string(raw), "\n") {
			fields := strings.Fields(line)
			// sl local_address rem_address st ...
			if len(fields) < 4 || fields[3] != "0A" {
				continue
			}
			_, portHex, ok := strings.Cut(fields[1], ":")
			if !ok {
				continue
			}
			port, err := strconv.ParseInt(portHex, 16, 32)
			if err != nil || port < 1 || port > 65535 {
				continue
			}
			ports = append(ports, int32(port))
		}
	}
	slices.Sort(ports)
	return slices.Compact(ports)
}

// Parse the LISTEN rows of `netstat -an -p tcp` on macOS. Local addresses
// carry the port after a dot, including IPv6, and netstat separates the state
// into the final column. The helper is shared with tests on other platforms.
func parseDarwinListeningPorts(raw string) []int32 {
	var ports []int32
	for line := range strings.SplitSeq(raw, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 6 || fields[5] != "LISTEN" {
			continue
		}
		dot := strings.LastIndexByte(fields[3], '.')
		if dot < 0 || dot == len(fields[3])-1 {
			continue
		}
		port, err := strconv.ParseInt(fields[3][dot+1:], 10, 32)
		if err != nil || port < 1 || port > 65535 {
			continue
		}
		ports = append(ports, int32(port))
	}
	slices.Sort(ports)
	return slices.Compact(ports)
}

func hostname() string {
	name, err := os.Hostname()
	if err != nil {
		return ""
	}
	return name
}

// A Utsname field is an int8 array whose trailing zeroes are padding, not
// content, so it is only ever read up to the first NUL.
func charsToString(chars []int8) string {
	var builder strings.Builder
	for _, char := range chars {
		if char == 0 {
			break
		}
		builder.WriteByte(byte(char))
	}
	return builder.String()
}
