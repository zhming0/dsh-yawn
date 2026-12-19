//go:build linux

package service

import (
	"context"
	"testing"

	"connectrpc.com/connect"
	v1 "github.com/zhming0/dsh-yawn/runner/gen/dsh/yawn/v1"
)

func TestLinuxStatusReportsCapacity(t *testing.T) {
	response, err := New("box-1").SandboxStatus(context.Background(), connect.NewRequest(&v1.SandboxStatusRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	status := response.Msg
	if status.GetMemoryTotalBytes() <= 0 {
		t.Errorf("memory total = %d, want a positive byte count", status.GetMemoryTotalBytes())
	}
	// The root filesystem is always stat-able, so its total must be real even
	// where the runner image's default workspace is absent.
	if status.GetFilesystemDiskTotalBytes() <= 0 {
		t.Errorf("filesystem disk total = %d, want a positive byte count", status.GetFilesystemDiskTotalBytes())
	}
}

func TestLinuxDiskUsageReportsCapacity(t *testing.T) {
	_, total := diskUsage(t.TempDir())
	if total <= 0 {
		t.Fatalf("total = %d, want a positive byte count", total)
	}
}
