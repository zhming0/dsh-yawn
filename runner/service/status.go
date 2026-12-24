package service

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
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
	}), nil
}

// DefaultHealthAddress is the health listener's address when ADDR is unset.
const DefaultHealthAddress = ":8080"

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
